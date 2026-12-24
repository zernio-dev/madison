// A rule from plain words (`POST /rules/draft`): one short run of Claude Code turns a person's sentence into one rule in the shape of
// propose_rule. The run has no tools: the web app reads Zernio's catalogue and the account's numbers before it and sends them as data.
// The answer is a draft. Nothing here saves a rule: only a person does, in the form of the web app.

import { query } from '@anthropic-ai/claude-agent-sdk'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { chmodSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { Config } from './config.ts'
import { isLoginError, type LoginWatch } from './login.ts'
import {
  RULE_DRAFT_FAILED,
  RULE_DRAFT_LATE,
  RULE_DRAFT_PROMPT,
  RULE_WORDS_MAX,
  type RuleDraftAnswer,
  ruleDraftAnswer,
  type RuleDraftRequest,
  ruleDraftMessage,
  ruleDraftSchema,
} from '@madison/chat-tools'
import { modelErrorKind, modelErrorText, type ModelProviderName } from '@madison/errors'
import type { CodexLoginWatch } from './codex-login.ts'
import { shortTurn } from './refused-feature.ts'
import { type CodexServer, codexOnce, isCodexUnauthorized, NO_ENDPOINT_KEY } from './runtime/codex.ts'
import { fromStrict, strictSchema } from './runtime/codex-schema.ts'
import { type GeminiHost, geminiHostOf, geminiOnce, GeminiOnceError, type GeminiSource } from './runtime/gemini.ts'
import { jsonAnswer, jsonInstructions } from './runtime/job-answer.ts'
import { forModel } from './schema.ts'
import { type CodexSource, codexServerOf, smallTurnOptions } from './titles.ts'
import { HttpError } from './types.ts'

/** The data the web app sends with the words (the catalogue of one platform, the figures), as JSON. */
export const RULE_CONTEXT_MAX_CHARS = 40_000
const DRAFT_TIMEOUT_MS = 60_000
/** Each draft is a CLI process: a cap keeps a burst from crowding the chats out of memory. */
const MAX_DRAFTS_IN_FLIGHT = 2
/** The structured answer takes one tool call; a wrong shape gets the CLI's own second try. */
const DRAFT_MAX_TURNS = 4
/** The only tool of the run: Claude Code's own, which carries the structured answer. */
const STRUCTURED_OUTPUT = 'StructuredOutput'

/** The answer's JSON schema as Claude Code takes it, without the size and pattern keywords (checkRuleProposal checks them after). */
export const RULE_DRAFT_SCHEMA = (() => {
  const { $schema: _drop, ...schema } = z.toJSONSchema(ruleDraftSchema, { io: 'input' }) as Record<string, unknown>
  return forModel(schema)
})()

/** The same answer as Codex's strict structured output takes it (runtime/codex-schema.ts); made on first use, so a Claude install never needs it. */
let strictDraftSchema: unknown
const RULE_DRAFT_STRICT_SCHEMA = (): unknown => (strictDraftSchema ??= strictSchema(RULE_DRAFT_SCHEMA))

export type RuleDraftWriter = (request: RuleDraftRequest) => Promise<RuleDraftAnswer>

export const NO_CLAUDE_LINE = 'Log in to Claude first: Madison needs it to write a rule from your words. The form works without it.'
export const NO_CODEX_LINE =
  "Madison's OpenAI login does not work: the person who runs Madison logs Codex in again. The form works without it."
export const NO_OPENAI_KEY_LINE =
  "Madison's OpenAI API key does not work: the person who runs Madison checks it in the settings. The form works without it."
export const NO_GEMINI_LINE =
  "Madison's Gemini API key does not work: the person who runs Madison checks it in the settings. The form works without it."

/**
 * Writes one rule draft with the same Claude login as the chats. One run with no tools but Claude Code's structured answer, no MCP
 * servers, no project settings or CLAUDE.md (an empty temporary cwd), no saved session. One draft at a time per person, two in all.
 * With `codex` (MADISON_PROVIDER=codex; or a getter of it, read at each draft) the run is one Codex turn instead, on a thread that Codex does not keep and that is bound to
 * nothing in the MCP proxy, so no tool call passes; Codex makes its answer fit the schema, and the same check follows.
 * With `gemini` (MADISON_PROVIDER=gemini; or a getter of it, read at each draft) it is one Gemini turn in a session with no tools; the answer is asked for as JSON in
 * the message (ACP has no structured output), and the same check follows.
 */
export function ruleDraftWriter(
  cfg: Config,
  log: (msg: string) => void,
  login: Pick<LoginWatch, 'needed' | 'refused'> | null = null,
  run: typeof query = query,
  codexSource: CodexSource = null,
  codexLogin: Pick<CodexLoginWatch, 'refused' | 'accessId' | 'accessKind'> | null = null,
  geminiSource: GeminiSource = null,
): RuleDraftWriter {
  const people = new Set<string>()
  let cwd: string | undefined
  return async ({ text, userEmail, customerId, context }) => {
    const codex = codexServerOf(codexSource)
    const gemini = geminiHostOf(geminiSource)
    if (text.length > RULE_WORDS_MAX) throw new HttpError(400, 'invalid_request', `text is longer than ${RULE_WORDS_MAX} characters`)
    if (!codex && !gemini && login?.needed) throw new HttpError(409, 'login_needed', NO_CLAUDE_LINE)
    const person = userEmail.toLowerCase()
    if (people.has(person)) throw new HttpError(409, 'conflict', 'Madison is still writing your last rule. Wait for it, then try again.')
    if (people.size >= MAX_DRAFTS_IN_FLIGHT) throw new HttpError(503, 'busy', 'Madison is writing other rules now. Try again in a minute.')
    if (cwd === undefined) {
      const dir = mkdtempSync(join(tmpdir(), 'madison-rule-draft-'))
      // The agent user (AGENT_USER) must enter it; it stays empty.
      if (cfg.agentUser) chmodSync(dir, 0o755)
      cwd = dir
    }
    people.add(person)
    // The access this draft starts on: a refusal of it says nothing of one typed while it ran.
    const codexAccess = codexLogin?.accessId() ?? null
    const byKey = codexLogin?.accessKind() === 'key'
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), DRAFT_TIMEOUT_MS)
    try {
      if (codex) return await draftOnCodex(codex, { cwd, text, customerId, context, signal: abort.signal }, log)
      if (gemini) return await draftOnGemini(gemini, { text, customerId, context, signal: abort.signal }, log)
      const turn = {
        prompt: ruleDraftMessage({ text, customerId, context }),
        options: (): Options => ({
          ...smallTurnOptions(cfg, (line) => log(`rule draft: claude stderr: ${line.slice(0, 500)}`), log),
          cwd,
          systemPrompt: RULE_DRAFT_PROMPT,
          // No tool of its own: the CLI adds the one that carries the answer, and only that one may run.
          canUseTool: async (toolName, input) =>
            toolName === STRUCTURED_OUTPUT
              ? { behavior: 'allow', updatedInput: input }
              : { behavior: 'deny', message: 'This call uses no tools.' },
          outputFormat: { type: 'json_schema', schema: RULE_DRAFT_SCHEMA },
          maxTurns: DRAFT_MAX_TURNS,
          model: cfg.jobModel ?? undefined,
          abortController: abort,
        }),
      }
      for await (const m of shortTurn(run, turn, log)) {
        if (m.type === 'assistant' && isLoginError(m.error)) {
          login?.refused()
          throw new HttpError(409, 'login_needed', NO_CLAUDE_LINE)
        }
        if (m.type !== 'result') continue
        if (m.subtype !== 'success' || m.is_error) {
          log(`rule draft: the run failed: ${m.subtype === 'success' ? m.result.slice(0, 300) : m.errors.join('; ') || m.subtype}`)
          throw draftFailed('claude', m.subtype === 'success' ? m.result : m.errors.join('; '))
        }
        return ruleDraftAnswer(m.structured_output, customerId, log)
      }
      throw new HttpError(
        abort.signal.aborted ? 504 : 502,
        abort.signal.aborted ? 'timeout' : 'draft_failed',
        abort.signal.aborted ? RULE_DRAFT_LATE : RULE_DRAFT_FAILED,
      )
    } catch (err) {
      if (err instanceof HttpError) throw err
      // Trying again cannot help: the sign-in must be made again. /health shows it after the check.
      if (err instanceof GeminiOnceError && err.login) {
        log(`rule draft: the Gemini API refused the key: ${err.message.slice(0, 300)}`)
        throw new HttpError(409, 'login_needed', NO_GEMINI_LINE)
      }
      if (isCodexUnauthorized(err)) {
        log(`rule draft: Codex is not logged in: ${(err as Error).message.slice(0, 300)}`)
        codexLogin?.refused(codexAccess)
        throw new HttpError(409, 'login_needed', byKey ? NO_OPENAI_KEY_LINE : NO_CODEX_LINE)
      }
      log(`rule draft: ${abort.signal.aborted ? 'timed out' : (err as Error).message}`)
      throw abort.signal.aborted
        ? new HttpError(504, 'timeout', RULE_DRAFT_LATE)
        : draftFailed(codex ? 'codex' : gemini ? 'gemini' : 'claude', (err as Error).message)
    } finally {
      clearTimeout(timer)
      people.delete(person)
    }
  }
}

/** Why there is no draft: what the provider's error says, in Madison's words. The error itself is in the log only. */
function draftFailed(provider: ModelProviderName, text: string): HttpError {
  const kind = modelErrorKind({ text })
  if (text.includes(NO_ENDPOINT_KEY)) return new HttpError(502, 'draft_failed', `${NO_ENDPOINT_KEY} You can also fill in the form.`)
  const why = kind === 'other' || kind === 'too-long' ? null : modelErrorText({ provider, kind, run: 'draft' })
  return new HttpError(502, 'draft_failed', why ? `${why} You can also fill in the form.` : RULE_DRAFT_FAILED)
}

/** One draft on Codex: its answer, parsed and brought back to the schema, or a 502. A stop throws, for the caller's 504. */
async function draftOnCodex(
  codex: CodexServer,
  {
    cwd,
    text,
    customerId,
    context,
    signal,
  }: Pick<RuleDraftRequest, 'text' | 'customerId' | 'context'> & { cwd: string; signal: AbortSignal },
  log: (msg: string) => void,
): Promise<RuleDraftAnswer> {
  const answer = await codexOnce(codex, {
    cwd,
    instructions: RULE_DRAFT_PROMPT,
    text: ruleDraftMessage({ text, customerId, context }),
    outputSchema: RULE_DRAFT_STRICT_SCHEMA(),
    signal,
    // As DRAFT_MAX_TURNS on Claude: a draft has no tools, and a model that tries refused calls again stops here.
    maxToolCalls: DRAFT_MAX_TURNS,
  })
  let output: unknown
  try {
    output = JSON.parse(answer)
  } catch {
    log(`rule draft: the Codex answer is not JSON: ${answer.slice(0, 300)}`)
    throw new HttpError(502, 'draft_failed', RULE_DRAFT_FAILED)
  }
  return ruleDraftAnswer(fromStrict(output, RULE_DRAFT_SCHEMA), customerId, log)
}

/** One draft on Gemini: its answer, read as JSON and checked as Codex's is, or a 502. A stop throws, for the caller's 504. */
async function draftOnGemini(
  gemini: GeminiHost,
  { text, customerId, context, signal }: Pick<RuleDraftRequest, 'text' | 'customerId' | 'context'> & { signal: AbortSignal },
  log: (msg: string) => void,
): Promise<RuleDraftAnswer> {
  const answer = await geminiOnce(gemini, {
    instructions: `${RULE_DRAFT_PROMPT}\n\n${jsonInstructions(RULE_DRAFT_SCHEMA)}`,
    text: ruleDraftMessage({ text, customerId, context }),
    signal,
  })
  const output = jsonAnswer(answer)
  if (output === null) {
    log(`rule draft: the Gemini answer is not JSON: ${answer.slice(0, 300)}`)
    throw new HttpError(502, 'draft_failed', RULE_DRAFT_FAILED)
  }
  return ruleDraftAnswer(output, customerId, log)
}
