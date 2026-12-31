import { query } from '@anthropic-ai/claude-agent-sdk'
import type { Options, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { errorForLog, jobFailureWords, modelErrorKindOf, modelErrorText, type ModelProviderName, reportError } from '@madison/errors'
import { assertNoConnectors, baseOptions, expectedServers, jobGateHook, type Log, type SessionManager } from './agent.ts'
import type { CallbackSender } from './callback.ts'
import { callbackTargetOf, type Config } from './config.ts'
import {
  DISALLOWED_TOOLS,
  findConnectorViolation,
  jobReadOf,
  jobToolDecision,
  SHELL_TOOLS,
  ZERNIO_GATEWAY,
  ZERNIO_V2_GATEWAY,
  zernioV2ToolName,
} from './guard.ts'
import { InputQueue } from './input-queue.ts'
import { modelErrorForLog } from './last-calls.ts'
import { isLoginError, LOGIN_NEEDED_MESSAGE, type LoginWatch } from './login.ts'
import { mcpServersFor } from './mcp-proxy.ts'
import { HARNESS_READ_TOOLS } from './harness-tools.ts'
import { MADISON_SERVER } from './tools.ts'
import { checkJobConsistency } from './job-checks.ts'
import { EMPTY_RESULTS, PROMPTS } from './job-prompts.ts'
import { featureStart, messageText, noteRefusedFeature } from './refused-feature.ts'
import { codexInstructions } from './runtime/instructions.ts'
import { type CodexServer, codexOnce, isCodexUnauthorized, NO_ENDPOINT_KEY } from './runtime/codex.ts'
import { type GeminiHost, geminiMcp, geminiOnce, GeminiOnceError } from './runtime/gemini.ts'
import { CODEX_JOB_NOTE, GEMINI_JOB_NOTE, jsonAnswer, jsonInstructions } from './runtime/job-answer.ts'
import { maskForLog } from './runtime/program-lines.ts'
import { checkJobResult, fitJobResult, forModel, JOB_KINDS } from './schema.ts'
import type { Store } from './store.ts'
import { type Job, JobError } from './types.ts'

export type JobRuntime = {
  /** Agent turns (model calls) the job may take. */
  maxTurns: number
  /** Share of JOB_TIMEOUT_MS the job gets: 1 for the hourly kind, more for the long reports. */
  timeoutMultiplier: number
}

/** Reading the brain's files does not count toward a job's tool budget. */
const JOB_FREE_TOOLS = HARNESS_READ_TOOLS.map((tool) => `mcp__${MADISON_SERVER}__${tool}`)

/** One entry per kind in JOB_KINDS. */
export const JOB_RUNTIME: Record<string, JobRuntime> = {
  'hourly-triage': { maxTurns: 20, timeoutMultiplier: 1 },
  'daily-review': { maxTurns: 30, timeoutMultiplier: 1 },
  'weekly-review': { maxTurns: 45, timeoutMultiplier: 2 },
  // A verdict on up to ~380 items is a long answer.
  'keyword-audit': { maxTurns: 45, timeoutMultiplier: 3 },
}

/**
 * The config a job's prompt builder reads its input with: the app that asked for the job (`POST /jobs` `app`) in
 * place of APP_CALLBACK_URL, or the config as it is for a job that named none.
 */
export function inputConfigFor(cfg: Config, app: string | null): Config {
  if (app === null) return cfg
  const target = callbackTargetOf(cfg, app)
  if (!target) throw new JobError('internal', `callback app ${app} is not configured; cannot fetch the job's input`)
  return { ...cfg, callbackUrl: target.baseUrl, callbackToken: target.token }
}

/** Claude Code refused its login: nothing was judged, so the job waits for a login that works. */
class LoginNeededError extends JobError {
  constructor() {
    super('internal', LOGIN_NEEDED_MESSAGE)
  }
}

/** The model's run failed, with the text of its provider or its program. `logged`: the same for the log (last-calls.ts). */
class ModelRunError extends JobError {
  readonly logged: string
  constructor(provider: ModelProviderName, detail: string, costUsd: number | null = null) {
    super('internal', `agent run failed: ${detail}`, costUsd)
    const said = modelErrorForLog(provider, detail)
    // Empty texts, joined with `; `, say nothing either.
    this.logged = `agent run failed: ${/[^\s;]/.test(said) ? said : 'the program gave no reason'}`
  }
}

/**
 * Which ads reads a job missed: a read that the gate refused, for a wrong tool name or wrong arguments, is missed unless
 * the gate lets the same operation pass at some time in the job, before or after (calls in one batch reach the gate in
 * any order). One operation can answer many questions (`queryGoogleAds`): one of its calls that passes hides a refused one.
 * The model often does not retry after a denial, and the job would end with less data and say nothing about it.
 */
export class ReadWatch {
  /** The read's tool name (an operation has two names) → the name that the job used. */
  private refusals = new Map<string, string>()
  private done = new Set<string>()

  refused(toolName: string, input: Record<string, unknown>): void {
    const read = jobReadOf(toolName, input)
    if (read) this.refusals.set(zernioV2ToolName(read), read)
  }

  passed(toolName: string, input: Record<string, unknown>): void {
    const read = jobReadOf(toolName, input)
    if (read) this.done.add(zernioV2ToolName(read))
  }

  missed(): string[] {
    return [...this.refusals].flatMap(([key, read]) => (this.done.has(key) ? [] : [read]))
  }
}

/** One line for staff, short enough for a report's `fyi` (200 characters). */
export function missedReadLine(missed: readonly string[]): string {
  const [first] = missed
  if (!first) return ''
  const more = missed.length > 1 ? ` (${missed.length - 1} more like it)` : ''
  return `Data missing: ${first.slice(0, 100)} was refused and not read again${more}.`
}

/**
 * The result with the line where staff read it first: the first `fyi` of a report, else the start of the `summary`.
 * fitJobResult then cuts what the line pushed over the schema's limits (`trimmed` says what). A kind with neither is
 * left as it is.
 */
export function noteMissedReads(
  kind: string,
  result: Record<string, unknown>,
  line: string,
): { result: Record<string, unknown>; trimmed: string[] } {
  const report = result.report as { fyi?: unknown } | undefined
  const noted =
    report && Array.isArray(report.fyi)
      ? { ...result, report: { ...report, fyi: [line, ...report.fyi] } }
      : typeof result.summary === 'string'
        ? { ...result, summary: `${line} ${result.summary}` }
        : null
  if (!noted) return { result, trimmed: [] }
  const fitted = fitJobResult(kind, noted)
  return { result: fitted.result as Record<string, unknown>, trimmed: fitted.trimmed }
}

/**
 * What every job runs with on top of the shared options. No human in the loop: each tool call goes through the
 * read-only job gate, in a hook (jobGateHook) and again in canUseTool for what the CLI asks about. `reads` hears of
 * every decision.
 */
export function jobSessionOptions(cfg: Config, log: Log, jobId: string, reads?: ReadWatch): Options {
  const base = baseOptions(cfg, log)
  const logDecision = (behavior: 'allow' | 'deny', toolName: string, input: Record<string, unknown>) => {
    if (behavior === 'deny') reads?.refused(toolName, input)
    else reads?.passed(toolName, input)
    log(
      `job ${jobId}: ${behavior} ${toolName}${toolName === ZERNIO_GATEWAY ? ` ${String(input.name)}` : toolName === ZERNIO_V2_GATEWAY ? ` ${String(input.operation_id)}` : ''}`,
    )
  }
  return {
    ...base,
    // No shell for a job: the gate below refuses it too, but the model does not see what it cannot use.
    disallowedTools: [...DISALLOWED_TOOLS, ...SHELL_TOOLS],
    // No hook of a skill or of the settings runs either, as in a scheduled routine (agent.ts). The hooks of the service stay on.
    settings: { disableSkillShellExecution: true, disableAllHooks: true },
    permissionMode: 'default',
    hooks: {
      ...base.hooks,
      PreToolUse: [
        ...(base.hooks?.PreToolUse ?? []),
        jobGateHook(
          (toolName, input) => logDecision('deny', toolName, input),
          (toolName, input) => reads?.passed(toolName, input),
        ),
      ],
    },
    canUseTool: async (toolName, toolInput) => {
      const decision = jobToolDecision(toolName, toolInput)
      logDecision(decision.behavior, toolName, toolInput)
      return decision.behavior === 'allow' ? { behavior: 'allow', updatedInput: toolInput } : decision
    },
  }
}

export class JobRunner {
  private store: Store
  private manager: SessionManager
  private callback: CallbackSender
  private cfg: Config
  private log: Log
  private fetchImpl: typeof fetch
  private login: LoginWatch | null
  /** Queued jobs that wait for a Claude login; they go on when the login works (login.ts checks it, less and less often). */
  private waiting = new Set<string>()

  /** The SDK's `query`; tests pass their own. */
  private start: typeof query

  constructor(
    store: Store,
    manager: SessionManager,
    callback: CallbackSender,
    cfg: Config,
    log: Log,
    fetchImpl: typeof fetch = fetch,
    login: LoginWatch | null = null,
    start: typeof query = query,
  ) {
    this.login = login
    login?.onWorking(() => this.retryWaiting())
    this.store = store
    this.manager = manager
    this.callback = callback
    this.cfg = cfg
    this.log = log
    this.fetchImpl = fetchImpl
    this.start = start
  }

  /** Jobs that were running when the service stopped fail; queued ones are picked up again. */
  recover(): void {
    for (const job of this.store.listJobsByStatus('running')) {
      const error = 'madison-agentd restarted while this job was running'
      const text = this.failureText('internal', error)
      const { text: message } = reportError({ where: `job ${job.id} (${job.kind}) failed (internal)`, error, text, log: this.log })
      this.store.finishJob(job.id, {
        error: { code: 'internal', message },
        costUsd: null,
      })
      void this.callback.notifyJob(job.id)
    }
    for (const job of this.store.listJobsByStatus('queued')) this.enqueue(job.id)
  }

  /** The jobs that wait for a Claude login go back to the queue: it works now, or new jobs run on another runtime. */
  retryWaiting(): void {
    const ids = [...this.waiting]
    this.waiting.clear()
    for (const id of ids) this.enqueue(id)
  }

  enqueue(jobId: string): void {
    this.manager.withSlot(() => this.run(jobId))
  }

  private async run(jobId: string): Promise<void> {
    const job = this.store.getJob(jobId)
    if (!job || job.status !== 'queued') return
    // On a Codex or Gemini install jobs run there: a Claude login is not needed.
    if (this.login?.needed && !this.manager.codexServer && !this.manager.geminiHost) return this.waitForLogin(job)
    this.store.markJobRunning(jobId)
    this.log(`job ${jobId} (${job.kind}): started`)
    try {
      const start = featureStart()
      const { result, costUsd } = await this.execute(job).catch(async (err: Error) => {
        // Refused for a field that Claude Code adds by itself: once more, without it. A job only reads, so nothing is done twice.
        if (!(err instanceof JobError) || !noteRefusedFeature(err.message, start, this.log)) throw err
        const again = await this.execute(job)
        return { ...again, costUsd: again.costUsd === null ? err.costUsd : again.costUsd + (err.costUsd ?? 0) }
      })
      if (costUsd) this.login?.worked()
      this.store.finishJob(jobId, { result, costUsd })
      this.log(`job ${jobId}: succeeded`)
    } catch (err) {
      if (err instanceof LoginNeededError && this.login) {
        this.store.requeueJob(jobId)
        this.login.refused()
        return this.waitForLogin(job)
      }
      const e = err as Error
      const code = e instanceof JobError ? e.code : 'internal'
      // The app stores this text and shows it on the page of the runs: words with an error id. The log has the error itself.
      const { text: message } = reportError({
        where: `job ${jobId} (${job.kind}) failed (${code})`,
        error: e instanceof ModelRunError ? e.logged : e.message,
        text: this.failureText(code, e.message),
        log: this.log,
        mask: maskForLog,
      })
      this.store.finishJob(jobId, { error: { code, message }, costUsd: e instanceof JobError ? e.costUsd : null })
    }
    void this.callback.notifyJob(jobId)
  }

  /** Words for a job that failed: the kind of the provider's error when the model, its login or its program failed. */
  private failureText(code: string, message: string): string {
    if (!message.startsWith('agent run failed') && message !== LOGIN_NEEDED_MESSAGE) return jobFailureWords(`${code}: ${message}`)
    if (message.includes(NO_ENDPOINT_KEY)) return `${NO_ENDPOINT_KEY} Later checks run as planned.`
    const provider = this.manager.codexServer?.company ?? (this.manager.geminiHost ? 'gemini' : 'claude')
    return modelErrorText({ provider, kind: modelErrorKindOf(provider, { text: message }), run: 'job' })
  }

  /** A read the gate refused and the job never made with the allowed tool goes in the log and in the result. */
  private withMissedReads(job: Job, result: Record<string, unknown>, missed: string[]): Record<string, unknown> {
    if (missed.length === 0) return result
    this.log(`job ${job.id}: missed reads: ${missed.join(', ')}`)
    const { result: noted, trimmed } = noteMissedReads(job.kind, result, missedReadLine(missed))
    const problem = noted === result ? 'no field for it' : checkJobResult(job.kind, noted)
    if (problem === null) {
      if (trimmed.length) this.log(`job ${job.id}: the missed-reads line cut: ${trimmed.join(', ')}`)
      return noted
    }
    this.log(`job ${job.id}: missed reads not in the result: ${problem}`)
    return result
  }

  private waitForLogin(job: Job): void {
    this.waiting.add(job.id)
    this.log(`job ${job.id} (${job.kind}): waits for a Claude login (docs/user/claude-login.md)`)
  }

  private async execute(job: Job): Promise<{ result: Record<string, unknown>; costUsd: number | null }> {
    const kind = JOB_KINDS[job.kind]
    const build = PROMPTS[job.kind]
    const runtime = JOB_RUNTIME[job.kind]
    if (!kind || !build || !runtime) throw new JobError('invalid_request', `unknown job kind "${job.kind}"`)
    const codex = this.manager.codexServer
    const gemini = codex ? null : this.manager.geminiHost
    const { prompt, input } = await build(job, inputConfigFor(this.cfg, this.store.getJobCallbackApp(job.id)), this.fetchImpl)

    // Nothing to judge: answer without spending a model call.
    const empty = EMPTY_RESULTS[job.kind]?.(input)
    if (empty) {
      const problem = checkJobResult(job.kind, empty)
      if (problem) throw new JobError('internal', `empty ${job.kind} result does not match its schema: ${problem}`)
      this.log(`job ${job.id}: nothing to review, finished without starting the agent`)
      return { result: empty, costUsd: 0 }
    }

    // Every job reads the live checkout and writes nothing.
    const run = { prompt, input, timeoutMs: this.cfg.jobTimeoutMs * runtime.timeoutMultiplier, maxTurns: runtime.maxTurns }
    if (gemini) return this.executeOnGemini(job, gemini, run)
    if (codex) return this.executeOnCodex(job, codex, run)

    const reads = new ReadWatch()
    const options = jobSessionOptions(this.cfg, this.log, job.id, reads)

    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), this.cfg.jobTimeoutMs * runtime.timeoutMultiplier)
    const queue = new InputQueue<SDKUserMessage>()
    const expected = expectedServers(this.cfg)
    const mcp = mcpServersFor(this.cfg, { kind: 'job', jobId: job.id })
    const call = this.manager.lastCalls?.start('claude')
    let q: ReturnType<typeof query>
    try {
      q = this.start({
        prompt: queue,
        options: {
          ...options,
          cwd: this.cfg.agentCwd,
          // Jobs return structured output to a machine, so no chart server. Through the MCP auth proxy when it is on,
          // with the read-only job gate on every tool call (mcp-proxy.ts).
          mcpServers: mcp.servers,
          // The API rejects size keywords; Ajv checks the full schema below.
          outputFormat: { type: 'json_schema', schema: forModel(kind.result) },
          persistSession: false,
          maxTurns: runtime.maxTurns,
          abortController: abort,
          ...(this.cfg.jobModel ? { model: this.cfg.jobModel } : {}),
        },
      })
    } catch (err) {
      clearTimeout(timer)
      mcp.release()
      throw err
    }
    try {
      await assertNoConnectors(q, expected)
      queue.push({ type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null, session_id: '' })
      for await (const m of q) {
        if (m.type === 'system' && m.subtype === 'init') {
          const violation = findConnectorViolation(m.mcp_servers, m.tools, expected)
          if (violation) throw new JobError('internal', `blocked: ${violation}`)
        }
        if (m.type === 'assistant' && isLoginError(m.error)) {
          call?.failed({ type: m.error, text: messageText(m) })
          throw new LoginNeededError()
        }
        if (m.type !== 'result') continue
        const costUsd = m.total_cost_usd ?? null
        if (m.subtype !== 'success' || m.is_error) {
          const detail = m.subtype === 'success' ? m.result : m.errors.join('; ') || m.subtype
          if (!abort.signal.aborted) call?.failed({ text: detail })
          throw new ModelRunError('claude', detail, costUsd)
        }
        call?.worked()
        const result = await this.accept(job, input, m.structured_output, costUsd, reads.missed())
        return { result, costUsd }
      }
      throw new JobError('internal', abort.signal.aborted ? 'job timed out' : 'agent process ended without a result')
    } catch (err) {
      if (abort.signal.aborted && !(err instanceof JobError)) throw new JobError('internal', 'job timed out')
      throw err
    } finally {
      clearTimeout(timer)
      queue.end()
      q.close()
      mcp.release()
    }
  }

  /**
   * The checks of a job's answer, whatever ran it: fitted to the schema's limits, checked against the schema and the input,
   * with the missed reads.
   */
  private async accept(
    job: Job,
    input: unknown,
    structured: unknown,
    costUsd: number | null,
    missed: string[],
  ): Promise<Record<string, unknown>> {
    const { result: output, trimmed } = fitJobResult(job.kind, structured)
    if (trimmed.length) this.log(`job ${job.id}: trimmed to the schema limits: ${trimmed.join(', ')}`)
    const problem = checkJobResult(job.kind, output)
    if (problem) throw new JobError('invalid_result', `agent output did not match the ${job.kind} schema: ${problem}`, costUsd)
    let result = output as Record<string, unknown>
    const inconsistent = checkJobConsistency(job.kind, input, result, (msg) => this.log(`job ${job.id}: ${msg}`))
    if (inconsistent) throw new JobError('invalid_result', `agent output does not fit the ${job.kind} input: ${inconsistent}`, costUsd)
    result = this.withMissedReads(job, result, missed)
    return result
  }

  /**
   * A job on Codex (MADISON_PROVIDER=codex): one turn on a thread that Codex does not keep, bound to the job in the MCP
   * proxy, whose job gate decides each call as the Claude job's canUseTool does. Madison's tools on the proxy are its
   * file tools (harness-tools.ts): they read the live checkout, and a job's write_knowledge_file is refused.
   * Codex makes its last answer fit the result schema (strict, as forModel gives it); the answer then goes through the
   * same checks. Codex reports no cost, and no missed reads.
   */
  private async executeOnCodex(
    job: Job,
    codex: CodexServer,
    run: { prompt: string; input: unknown; timeoutMs: number; maxTurns: number },
  ): Promise<{ result: Record<string, unknown>; costUsd: number | null }> {
    const kind = JOB_KINDS[job.kind]!
    const cwd = this.cfg.agentCwd
    this.manager.setJobFolder(job.id, this.manager.brainFolder(cwd, false))
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), run.timeoutMs)
    // The access this job starts on: its refusal or its success says nothing of one typed while it ran.
    const access = this.manager.codexAccessId()
    const accessKind = this.manager.codexAccessKind()
    const call = this.manager.lastCalls?.start(codex.company)
    try {
      let answer: string
      try {
        answer = await codexOnce(codex, {
          cwd,
          instructions: `${codexInstructions(cwd)}\n\n${CODEX_JOB_NOTE}`,
          text: run.prompt,
          outputSchema: forModel(kind.result),
          scope: { kind: 'job', jobId: job.id },
          signal: abort.signal,
          // As the job's maxTurns on Claude: a turn of Claude holds one or more tool calls, so this is the stricter limit.
          maxToolCalls: run.maxTurns,
          freeTools: JOB_FREE_TOOLS,
        })
      } catch (err) {
        if (abort.signal.aborted) throw new JobError('internal', 'job timed out')
        const { message } = err as Error
        call?.failed({ type: isCodexUnauthorized(err) ? 'unauthorized' : null, text: message })
        if (isCodexUnauthorized(err) && codex.company === 'openrouter')
          throw new JobError('internal', 'agent run failed: OpenRouter refused the key (docs/user/model-providers.md): check it')
        if (isCodexUnauthorized(err)) {
          this.manager.codexRefused(access)
          throw new JobError(
            'internal',
            accessKind === 'key'
              ? 'agent run failed: OpenAI refused the key (docs/user/model-providers.md): check it'
              : 'agent run failed: Codex is not logged in (docs/user/model-providers.md): log it in again',
          )
        }
        throw new ModelRunError(codex.company, message)
      }
      // Codex answered: its sign-in works.
      if (codex.company === 'codex') this.manager.codexWorked(access)
      call?.worked()
      if (!answer.trim()) throw new JobError('internal', 'agent process ended without a result')
      let structured: unknown
      try {
        structured = JSON.parse(answer)
      } catch {
        throw new JobError('invalid_result', `agent output is not JSON: ${errorForLog(answer, 200, maskForLog)}`)
      }
      return { result: await this.accept(job, run.input, structured, null, []), costUsd: null }
    } finally {
      clearTimeout(timer)
      this.manager.setJobFolder(job.id, null)
    }
  }

  /**
   * A job on Gemini (MADISON_PROVIDER=gemini): one turn in a session of the install's Gemini CLI, with a proxy key and
   * thread of its own bound to the job, so the proxy decides each call by the job's rules (reads only), as for Codex. Its
   * file tools read the live checkout. ACP has
   * no structured output: the message asks for JSON that fits the result schema, and the answer goes through the same
   * checks. Gemini reports no cost here, and no missed reads.
   */
  private async executeOnGemini(
    job: Job,
    gemini: GeminiHost,
    run: { prompt: string; input: unknown; timeoutMs: number; maxTurns: number },
  ): Promise<{ result: Record<string, unknown>; costUsd: number | null }> {
    const kind = JOB_KINDS[job.kind]!
    const proxy = this.cfg.mcpProxy
    if (!proxy) throw new JobError('internal', 'agent run failed: Gemini runs only through the MCP proxy, and it is off')
    const cwd = this.cfg.agentCwd
    this.manager.setJobFolder(job.id, this.manager.brainFolder(cwd, false))
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), run.timeoutMs)
    const call = this.manager.lastCalls?.start('gemini')
    try {
      let answer: string
      try {
        answer = await geminiOnce(gemini, {
          instructions: `${GEMINI_JOB_NOTE}\n\n${jsonInstructions(forModel(kind.result))}`,
          text: run.prompt,
          mcp: geminiMcp(proxy, this.cfg.mcp.servers, { kind: 'job', jobId: job.id }),
          signal: abort.signal,
          maxToolCalls: run.maxTurns,
          freeTools: JOB_FREE_TOOLS,
        })
      } catch (err) {
        if (abort.signal.aborted) throw new JobError('internal', 'job timed out')
        const { message } = err as Error
        call?.failed({ text: message })
        if (err instanceof GeminiOnceError && err.login)
          throw new JobError('internal', 'agent run failed: the Gemini API refused the key (docs/user/model-providers.md): check it')
        throw new ModelRunError('gemini', message)
      }
      call?.worked()
      if (!answer.trim()) throw new JobError('internal', 'agent process ended without a result')
      const structured = jsonAnswer(answer)
      if (structured === null) throw new JobError('invalid_result', `agent output is not JSON: ${errorForLog(answer, 200, maskForLog)}`)
      return { result: await this.accept(job, run.input, structured, null, []), costUsd: null }
    } finally {
      clearTimeout(timer)
      this.manager.setJobFolder(job.id, null)
    }
  }
}
