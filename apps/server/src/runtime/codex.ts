// The Codex runtime: OpenAI's own agent program, `codex app-server`, behind the AgentProcess interface.
// One app-server per install (one login file, as OpenAI asks), one Codex thread per chat. After the MCP server list changed
// (the Zernio key came or went), the login or its key changed, or the ChatGPT login file changed (a sign-in, or Codex's own
// refresh), an old app-server runs on beside the new one until the turns on it end (renewProcesses closes those chats after
// their turn): accepted, because the overlap is short. Codex runs with no shell and no
// file tools; its only tools are Madison's MCP servers through the MCP proxy, under one key for the whole process. The
// proxy finds each call's chat from the thread id Codex sends with it (bindThread). The conversation id Madison stores
// is `codex:<threadId>`, so a chat stays on the runtime it started with.

import { loginFileStamp } from '../codex-login.ts'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { programLineForLog } from '@madison/errors'
import { modelErrorForLog } from '../last-calls.ts'
import type { ProxyScope, ReadOnlyGate } from '../mcp-proxy.ts'
import { codexConfigToml, OPENAI_KEY_ENV, PROXY_KEY_ENV, type CodexLogin } from './codex-config.ts'
import { CodexRpc, RpcError, startCodexRpc, type RpcMessage } from './codex-rpc.ts'
import { programLine } from './program-lines.ts'
import type { AgentEvent, AgentProcess, AssistantBlock, ChainPoint, TurnResult, UserTurn } from './types.ts'

/** The company that a Codex process works with: OpenAI (or the endpoint of the settings), or OpenRouter (runtime/openrouter.ts), each in a process of its own. */
export type CodexCompany = 'codex' | 'openrouter'
const CODEX_PREFIX = 'codex:'
const OPENROUTER_PREFIX = 'openrouter:'
const PREFIX: Record<CodexCompany, string> = { codex: CODEX_PREFIX, openrouter: OPENROUTER_PREFIX }
/** What the chat says when Codex's login does not work; the person who runs Madison fixes it on the server. */
export const CODEX_LOGIN_MESSAGE =
  'OpenAI did not accept the key or the login of Madison. The person who runs Madison checks it in Settings, or OPENAI_API_KEY in its .env when the key is there.'
export const isCodexConversation = (id: string | null | undefined): boolean => !!id && id.startsWith(CODEX_PREFIX)
/** A chat that runs on Codex with OpenRouter: its history goes to no other company, and theirs never comes to it. */
export const isOpenRouterConversation = (id: string | null | undefined): boolean => !!id && id.startsWith(OPENROUTER_PREFIX)
const threadOf = (conversationId: string) => conversationId.slice(conversationId.indexOf(':') + 1)

/** What the Codex runtime needs from the MCP proxy (mcp-proxy.ts). */
export type CodexProxy = {
  processServers(
    all: Record<string, McpServerConfig>,
    opts?: { gated?: boolean },
  ): { servers: Record<string, McpServerConfig>; key: string; release(): void }
  bindThread(key: string, threadId: string, scope: ProxyScope, gate?: ReadOnlyGate | null): void
  unbindThread(key: string, threadId: string): void
}

/** A question Codex asks the person (its request_user_input tool), and the answers by question id. */
export type CodexQuestion = { id: string; header: string; question: string; options: { label: string; description: string }[] }
export type AskPerson = (questions: CodexQuestion[], signal: AbortSignal) => Promise<Record<string, string[]> | null>

type ThreadHandler = {
  notify(n: RpcMessage): void
  ask: AskPerson
  /** The app-server ended under the thread. */
  lost(reason: string): void
}

export type CodexServerOptions = {
  bin: string
  /** Madison's CODEX_HOME: its config.toml is rewritten at each start; a ChatGPT login file stays in it. */
  home: string
  model: string | null
  /** How Codex signs in: fixed, or read at each start (a key typed in the web app can come, change or go: runtime/codex-keys.ts). */
  login: CodexLogin | (() => CodexLogin)
  /** The OpenAI API key for `login.kind === 'apiKey'`, read at each start. */
  apiKey?: () => string | null
  proxy: CodexProxy
  /** Every configured MCP server, read at each start (the Zernio key can come later); the proxy gives Codex the ones it reaches through it. */
  servers: () => Record<string, McpServerConfig>
  /** The names in `servers` that only a chat may have: a job and a scheduled run start their thread with these off. */
  chatOnly?: () => string[]
  log: (msg: string) => void
  version: string
  /** The company of the process; `codex` when left out. It names the conversations, and the provider in an error. */
  company?: CodexCompany
  /** What a turn says when the process has no key; else the words for an endpoint of the settings. */
  noKey?: string
  /** The settings of one thread on `model`, as `config` of thread/start: what a model of this company needs. */
  threadConfig?: (model: string | null) => Record<string, unknown>
  /**
   * Why a thread on `model` can only read, or null, read at each of its calls (read-only-gate.ts). With it, no thread runs with no gate.
   * `endpoint`: the one of the app-server that holds the thread, which goes on there also after another choice.
   */
  gate?: (model: string | null, endpoint: string | null) => string | null
  /** Adds to the text of an error what the company says of the key (runtime/openrouter.ts). */
  explain?: (message: string) => Promise<string>
  /** For tests: starts the app-server with this env. */
  start?: (env: NodeJS.ProcessEnv) => Promise<CodexRpc>
}

/**
 * A running app-server. `endpoint`: the custom endpoint that it calls, or null for the company's own. `noOwn`: the settings of a thread
 * that may not have the servers for chats only. A key for each server, and only for one that this app-server has: Codex does not take the
 * settings of a server without an address.
 */
type Connection = { rpc: CodexRpc; key: string; generation: number; endpoint: string | null; noOwn: Record<string, false> }

/** The one app-server of the install: started on first use, and again after it ended. */
export class CodexServer {
  private running: Promise<Connection> | null = null
  /** Each start has its own number: a process that ends only ends the threads of its own start. */
  private generation = 0
  private threads = new Map<string, ThreadHandler & { generation: number }>()
  /** The configured servers and the login the running app-server was started with (`started()`). */
  private startedWith = ''
  /** App-servers started with an old server list: each stops when the last of its threads ends. */
  private retired = new Map<number, CodexRpc>()
  /** By thread: the end of the chat that had it, while it is on its way (`leave`). */
  private leaving = new Map<string, Promise<unknown>>()
  /** By start number: the threads that asked for the app-server and are not registered yet. They keep it running too. */
  private opening = new Map<number, number>()

  /** What the last app-server was given: its key, and the one of Madison's own MCP address. For the lines of the log. */
  private given: (string | undefined)[] = []

  readonly opts: CodexServerOptions

  constructor(opts: CodexServerOptions) {
    this.opts = opts
  }

  get company(): CodexCompany {
    return this.opts.company ?? 'codex'
  }

  /** What a thread on `model` starts with on top, with `own`: the settings that leave out the servers for chats only. */
  configFor(model: string | null, own: Record<string, false> = {}): { config?: Record<string, unknown> } {
    const config = { ...this.opts.threadConfig?.(model), ...own }
    return Object.keys(config).length > 0 ? { config } : {}
  }

  /** Binds a thread in the proxy, with the gate of the model that it runs on (`runs`) at `endpoint`. */
  bind(key: string, threadId: string, scope: ProxyScope, model: string | null, endpoint: string | null): void {
    const { gate, proxy } = this.opts
    proxy.bindThread(key, threadId, scope, gate ? () => gate(model, endpoint) : null)
  }

  /**
   * The model that a thread runs on, from the answer of Codex that opened it. On OpenRouter it is the one that was asked for, or null: Codex
   * keeps the old model of a thread that it still has open, and each model there has its own gate.
   */
  runs(answer: { model?: unknown } | null | undefined, asked: string | null): { model: string | null; right: boolean } {
    const model = typeof answer?.model === 'string' && answer.model ? answer.model : null
    return { model: model ?? asked, right: this.company !== 'openrouter' || (model !== null && model === asked) }
  }

  /** A chat lets its thread go: the next one that opens it waits for that (`left`), or Codex would not take its settings. */
  leave(threadId: string, done: Promise<unknown>): void {
    this.leaving.set(threadId, done)
    void done.then(() => {
      if (this.leaving.get(threadId) === done) this.leaving.delete(threadId)
    })
  }

  async left(threadId: string): Promise<void> {
    const done = this.leaving.get(threadId)
    if (!done) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([done, new Promise((resolve) => (timer = setTimeout(resolve, LEAVE_MS)))])
    clearTimeout(timer)
  }

  /** An error text with what the company says of the key; the text itself when that takes too long. */
  async explained(message: string): Promise<string> {
    return (await this.opts.explain?.(message).catch(() => message)) ?? message
  }

  /** An error of the app-server as the log may show it. */
  forLog(text: string): string {
    return programLine(text, this.given, 2_000)
  }

  private login(): CodexLogin {
    return typeof this.opts.login === 'function' ? this.opts.login() : this.opts.login
  }

  /**
   * What a start depends on: the configured servers, the login and a digest of its key (never the key itself, which stays
   * only in the app-server's environment). On the ChatGPT login, also the stamp of its login file: an app-server may keep the
   * old tokens in memory, so a new sign-in (the page's or a terminal's) gets a new one for new threads.
   */
  private lastFile: string | null = null

  private started(): string {
    const login = this.login()
    const key = login.kind === 'apiKey' ? (this.opts.apiKey?.() ?? '') : ''
    // A look at the file that failed for a moment (undefined) keeps the last stamp: no new app-server for it.
    let file = login.kind === 'chatgpt' ? loginFileStamp(this.opts.home) : null
    if (file === undefined) file = this.lastFile
    else this.lastFile = file
    return JSON.stringify({ servers: this.opts.servers(), login, key: createHash('sha256').update(key).digest('hex'), file })
  }

  /**
   * The running app-server, the proxy key of this process and its start's number. When the configured MCP servers changed
   * (the Zernio key came or went), or the login, its key or its login file did, new threads go to a new app-server; the old one keeps its
   * threads until they end (renewProcesses closes them after their turn), then stops.
   */
  async connection(): Promise<Connection> {
    const current = this.running
    if (current && this.startedWith !== this.started()) {
      this.running = null
      const old = await current.catch(() => null)
      if (old) {
        if (this.threadsOf(old.generation) > 0) this.retired.set(old.generation, old.rpc)
        else old.rpc.kill()
      }
    }
    this.running ??= this.boot()
    // The start number of this.running: boot() takes it before its first await.
    const generation = this.generation
    this.countOpening(generation, 1)
    const running = this.running
    try {
      return await running
    } catch (err) {
      // A start that failed before its first await is stored after its own catch ran: the next chat starts again.
      if (this.running === running) this.running = null
      this.opened(generation)
      throw err
    }
  }

  /** A thread that asked connection() for this start is registered now, or did not open. */
  opened(generation: number): void {
    this.countOpening(generation, -1)
    this.stopIfDone(generation)
  }

  private countOpening(generation: number, by: number): void {
    const n = (this.opening.get(generation) ?? 0) + by
    if (n > 0) this.opening.set(generation, n)
    else this.opening.delete(generation)
  }

  /** The threads of a start, those still opening included. */
  private threadsOf(generation: number): number {
    let n = this.opening.get(generation) ?? 0
    for (const t of this.threads.values()) if (t.generation === generation) n++
    return n
  }

  /** Stops a retired app-server once no thread of it is left. */
  private stopIfDone(generation: number): void {
    const old = this.retired.get(generation)
    if (old && this.threadsOf(generation) === 0) {
      this.retired.delete(generation)
      old.kill()
    }
  }

  private async boot(): Promise<Connection> {
    const { opts } = this
    const generation = ++this.generation
    const all = opts.servers()
    const chatOnly = opts.chatOnly?.() ?? []
    const login = this.login()
    this.startedWith = this.started()
    const mcp = opts.proxy.processServers(all, { gated: opts.gate !== undefined })
    try {
      const urls: Record<string, string> = {}
      for (const [name, s] of Object.entries(mcp.servers)) if ('url' in s && typeof s.url === 'string') urls[name] = s.url
      mkdirSync(opts.home, { recursive: true, mode: 0o700 })
      chmodSync(opts.home, 0o700)
      writeFileSync(join(opts.home, 'config.toml'), codexConfigToml({ model: opts.model, login, mcpServers: urls }), {
        mode: 0o600,
      })
      // Only what Codex needs: none of the service's own secrets, tokens or callback URL.
      const env: NodeJS.ProcessEnv = { ...codexEnv(opts.home), [PROXY_KEY_ENV]: mcp.key }
      if (login.kind === 'apiKey') {
        // No key (a chosen endpoint with none typed for it, runtime/codex-keys.ts): Codex refuses each turn, as its
        // provider takes the key from this variable only, never from the ChatGPT login.
        const key = opts.apiKey?.()
        if (key) env[OPENAI_KEY_ENV] = key
        else if (login.baseUrl) opts.log(`${this.company}: ${opts.noKey ?? NO_ENDPOINT_KEY}`)
        else throw new Error('Codex is set to an OpenAI API key, and there is none')
      }
      this.given = [env[OPENAI_KEY_ENV], mcp.key]
      const rpc = opts.start
        ? await opts.start(env)
        : await startCodexRpc({ bin: opts.bin, env, cwd: opts.home, clientVersion: opts.version, log: opts.log })
      rpc.listen((n) => {
        const threadId = typeof n.params?.threadId === 'string' ? n.params.threadId : n.params?.thread?.id
        if (typeof threadId === 'string') this.threads.get(threadId)?.notify(n)
      })
      rpc.onServerRequest = (method, params) => this.serverRequest(method, params)
      void rpc.exited.then(({ code, signal }) => {
        // Masked line by line, and cut after it.
        const lines = rpc.stderr.map((line) => programLineForLog(this.company, programLine(line, [env[OPENAI_KEY_ENV], mcp.key], 500)))
        this.opts.log(`codex app-server ended (${signal ?? code})${lines.length ? `: ${lines.join('\n').slice(-500)}` : ''}`)
        mcp.release()
        this.retired.delete(generation)
        if (this.generation === generation) this.running = null
        for (const [id, t] of [...this.threads]) {
          if (t.generation !== generation) continue
          this.threads.delete(id)
          t.lost('The Codex agent program stopped.')
        }
      })
      const noOwn = chatOnly.filter((name) => name in urls).map((name) => [`mcp_servers.${name}.enabled`, false] as const)
      const endpoint = (login.kind === 'apiKey' && login.baseUrl) || null
      return { rpc, key: mcp.key, generation, endpoint, noOwn: Object.fromEntries(noOwn) }
    } catch (err) {
      mcp.release()
      if (this.generation === generation) this.running = null
      throw err
    }
  }

  private async serverRequest(method: string, params: any): Promise<unknown> {
    const thread = typeof params?.threadId === 'string' ? this.threads.get(params.threadId) : undefined
    if (method === 'item/tool/requestUserInput') {
      if (!thread) throw new RpcError(method, -32000, 'no chat for this thread')
      const questions: CodexQuestion[] = (Array.isArray(params.questions) ? params.questions : []).map((q: any) => ({
        id: String(q?.id ?? ''),
        header: String(q?.header ?? ''),
        question: String(q?.question ?? ''),
        options: (Array.isArray(q?.options) ? q.options : []).map((o: any) => ({
          label: String(o?.label ?? ''),
          description: String(o?.description ?? ''),
        })),
      }))
      const answers = await thread.ask(questions, new AbortController().signal)
      const out: Record<string, { answers: string[] }> = {}
      for (const q of questions) out[q.id] = { answers: answers?.[q.id] ?? [] }
      return { answers: out }
    }
    // An MCP server's own confirm step: only staff answer Madison's cards, never the agent.
    if (method === 'mcpServer/elicitation/request') return { action: 'decline', content: null, _meta: null }
    // Approvals (commands, file changes) cannot come: no shell, and approval_policy "never" in a read-only sandbox refuses each patch.
    throw new RpcError(method, -32601, `${method} is not answered by Madison`)
  }

  register(threadId: string, generation: number, handler: ThreadHandler): void {
    this.threads.set(threadId, { ...handler, generation })
  }

  unregister(threadId: string): void {
    const t = this.threads.get(threadId)
    this.threads.delete(threadId)
    if (t) this.stopIfDone(t.generation)
  }

  /** The app-servers that run now, the newest first: an old one still holds the threads that it had open. */
  async runningRpcs(): Promise<CodexRpc[]> {
    const started = await this.running?.catch(() => null)
    return [...(started ? [started.rpc] : []), ...[...this.retired.values()].toReversed()].filter((rpc) => !rpc.closed)
  }

  /** Stops the app-server (on shutdown, or after its login or config changed). */
  async stop(): Promise<void> {
    for (const rpc of this.retired.values()) rpc.kill()
    this.retired.clear()
    const running = this.running
    this.running = null
    if (!running) return
    const { rpc } = await running.catch(() => ({ rpc: null }))
    rpc?.kill()
  }
}

/** What each Codex of Madison gets, with no key. */
export const codexEnv = (home: string): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  LANG: process.env.LANG ?? 'C.UTF-8',
  HOME: home,
  CODEX_HOME: home,
  // Codex reads the git state of the folder where it starts. A chat needs none of it: keep this, so that the git that Codex starts finds no repository.
  GIT_DIR: '/dev/null',
})

/** How long Codex may take to delete one thread. */
const DELETE_TIMEOUT_MS = 30_000

/**
 * The names of the files in Codex's folders of threads (sessions/<year>/<month>/<day>/rollout-<time>-<threadId>.jsonl), or null where it
 * has no such folder. Fails for a folder that is a link or that Madison cannot read: Codex says of a thread there that it does not have it.
 */
function threadFiles(home: string): string[] | null {
  const under = (path: string): string[] | null => {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) return null
    const name = basename(path)
    if (!stat.isDirectory() && (!stat.isSymbolicLink() || name.startsWith('rollout-'))) return [name]
    if (stat.isSymbolicLink()) throw new Error(`${path} is a link, and Madison follows none here`)
    try {
      return readdirSync(path).flatMap((entry) => under(join(path, entry)) ?? [])
    } catch (err) {
      // Gone since the look before.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw err
    }
  }
  const found = ['sessions', 'archived_sessions'].map((name) => under(join(home, name)))
  return found.some((names) => names !== null) ? found.flatMap((names) => names ?? []) : null
}

/**
 * Removes what Codex's shell keeps of these threads. Codex takes its finished file away with the thread, and leaves one that it had not
 * finished (`<thread id>.tmp-<number>`, 0.179.0): it holds the variables of the shell. Follows no link, as `threadFiles`.
 */
function removeSnapshots(home: string, threads: readonly string[]): void {
  const folder = join(home, 'shell_snapshots')
  const stat = lstatSync(folder, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isDirectory()) throw new Error(`${folder} is no folder, and Madison follows no link here`)
  for (const name of readdirSync(folder)) if (threads.some((id) => name.startsWith(`${id}.`))) rmSync(join(folder, name), { force: true })
}
/** A snapshot that Codex still writes while the thread goes comes within this time. */
const SNAPSHOT_MS = 300

/** Deletes one thread through the first app-server that can: one refuses a thread that another still holds. The last refusal, or null. */
async function deleteThread(rpcs: readonly CodexRpc[], threadId: string): Promise<Error | null> {
  let refused: Error | null = null
  for (const rpc of rpcs) {
    try {
      await rpc.request('thread/delete', { threadId }, DELETE_TIMEOUT_MS)
      return null
    } catch (err) {
      // Codex 0.179.0 says one of these of a thread that it does not have.
      if (err instanceof RpcError && /no rollout found|thread not found/i.test(err.message)) return null
      refused = err as Error
    }
  }
  return refused
}

/**
 * Deletes threads of a deleted chat, `conversations` with the oldest first: Codex removes the files of exactly these, and what its own
 * database has of them. It keeps a thread that a fork still needs, so the newest goes first, and again while one more is gone. It asks the
 * app-servers that run, else one that it starts for this, also where Madison does not run on Codex any more.
 * Fails when one stays.
 */
export async function deleteCodexThreads(
  conversations: readonly string[],
  {
    server,
    home,
    start,
    company = 'codex',
  }: { server: Pick<CodexServer, 'runningRpcs'> | null; home: string; start: () => Promise<CodexRpc>; company?: CodexCompany },
): Promise<void> {
  const threads = conversations.filter((id) => id.startsWith(PREFIX[company])).map(threadOf)
  let left = threads.toReversed()
  if (left.length === 0) return
  // With no folder of threads, there is none to delete, and maybe no Codex to ask.
  if (threadFiles(home) === null) return removeSnapshots(home, threads)
  const running = (await server?.runningRpcs()) ?? []
  const rpcs = running.length > 0 ? running : [await start()]
  try {
    for (;;) {
      const kept: string[] = []
      let why: Error | null = null
      for (const threadId of left) {
        const failed = await deleteThread(rpcs, threadId)
        if (!failed) continue
        kept.push(threadId)
        why = failed
      }
      if (kept.length === 0) break
      if (kept.length === left.length) throw new Error(`Codex kept ${kept.length} of its threads: ${why?.message}`)
      left = kept
    }
  } finally {
    if (running.length === 0) for (const rpc of rpcs) rpc.kill()
  }
  // Codex also says that it does not have a thread whose file it cannot use.
  const stay = threadFiles(home)?.filter((name) => threads.some((id) => name.includes(id))) ?? []
  if (stay.length > 0) throw new Error(`Codex said that the threads are gone, and files stay: ${stay.join(', ')}`)
  removeSnapshots(home, threads)
  await new Promise((resolve) => setTimeout(resolve, SNAPSHOT_MS))
  removeSnapshots(home, threads)
}

/** Codex's notifications of one thread, as Madison's agent events. */
export class CodexMapper {
  private turnId: string | null = null
  private startedAt = 0
  private lastText: string | null = null
  private error: { message: string; info: unknown } | null = null
  /** Token totals of the thread: at the start of the turn (null until known), and now. */
  private usageAtStart: { input: number; output: number } | null = null
  private usageNow: { input: number; output: number } | null = null
  /** Turns that ended: an answer to turn/start that comes after the turn's end does not start it again. */
  private done = new Set<string>()

  private conversationId: string

  /** What a turn says when the process has no key (CodexServerOptions.noKey). */
  private noKey: string | undefined

  constructor(conversationId: string, noKey?: string) {
    this.conversationId = conversationId
    this.noKey = noKey
  }

  startTurn(turnId: string): void {
    if (!turnId || this.turnId === turnId || this.done.has(turnId)) return
    this.turnId = turnId
    this.startedAt = Date.now()
    this.lastText = null
    this.error = null
    this.usageAtStart = this.usageNow ? { ...this.usageNow } : null
  }

  get currentTurn(): string | null {
    return this.turnId
  }

  private point(turnId: unknown): ChainPoint {
    return { sdkSessionId: this.conversationId, uuid: String(turnId ?? this.turnId ?? '') }
  }

  private message(id: string, turnId: unknown, content: AssistantBlock[]): AgentEvent {
    return { type: 'assistant', messageId: id, content, chainPoint: this.point(turnId), loginRefused: false }
  }

  apply(n: RpcMessage): AgentEvent[] {
    const p = n.params ?? {}
    switch (n.method) {
      // The turn's id comes here, also when the turn ends before the answer to turn/start.
      case 'turn/started':
        if (p.turn?.id) this.startTurn(String(p.turn.id))
        return []
      case 'item/started': {
        const item = p.item ?? {}
        if (item.type === 'agentMessage') return [{ type: 'activity' }, { type: 'message.start', messageId: String(item.id) }]
        if (item.type === 'mcpToolCall') {
          return [
            { type: 'activity' },
            this.message(String(item.id), p.turnId, [
              { type: 'tool_use', id: String(item.id), name: `mcp__${item.server}__${item.tool}`, input: item.arguments ?? {} },
            ]),
          ]
        }
        return []
      }
      case 'item/agentMessage/delta':
        return typeof p.delta === 'string' && p.delta ? [{ type: 'activity' }, { type: 'text.delta', text: p.delta }] : []
      case 'item/completed': {
        const item = p.item ?? {}
        if (item.type === 'agentMessage') {
          this.lastText = String(item.text ?? '')
          return this.lastText
            ? [{ type: 'activity' }, this.message(String(item.id), p.turnId, [{ type: 'text', text: this.lastText }])]
            : []
        }
        if (item.type === 'reasoning') {
          const thinking = [...(item.summary ?? []), ...(item.content ?? [])].filter(Boolean).join('\n\n')
          return thinking ? [{ type: 'activity' }, this.message(String(item.id), p.turnId, [{ type: 'thinking', thinking }])] : []
        }
        if (item.type === 'mcpToolCall') {
          const isError = item.status === 'failed' || !!item.error || item.result?.isError === true
          const content = item.error?.message ?? toolText(item.result?.content)
          return [
            { type: 'activity' },
            { type: 'tool.results', results: [{ toolUseId: String(item.id), content, isError }], chainPoint: null },
          ]
        }
        if (item.type === 'contextCompaction') return [{ type: 'compacted' }]
        return []
      }
      case 'thread/tokenUsage/updated': {
        const t = p.tokenUsage?.total
        const last = p.tokenUsage?.last
        if (!t) return []
        this.usageNow = { input: Number(t.inputTokens ?? 0), output: Number(t.outputTokens ?? 0) }
        // The first count of a resumed thread is its whole total: this turn's part starts before its last request.
        if (this.turnId && !this.usageAtStart)
          this.usageAtStart = {
            input: this.usageNow.input - Number(last?.inputTokens ?? 0),
            output: this.usageNow.output - Number(last?.outputTokens ?? 0),
          }
        return []
      }
      case 'error':
        if (p.willRetry !== true && p.error) this.error = { message: String(p.error.message ?? 'error'), info: p.error.codexErrorInfo }
        return []
      case 'turn/completed': {
        const turn = p.turn ?? {}
        if (this.turnId && turn.id && turn.id !== this.turnId) return []
        const status = String(turn.status ?? 'failed')
        const ok = status === 'completed'
        const error = turn.error ? { message: String(turn.error.message ?? status), info: turn.error.codexErrorInfo } : this.error
        const events: AgentEvent[] = []
        // The login does not work: the chat shows the sign-in card, as for Claude.
        if (!ok && error?.info === 'unauthorized')
          events.push({
            type: 'assistant',
            messageId: String(turn.id ?? ''),
            content: [],
            chainPoint: this.point(turn.id),
            loginRefused: true,
          })
        events.push({
          type: 'result',
          result: {
            ok,
            text: this.lastText,
            error: ok ? null : plainCodexError(error?.message ?? status, this.noKey),
            ...(!ok && endpointKeyMissing(error?.message ?? '') ? { ownWords: true } : {}),
            numTurns: 1,
            durationMs: this.startedAt ? Date.now() - this.startedAt : 0,
            // Codex reports no price; the token counts below are the measure.
            totalCostUsd: 0,
            usage: {
              inputTokens: Math.max(0, (this.usageNow?.input ?? 0) - (this.usageAtStart?.input ?? 0)),
              outputTokens: Math.max(0, (this.usageNow?.output ?? 0) - (this.usageAtStart?.output ?? 0)),
            },
          },
        })
        if (turn.id) this.done.add(String(turn.id))
        this.turnId = null
        return events
      }
      default:
        return []
    }
  }
}

const TOOL_RESULT_MAX = 20_000

function toolText(content: unknown): string {
  const text = Array.isArray(content)
    ? content.map((b: any) => (b && b.type === 'text' ? String(b.text) : `[${b?.type ?? 'block'}]`)).join('\n')
    : content == null
      ? ''
      : JSON.stringify(content)
  return text.length > TOOL_RESULT_MAX ? text.slice(0, TOOL_RESULT_MAX) : text
}

/** An async stream of event batches that a producer pushes into. */
class Batches implements AsyncIterable<AgentEvent[]> {
  private queue: AgentEvent[][] = []
  private wake: (() => void) | null = null
  private ended = false

  push(batch: AgentEvent[]): void {
    if (this.ended || batch.length === 0) return
    this.queue.push(batch)
    this.wake?.()
  }

  end(): void {
    this.ended = true
    this.wake?.()
  }

  async *[Symbol.asyncIterator](): AsyncIterator<AgentEvent[]> {
    for (;;) {
      const next = this.queue.shift()
      if (next) {
        yield next
        continue
      }
      if (this.ended) return
      await new Promise<void>((resolve) => (this.wake = resolve))
      this.wake = null
    }
  }
}

export type CodexThreadOptions = {
  scope: ProxyScope
  cwd: string
  model: string | null
  baseInstructions: string
  /** A scheduled run: its thread starts without the servers for chats only (`chatOnly`). */
  forRun?: boolean
  /** The chat's stored conversation (`codex:<threadId>`), and the turn to keep up to after a rewind. */
  resume: { conversationId: string; lastTurnId: string | null } | null
  /** Called with the thread's conversation id as soon as Codex has it, also when the chat closed meanwhile. */
  onConversation?: (conversationId: string, endpoint: string | null) => void
  /** Why the stored conversation does not go on at the endpoint that Codex calls now, in words for the person, or null. */
  refuses?: (conversationId: string, endpoint: string | null) => string | null
  ask: AskPerson
  /** A folder only this service and Codex read, for a turn's images. */
  imageDir: string
  log: (msg: string) => void
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

/** How long a chat waits for another process to let its thread go. */
const LEAVE_MS = 5_000
/** Codex closes a thread that nobody has open a moment after its last chat left. A chat that opens it meanwhile asks again so often. */
const OPEN_TRIES = 10
const OPEN_TRY_MS = 300
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** A conversation that does not go on; the message is Madison's own words for the person. `over`: it never does, else a new message tries again. */
class Refused extends Error {
  over: boolean
  constructor(message: string, over = true) {
    super(message)
    this.over = over
  }
}

/** One chat's Codex thread, as an AgentProcess. Turns sent before the thread is ready wait for it. */
export function codexProcess(server: CodexServer, opts: CodexThreadOptions): AgentProcess {
  const batches = new Batches()
  let closed = false
  let threadId: string | null = null
  let mapper: CodexMapper | null = null
  let turnImages: string[] = []
  let ask: AbortController | null = null
  /** A turn/start is on its way; a Stop meanwhile interrupts the turn as soon as its id comes. */
  let starting = false
  let stopWhenStarted = false

  const dropImages = () => {
    for (const path of turnImages) {
      try {
        unlinkSync(path)
      } catch {}
    }
    turnImages = []
  }
  const fail = (message: string, own: Pick<TurnResult, 'ownWords' | 'chatOver'> = {}) => {
    batches.push([
      {
        type: 'result',
        result: {
          ok: false,
          text: null,
          error: message,
          ...own,
          numTurns: 0,
          durationMs: 0,
          totalCostUsd: 0,
          usage: { inputTokens: 0, outputTokens: 0 },
        },
      },
    ])
  }

  const explain = async (events: AgentEvent[]) => {
    for (const e of events) if (e.type === 'result' && e.result.error) e.result.error = await server.explained(e.result.error)
    batches.push(events)
  }

  const openThread = async ({ rpc, key, generation, endpoint, noOwn }: Connection) => {
    // Asked with the app-server that takes the conversation: the choice can change while the chat opens.
    const refused = opts.resume && opts.refuses?.(opts.resume.conversationId, endpoint)
    if (refused) throw new Refused(refused)
    const params = {
      cwd: opts.cwd,
      model: opts.model,
      baseInstructions: opts.baseInstructions,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      ...server.configFor(opts.model, opts.forRun ? noOwn : {}),
    }
    // Without its old turns, which can be more than one line may hold: Madison has them in its own log.
    const old = { ...params, excludeTurns: true }
    const open = async (method: string, params: unknown) => {
      try {
        return await rpc.request(method, params)
      } catch (err) {
        // Codex has no such thread (its answers in Codex 0.179.0): the chat's agent conversation is gone, and agent.ts
        // starts a fresh one. Any other refusal, of a fork for example, keeps the conversation as it was.
        if (err instanceof RpcError && /no rollout found|invalid session id/i.test(err.message))
          throw new Error(`no conversation found: ${err.message}`)
        throw err
      }
    }
    const from = opts.resume && threadOf(opts.resume.conversationId)
    if (from) await server.left(from)
    const openOnce = () =>
      opts.resume
        ? opts.resume.lastTurnId
          ? open('thread/fork', { threadId: from, lastTurnId: opts.resume.lastTurnId, ...old })
          : open('thread/resume', { threadId: from, ...old })
        : rpc.request('thread/start', params)
    // Only a resume can meet the thread as another process left it: still open on the old model, or closing. Each other way makes a new thread.
    const tries = opts.resume && !opts.resume.lastTurnId ? OPEN_TRIES : 0
    let opened: { id: string; runs: string | null } | null = null
    for (let n = 0; !opened; n++) {
      const r = await openOnce().catch((err: unknown) => {
        if (n <= tries && err instanceof RpcError && /is closing/i.test(err.message)) return null
        throw err
      })
      const { model, right } = server.runs(r, opts.model)
      if (r) {
        const id = String(r?.thread?.id ?? '')
        if (!id) throw new Error('Codex gave no thread id')
        if (right) opened = { id, runs: model }
        else await rpc.request('thread/unsubscribe', { threadId: id }).catch(() => {})
      }
      if (opened) break
      if (closed || n >= tries) {
        opts.log(
          `${server.company}: ${r ? `the thread runs on ${model}, not on ${opts.model}` : 'the thread is still closing'}: no turn starts`,
        )
        throw new Refused(
          r
            ? 'This chat did not change to its new model yet. Send your message again.'
            : 'This chat is not ready yet. Send your message again.',
          false,
        )
      }
      await sleep(OPEN_TRY_MS)
    }
    const { id, runs } = opened
    threadId = id
    const conversationId = PREFIX[server.company] + id
    // Before anything that waits: Codex has the thread now, and a chat that closes meanwhile reads no init.
    opts.onConversation?.(conversationId, endpoint)
    mapper = new CodexMapper(conversationId, server.opts.noKey)
    // Before any turn: the proxy refuses a call of a thread it does not know.
    server.bind(key, id, opts.scope, runs, endpoint)
    server.register(id, generation, {
      notify: (n) => {
        const events = mapper!.apply(n)
        if (n.method === 'turn/completed') dropImages()
        // The end of a failed turn waits for what the company says of its key. Nothing of the thread comes after it before the next turn.
        if (server.opts.explain && events.some((e) => e.type === 'result' && e.result.error)) void explain(events)
        else batches.push(events)
      },
      ask: (questions, signal) => {
        ask = new AbortController()
        signal.addEventListener('abort', () => ask?.abort())
        return opts.ask(questions, ask.signal)
      },
      lost: (reason) => {
        if (mapper?.currentTurn) fail(reason)
        batches.end()
      },
    })
    const servers = await mcpStatus(rpc, id).catch(() => [])
    batches.push([
      {
        type: 'init',
        conversationId,
        model: runs ?? '',
        permissionMode: 'default',
        tools: [],
        mcpServers: servers,
      },
    ])
    return { rpc, key, id, bind: () => server.bind(key, id, opts.scope, runs, endpoint) }
  }

  const ready = (async () => {
    const connection = await server.connection()
    try {
      return await openThread(connection)
    } finally {
      server.opened(connection.generation)
    }
  })()
  let unopened = false
  ready.catch((err: Error) => {
    opts.log(`${server.company}: the thread did not start: ${modelErrorForLog(server.company, server.forLog(err.message))}`)
    // Each message says it (`send`), as for a chat whose provider does not run (`unavailableProcess`).
    if (err instanceof Refused) {
      unopened = !err.over
      return
    }
    fail(`The Codex agent program did not start: ${err.message}`)
    batches.end()
  })

  return {
    send(turn: UserTurn) {
      void ready
        .then(async ({ rpc, id, bind }) => {
          if (closed) return
          const input: unknown[] = []
          if (turn.text) input.push({ type: 'text', text: turn.text, text_elements: [] })
          if (turn.images.length > 0) mkdirSync(opts.imageDir, { recursive: true, mode: 0o700 })
          for (const img of turn.images) {
            const path = join(opts.imageDir, `${randomBytes(12).toString('hex')}.${EXT[img.mediaType] ?? 'png'}`)
            writeFileSync(path, Buffer.from(img.data, 'base64'), { mode: 0o600 })
            turnImages.push(path)
            input.push({ type: 'localImage', path })
          }
          // Bound again for each turn: Stop unbinds it, so that no call or card of the stopped turn goes on.
          bind()
          starting = true
          stopWhenStarted = false
          let answer: any
          try {
            answer = await rpc.request('turn/start', { threadId: id, input })
          } finally {
            starting = false
          }
          // Stop must name the turn also before turn/started comes.
          const turnId = String(answer?.turn?.id ?? '')
          mapper!.startTurn(turnId)
          if (stopWhenStarted && turnId) {
            stopWhenStarted = false
            await rpc.request('turn/interrupt', { threadId: id, turnId }).catch(() => {})
          }
        })
        .catch((err: Error) => {
          dropImages()
          if (err instanceof Refused) {
            fail(err.message, { ownWords: true, chatOver: err.over })
            // The next message starts a new process, which asks Codex again.
            if (!err.over) batches.end()
          } else fail(`The Codex agent program refused the message: ${err.message}`)
        })
    },
    async interrupt() {
      const { rpc, key, id } = await ready
      const turnId = mapper?.currentTurn
      ask?.abort()
      server.opts.proxy.unbindThread(key, id)
      if (turnId) await rpc.request('turn/interrupt', { threadId: id, turnId })
      else if (starting) stopWhenStarted = true
    },
    // Plan mode is a Claude Code mode: a Codex chat always works in the default mode.
    async setPermissionMode() {},
    unopened: () => unopened,
    async mcpServerStatus() {
      try {
        const { rpc, id } = await ready
        return await mcpStatus(rpc, id)
      } catch (err) {
        if (err instanceof Refused) return []
        throw err
      }
    },
    close() {
      if (closed) return
      closed = true
      ask?.abort()
      if (starting) stopWhenStarted = true
      dropImages()
      batches.end()
      const gone = ready
        .then(async ({ rpc, key, id }) => {
          server.unregister(id)
          server.opts.proxy.unbindThread(key, id)
          // A closed chat's turn ends: the app-server is shared, and the next message resumes the thread.
          const turnId = mapper?.currentTurn
          if (turnId) await rpc.request('turn/interrupt', { threadId: id, turnId }).catch(() => {})
          await rpc.request('thread/unsubscribe', { threadId: id }).catch(() => {})
        })
        .catch(() => {})
      const thread = threadId ?? (opts.resume && threadOf(opts.resume.conversationId))
      if (thread) server.leave(thread, gone)
      if (threadId) server.unregister(threadId)
    },
    [Symbol.asyncIterator]: () => batches[Symbol.asyncIterator](),
  }
}

/** Codex's words for a server that does not work, in the words of Claude Code, which the chat shows as a problem. */
const MCP_STATUS = new Map([
  ['authenticationRequired', 'needs-auth'],
  ['cancelled', 'failed'],
])

async function mcpStatus(rpc: CodexRpc, threadId: string): Promise<{ name: string; status: string }[]> {
  const r = await rpc.request('mcpServerStatus/list', { threadId, detail: 'toolsAndAuthOnly' })
  return (Array.isArray(r?.data) ? r.data : []).map((s: any) => ({
    name: String(s?.name ?? ''),
    status: MCP_STATUS.get(s?.runtimeStatus) ?? String(s?.runtimeStatus ?? 'pending'),
  }))
}

/** A chat that cannot run here (it started on Codex, and the install runs on Claude now): each message fails with `message`. */
export function unavailableProcess(message: string): AgentProcess {
  const batches = new Batches()
  const failed: AgentEvent = {
    type: 'result',
    result: {
      ok: false,
      text: null,
      error: message,
      ownWords: true,
      numTurns: 0,
      durationMs: 0,
      totalCostUsd: 0,
      usage: { inputTokens: 0, outputTokens: 0 },
    },
  }
  return {
    send: () => batches.push([failed]),
    interrupt: async () => {},
    setPermissionMode: async () => {},
    mcpServerStatus: async () => [],
    close: () => batches.end(),
    [Symbol.asyncIterator]: () => batches[Symbol.asyncIterator](),
  }
}

/**
 * One turn on a thread that Codex does not keep (`ephemeral`, checked against Codex 0.179.0: no session file): titles and
 * jobs. Without `scope` the thread is never bound in the MCP proxy, which refuses every call of a thread it does not know,
 * so the turn uses no tool (Codex still lists the tools: its MCP connections are the whole app-server's). With `scope`
 * (a job) it is bound to it while the turn runs, and the proxy's rule for that scope decides each call. Returns
 * the text of the turn's last answer; with `outputSchema`, Codex makes that answer fit the schema. `signal` ends the wait at
 * once, at any step; the thread is closed after it.
 */
export function codexOnce(server: CodexServer, opts: OnceOptions): Promise<string> {
  const work = onceTurn(server, opts).catch(async (err: Error) => {
    // The same error, with what the company says of its key: `isCodexUnauthorized` still knows it.
    if (server.opts.explain) err.message = await server.explained(err.message)
    throw err
  })
  const { signal } = opts
  if (!signal) return work
  work.catch(() => {})
  let onAbort = () => {}
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error('stopped'))
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  return Promise.race([work, stopped]).finally(() => signal.removeEventListener('abort', onAbort))
}

/** What a person reads when a custom endpoint is chosen and Madison has no key for it (runtime/codex-keys.ts). */
export const NO_ENDPOINT_KEY =
  'Madison has no API key for the chosen OpenAI-compatible endpoint. Type its key in Settings, under Model provider, or in the settings file when the endpoint is set there (docs/user/model-providers.md).'

/** Codex's error text, with its missing-key line (our variable's name) said as what to do. */
export function plainCodexError(message: string, noKey: string = NO_ENDPOINT_KEY): string {
  return endpointKeyMissing(message) ? noKey : message
}
const endpointKeyMissing = (message: string): boolean => message.includes(`Missing environment variable: \`${OPENAI_KEY_ENV}\``)

/** A turn of codexOnce that failed, with Codex's reason code (`codexErrorInfo`, such as `unauthorized`) when it gave one. */
class CodexTurnError extends Error {
  readonly info: unknown
  constructor(message: string, info: unknown) {
    super(message)
    this.info = info
  }
}

/** True when Codex refused the turn because its sign-in (ChatGPT or the API key) does not work. */
export const isCodexUnauthorized = (err: unknown): boolean => err instanceof CodexTurnError && err.info === 'unauthorized'

type OnceOptions = {
  cwd: string
  instructions: string
  text: string
  outputSchema?: unknown
  effort?: string
  /** A job's scope: the thread is bound to it in the proxy, whose job gate decides each call. Without it, no call passes. */
  scope?: ProxyScope
  signal?: AbortSignal
  /**
   * The most tool calls of the turn, as Claude's maxTurns for a job (jobs.ts JOB_KINDS): one more interrupts the turn, and it
   * fails. No limit when left out.
   */
  maxToolCalls?: number
  /** Tools (`mcp__server__tool`) whose calls do not count against maxToolCalls: Madison's file tools, which a job's prompt does not count either. */
  freeTools?: readonly string[]
}

/** Items of a Codex turn that are a tool call of the model (each counts against maxToolCalls). */
const TOOL_ITEM = /^(?:mcpToolCall|commandExecution|fileChange|webSearch|[a-zA-Z]*ToolCall)$/

/** How long a stopped turn may take to end before its thread is closed anyway. */
const STOPPED_TURN_GRACE_MS = 10_000

async function onceTurn(server: CodexServer, opts: OnceOptions): Promise<string> {
  const { signal } = opts
  const { rpc, key, generation, noOwn, endpoint } = await server.connection()
  // Read once: the gate of the thread is that of the model that it runs on.
  const { model } = server.opts
  let id = ''
  let turnId = ''
  let bound = false
  let fail: (err: Error) => void = () => {}
  let grace: ReturnType<typeof setTimeout> | undefined
  const interrupt = () => {
    if (id && turnId) void rpc.request('turn/interrupt', { threadId: id, turnId }).catch(() => {})
    // Codex ends an interrupted turn with turn/completed; if it does not, the thread is closed anyway.
    if (id && !grace) grace = setTimeout(() => fail(new Error('stopped')), STOPPED_TURN_GRACE_MS).unref()
  }
  signal?.addEventListener('abort', interrupt, { once: true })
  try {
    if (signal?.aborted) throw new Error('stopped')
    const r = await rpc.request('thread/start', {
      cwd: opts.cwd,
      model,
      baseInstructions: opts.instructions,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      ephemeral: true,
      ...server.configFor(model, noOwn),
    })
    id = String(r?.thread?.id ?? '')
    if (!id) throw new Error('Codex gave no thread id')
    const threadId = id
    const { model: runs, right } = server.runs(r, model)
    if (!right) throw new Error(`Codex runs ${runs}, not ${model}`)
    let answer = ''
    let toolCalls = 0
    // The last error Codex gave up on (`error` with willRetry false), as the chat's mapper keeps it.
    let lastError: { message?: unknown; codexErrorInfo?: unknown } | null = null
    const done = new Promise<string>((resolve, reject) => {
      fail = reject
      server.register(threadId, generation, {
        notify: (n) => {
          const p = n.params ?? {}
          const item = p.item ?? {}
          const free = item.type === 'mcpToolCall' && opts.freeTools?.includes(`mcp__${item.server}__${item.tool}`)
          if (n.method === 'item/started' && TOOL_ITEM.test(String(item.type ?? '')) && !free && opts.maxToolCalls !== undefined) {
            // The first call past the limit ends the turn; the ones Codex started with it change nothing.
            if (++toolCalls === opts.maxToolCalls + 1) {
              if (turnId) void rpc.request('turn/interrupt', { threadId, turnId }).catch(() => {})
              return reject(new Error(`error_max_turns: the run made more than ${opts.maxToolCalls} tool calls`))
            }
          }
          if (n.method === 'item/completed' && p.item?.type === 'agentMessage') answer = String(p.item.text ?? '')
          if (n.method === 'error' && p.willRetry !== true && p.error) lastError = p.error
          if (n.method === 'turn/completed') {
            const turn = p.turn ?? {}
            if (turn.status === 'completed') return resolve(answer)
            const error = turn.error ?? lastError
            reject(
              new CodexTurnError(
                plainCodexError(String(error?.message ?? `the turn ended ${turn.status ?? 'without an answer'}`), server.opts.noKey),
                error?.codexErrorInfo,
              ),
            )
          }
        },
        // Nobody to ask: the question is refused, as an empty answer.
        ask: async () => null,
        lost: (reason) => reject(new Error(reason)),
      })
    })
    done.catch(() => {})
    if (opts.scope) {
      server.bind(key, threadId, opts.scope, runs, endpoint)
      bound = true
    }
    if (signal?.aborted) throw new Error('stopped')
    const started = await rpc.request('turn/start', {
      threadId,
      input: [{ type: 'text', text: opts.text, text_elements: [] }],
      ...(opts.effort ? { effort: opts.effort } : {}),
      ...(opts.outputSchema === undefined ? {} : { outputSchema: opts.outputSchema }),
    })
    turnId = String(started?.turn?.id ?? '')
    // Stopped while turn/start was on its way: the turn is interrupted now, and ends with turn/completed.
    if (signal?.aborted) interrupt()
    return await done
  } finally {
    signal?.removeEventListener('abort', interrupt)
    clearTimeout(grace)
    if (bound) server.opts.proxy.unbindThread(key, id)
    if (id) {
      server.unregister(id)
      void rpc.request('thread/unsubscribe', { threadId: id }).catch(() => {})
    }
    server.opened(generation)
  }
}

/**
 * The startup check of a Codex install, in place of Claude Code's: starts the app-server with the configured MCP servers and
 * reads their status on a thread that Codex does not keep. A server that is not configured is a blocker (ConnectorError in
 * agent.ts); one that failed to connect is not.
 */
export async function checkCodexServers(server: CodexServer, cwd: string): Promise<{ name: string; status: string }[]> {
  const { rpc, generation } = await server.connection()
  let id = ''
  try {
    const r = await rpc.request('thread/start', {
      cwd,
      model: server.opts.model,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      ephemeral: true,
      ...server.configFor(server.opts.model),
    })
    id = String(r?.thread?.id ?? '')
    if (!id) throw new Error('Codex gave no thread id')
    return await mcpStatus(rpc, id)
  } finally {
    if (id) void rpc.request('thread/unsubscribe', { threadId: id }).catch(() => {})
    server.opened(generation)
  }
}
