// The MCP auth proxy (AGENT_MCP_PROXY=on, with AGENT_USER: docs/user/agent-user.md). It keeps the real tokens of
// the MCP servers in the service, so that every call passes the rules the service applies to tool calls. Each CLI
// process gets the HTTP servers as `http://127.0.0.1:<port>/mcp-proxy/<server>` with a random key of its own. The
// service adds the real token on the way out and checks every JSON-RPC message on the way in: only the methods the
// CLI uses for that kind of process pass, and each `tools/call` gets the same rule as the CLI's own tool call (the
// Zernio rule in chats, the read-only job gate in jobs, no tool calls for the startup
// probe). A Zernio write that staff must approve passes only after their Allow on that exact call, and once
// (`approve`). So a call from the shell with a key can do no more than a tool call of that kind of process. A body the
// proxy cannot read as plain UTF-8 JSON is refused, and what goes on is the proxy's own serialization of what it
// checked, so the server cannot read a body differently from the check.
// A stdio server would still get its token in its env: the proxy covers HTTP servers only.
//
// Agent programs other than Claude Code have no hooks and no Allow card of their own, so for them the
// proxy is the whole guard, and they run only with it (`proxyForRuntime`). One such program serves many chats and jobs
// over one MCP connection, so its key (`processServers`) has no scope of its own: each call takes the scope of the
// thread it names in `params._meta.threadId` (Codex), or in the request header THREAD_HEADER for a key that reads only
// that (Gemini: one key and thread per session), which Madison bound to a chat or a job (`bindThread`); a call that names
// no bound thread is refused. Madison's own tools are one more server under that key (madison-mcp.ts). A call that
// needs staff's Allow waits in the proxy while the host shows the card (`setHost`); Deny, no answer in time, a closed
// connection or a scheduled run refuse it. Such an agent has no file tools of its own: the madison server gives it
// load_skill, read_file and write_knowledge_file, on the brain paths of its scope's folder only (harness-tools.ts); a job
// only reads.

import { randomBytes } from 'node:crypto'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { isCustomServerName, isCustomTool } from '@madison/chat-tools'
import { AGENT_WRITE_TOOLS, isUnattendedTurn, siteRefusalOf, writeHookDecision } from './agent-actions.ts'
import { isAppChat } from './app-chats.ts'
import type { CustomMcp } from './custom-mcp.ts'
import {
  jobToolDecision,
  ZERNIO_GATEWAY,
  ZERNIO_TOOL_PREFIX,
  ZERNIO_V2_GATEWAY,
  type ZernioDecision,
  zernioDecision,
  zernioCallHosts,
  zernioNotRun,
  zernioSiteRefusal,
} from './guard.ts'
import { type BrainFolder, HARNESS_READ_TOOLS, HARNESS_WRITE_TOOL, harnessTools } from './harness-tools.ts'
import { listedTools, serveTools, type ToolDefinition } from './madison-mcp.ts'
import { readOnlyRefusal } from './read-only-gate.ts'
import {
  callKey,
  CHAT_METHODS,
  CONNECT_METHODS,
  error,
  isMessage,
  json,
  MAX_BODY,
  methodRule,
  parseMessages,
  readCapped,
  refusal,
  TASK_METHODS,
  toolNameProblem,
} from './mcp-message.ts'

export { MAX_BODY } from './mcp-message.ts'
import { CARD_MS } from './requests.ts'
import { type ChatToolContext, MADISON_SERVER, madisonTools } from './tools.ts'

type Decision = ZernioDecision

/** Whose process a key belongs to, and so which rules its messages get. */
export type ProxyScope = { kind: 'chat'; sessionId: string } | { kind: 'job'; jobId: string } | { kind: 'probe' }

/**
 * A key of one CLI process has its scope. A key of another agent's process (`processServers`) has none: its calls take
 * the scope of the thread they name, from `threads`: in `params._meta.threadId`, or, for a key made with `threadHeader`,
 * in the request header `x-madison-thread` (THREAD_HEADER) only.
 */
type Entry =
  | { scope: ProxyScope; lastUsed: number; threads?: undefined }
  | { scope: null; lastUsed: number; threads: Map<string, Bound>; threadHeader: boolean; gated: boolean }
/**
 * The request header that names the thread of a call, for an agent whose MCP client cannot put it in each call (the Gemini
 * CLI): Madison sets it in the client's config of one session, where the model cannot change it. Never sent upstream.
 */
export const THREAD_HEADER = 'x-madison-thread'

/** One thread of an agent process: its scope, and the calls of it that wait for a card (aborted when the thread ends). */
type Bound = { scope: ProxyScope & { kind: 'chat' | 'job' }; holds: Set<AbortController>; gate: ReadOnlyGate | null }

/**
 * Read at each call of a thread: why its model can only read now (read-only-gate.ts), or null when it passed the tool test. The one who
 * binds the thread knows its model.
 */
export type ReadOnlyGate = () => string | null
/** A thread that came with no gate, on a key whose threads all need one. */
const NO_GATE = 'Madison does not know what this model may do.'

/** One call that waits in the proxy for staff's Allow. `toolUseId` names the call on its card. */
export type HeldCall = { sessionId: string; toolName: string; input: Record<string, unknown>; toolUseId: string; signal: AbortSignal }

/** What the proxy needs from the chats for the processes of other agents. */
export type ProxyHost = {
  /** A chat's context for Madison's own tools (its store, its app); null when there is no such chat. */
  chat(sessionId: string): ChatToolContext | null
  /**
   * Where the scope's file tools (harness-tools.ts) read and write: a chat's own workspace (writable), a job's folder
   * (read only); null for none. With an agent user, its `files` are `scriptBrainFiles` (the agent's scripts), and `dir`
   * is a folder only the agent user writes (see BrainFolder).
   */
  folder(scope: ProxyScope & { kind: 'chat' | 'job' }): BrainFolder | null
  /**
   * Shows staff the Allow / Deny card of a call and resolves with their answer. When `signal` aborts (no answer in
   * time, the connection or the thread ended), the card closes and the call is refused, whatever this resolves with.
   * Like Claude's canUseTool, it refuses at once when the chat has no live turn (or it was interrupted). Call
   * `unbindThread` when a turn is interrupted and `release` when the process ends (also when it crashes), so that no
   * card outlives them: a process key does not expire by itself.
   */
  ask(call: HeldCall): Promise<{ allow: true } | { allow: false; message?: string }>
}

/** A key unused this long is dropped, in case a process ended without releasing it. A process makes no call while its card waits. */
export const IDLE_MS = 2 * CARD_MS
/** An approval not used within this time no longer counts: the CLI makes the call right after the Allow. */
export const APPROVAL_MS = 15 * 60 * 1000
/** How long a call waits for staff's answer on its card before it is refused. */
export const HOLD_MS = 10 * 60 * 1000
/**
 * The tool timeout an agent's MCP client must have, in seconds: a held call, then the call itself (fetch cuts an answer
 * after 300 s). Madison's Codex config sets it as `tool_timeout_sec`.
 */
export const CLIENT_TOOL_TIMEOUT_SEC = 900
/** At most this many calls of one thread wait for a card at once: a model cannot flood staff with cards. */
export const MAX_HOLDS = 2
/** A thread id as Madison binds it: printable ASCII, no spaces. */
const THREAD_ID = /^[\x21-\x7e]{1,200}$/
/** Request headers passed on to the server; the client's Authorization (the proxy key) is not one of them. */
const FORWARD_REQUEST = ['accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id']
/** Response headers passed back. */
const FORWARD_RESPONSE = ['content-type', 'mcp-session-id', 'mcp-protocol-version', 'cache-control']

export const PROXY_PATH = '/mcp-proxy'

/** The tools a rule names exactly. A name that a loose lookup could take for one of them, but is not it, is refused (`toolNameProblem`). */
const RULED_TOOLS = [ZERNIO_GATEWAY, ZERNIO_V2_GATEWAY]

/** The rule for one tool call of a process in `scope`; `toolName` is the CLI's name, `mcp__<server>__<tool>`. */
export function proxyDecision(scope: ProxyScope, toolName: string, args: Record<string, unknown>): Decision {
  if (scope.kind === 'probe') return { behavior: 'deny', message: 'The startup probe calls no tools.' }
  const problem = toolNameProblem(toolName, RULED_TOOLS)
  if (problem) return { behavior: 'deny', message: problem }
  if (scope.kind === 'job') return jobToolDecision(toolName, args)
  // Gateways and direct tools alike: the CLI only calls the tools the server lists, but a key holder can name any other.
  if (toolName.startsWith(ZERNIO_TOOL_PREFIX)) return zernioDecision(toolName, args)
  return { behavior: 'allow' }
}

/** The thread a message names in `params._meta.threadId`, as the agent sent it; null when there is none. */
function threadOf(m: Record<string, unknown>): string | null {
  const meta = isMessage(m.params) ? m.params._meta : undefined
  const id = isMessage(meta) ? meta.threadId : undefined
  return typeof id === 'string' && THREAD_ID.test(id) ? id : null
}

export class McpProxy {
  /** Calls that staff allowed and that have not run yet, by chat. */
  private approvals = new Map<string, { call: string; at: number; server: string | null }[]>()
  private upstreams = new Map<string, { url: string; headers: Record<string, string> }>()
  private keys = new Map<string, Entry>()
  private baseUrl: string
  private log: (msg: string) => void
  private fetchFn: typeof fetch
  private now: () => number
  private host: ProxyHost | null = null
  /** The person's own MCP servers (custom-mcp.ts); null when the feature is off. */
  private custom: CustomMcp | null = null
  private holdMs: number
  /** askBeforeCalls(): the tools a chat calls without a card, as Claude Code's allowedTools; null when nothing asks. */
  private askExempt: (() => readonly string[]) | null = null
  /** The servers processServers() last said it leaves out. */
  private saidLeft = ''

  /** `servers`: the expanded definitions (real tokens); `baseUrl`: where the service listens, e.g. http://127.0.0.1:8787. */
  constructor(
    servers: Record<string, McpServerConfig>,
    baseUrl: string,
    opts: {
      log?: (msg: string) => void
      fetch?: typeof fetch
      now?: () => number
      holdMs?: number
    } = {},
  ) {
    this.setServers(servers)
    this.baseUrl = baseUrl.replace(/\/+$/, '')
    this.log = opts.log ?? (() => {})
    this.fetchFn = opts.fetch ?? fetch
    this.now = opts.now ?? Date.now
    this.holdMs = opts.holdMs ?? HOLD_MS
  }

  /**
   * BYPASS_PERMISSIONS=false (workMode 'default'): a chat of another agent program asks staff on a card before each call, as
   * Claude Code does in its default mode, but for the tools `exempt` names (Claude Code's allowedTools: `mcp__server__tool`,
   * `mcp__server` or `mcp__server__*`) and Madison's read tools. Claude's own calls are unchanged: Claude Code asks for them.
   */
  askBeforeCalls(exempt: () => readonly string[]): void {
    this.askExempt = exempt
  }

  /** A chat call of another agent program that needs no card in workMode 'default'. */
  private exempt(server: string, tool: string): boolean {
    if (server === MADISON_SERVER && HARNESS_READ_TOOLS.includes(tool)) return true
    const name = `mcp__${server}__${tool}`
    // Read at each call, as Claude Code reads its allow list at each start: a rule taken out asks from then on.
    return (this.askExempt?.() ?? []).some((rule) => rule === name || rule === `mcp__${server}` || rule === `mcp__${server}__*`)
  }

  /** Other servers or tokens from now on, also for the processes that run: they hold a key of this proxy, not a token. */
  setServers(servers: Record<string, McpServerConfig>): void {
    this.upstreams.clear()
    for (const [name, def] of Object.entries(servers)) {
      if (def.type === 'http' && typeof def.url === 'string')
        this.upstreams.set(name, { url: def.url, headers: { ...(def.headers ?? {}) } })
    }
  }

  setCustom(custom: CustomMcp | null): void {
    this.custom = custom
  }

  private isProxied(name: string): boolean {
    return this.upstreams.has(name) || (isCustomServerName(name) && this.custom?.has(name) === true)
  }

  /** The rule for one tool call: `proxyDecision`, and for a person's own server the rule of custom-mcp.ts. */
  decide(scope: ProxyScope, toolName: string, args: Record<string, unknown>): Decision {
    if (scope.kind !== 'chat' || !isCustomTool(toolName) || !this.custom || toolNameProblem(toolName, RULED_TOOLS))
      return proxyDecision(scope, toolName, args)
    return this.custom.decide(scope.sessionId, toolName)
  }

  /** The rule for one JSON-RPC message, as `canonical()` rebuilt it. */
  private messageDecision(scope: ProxyScope, server: string, m: Record<string, unknown>): Decision {
    const rule = methodRule(scope.kind, server, m)
    return rule.behavior === 'tool' ? this.decide(scope, rule.toolName, rule.args) : rule
  }

  setLog(log: (msg: string) => void): void {
    this.log = log
  }

  /** The chats' side for the processes of other agents: Madison's tools of a chat, and the Allow card of a held call. */
  setHost(host: ProxyHost): void {
    this.host = host
  }

  /**
   * The servers for one CLI process: each HTTP server through the proxy with a new key, the rest as they are. The key
   * stays valid until `release()` (call it when the process ends) or two days without use.
   */
  servers(all: Record<string, McpServerConfig>, scope: ProxyScope): { servers: Record<string, McpServerConfig>; release: () => void } {
    const key = randomBytes(32).toString('hex')
    this.keys.set(key, { scope, lastUsed: this.now() })
    const servers: Record<string, McpServerConfig> = {}
    for (const [name, def] of Object.entries(all)) {
      servers[name] = this.isProxied(name)
        ? { type: 'http', url: `${this.baseUrl}${PROXY_PATH}/${encodeURIComponent(name)}`, headers: { Authorization: `Bearer ${key}` } }
        : def
    }
    const release = () => {
      this.keys.delete(key)
      if (scope.kind === 'chat') {
        this.approvals.delete(scope.sessionId)
        this.custom?.processEnded(scope.sessionId)
      }
    }
    return { servers, release }
  }

  /**
   * The servers for one process of another agent (Codex), which runs many chats and jobs: each HTTP server through the
   * proxy and Madison's own tools (`madison`), all with one new key. stdio servers are left out: their token would be
   * in the agent's config. The key has no scope: bind each thread (`bindThread`) before it calls a tool. It stays valid
   * until `release()`, which also refuses the calls that wait for a card.
   */
  processServers(
    all: Record<string, McpServerConfig>,
    /** `gated`: a thread of this key that comes with no gate can only read (`bindThread`). */
    opts: { threadHeader?: boolean; gated?: boolean } = {},
  ): { servers: Record<string, McpServerConfig>; key: string; release: () => void } {
    if (!this.host) throw new Error('the MCP proxy has no host: an agent process needs it for the chats’ tools and cards')
    const key = randomBytes(32).toString('hex')
    const threads = new Map<string, Bound>()
    this.keys.set(key, {
      scope: null,
      lastUsed: this.now(),
      threads,
      threadHeader: opts.threadHeader === true,
      gated: opts.gated === true,
    })
    const through = (name: string): McpServerConfig => ({
      type: 'http',
      url: `${this.baseUrl}${PROXY_PATH}/${encodeURIComponent(name)}`,
      headers: { Authorization: `Bearer ${key}` },
    })
    const servers: Record<string, McpServerConfig> = {}
    for (const name of Object.keys(all)) if (this.isProxied(name) && name !== MADISON_SERVER) servers[name] = through(name)
    servers[MADISON_SERVER] = through(MADISON_SERVER)
    // Only HTTP servers go through the proxy: another kind (a command) runs only with Claude Code. Said once
    // for each set: Gemini starts a process for each chat and job.
    const left = Object.keys(all).filter((name) => name !== MADISON_SERVER && !this.isProxied(name))
    const said = left.join(', ')
    if (left.length > 0 && said !== this.saidLeft)
      this.log(
        `mcp-proxy: ${said} ${left.length === 1 ? 'is' : 'are'} not available to Codex and Gemini: only HTTP MCP servers go through the proxy, and another kind runs only with Claude Code`,
      )
    this.saidLeft = said
    const release = () => {
      if (this.keys.get(key)?.threads !== threads) return
      this.keys.delete(key)
      for (const bound of threads.values()) for (const hold of bound.holds) hold.abort()
      threads.clear()
    }
    return { servers, key, release }
  }

  /** From now on, a call of the process with `key` that names `threadId` gets the rules of `scope`, and `gate` on top. */
  bindThread(key: string, threadId: string, scope: ProxyScope, gate: ReadOnlyGate | null = null): void {
    const entry = this.keys.get(key)
    if (!entry?.threads) throw new Error('bindThread: not a key of an agent process')
    const { threads } = entry
    if (!THREAD_ID.test(threadId)) throw new Error('bindThread: a thread id is printable ASCII without spaces, at most 200 characters')
    if (scope.kind !== 'chat' && scope.kind !== 'job') throw new Error('bindThread: a thread belongs to a chat or a job')
    const bound = threads.get(threadId)
    const gateOf = gate ?? (entry.gated ? () => NO_GATE : null)
    if (bound) {
      if (sameScope(bound.scope, scope)) return void (bound.gate = gateOf)
      throw new Error(`bindThread: thread ${threadId} is bound to another ${bound.scope.kind}`)
    }
    threads.set(threadId, { scope: { ...scope }, holds: new Set(), gate: gateOf })
  }

  /** The thread ended: its calls are refused from now on, the ones that wait for a card too. */
  unbindThread(key: string, threadId: string): void {
    const threads = this.keys.get(key)?.threads
    const bound = threads?.get(threadId)
    if (!threads || !bound) return
    threads.delete(threadId)
    if (bound.scope.kind === 'chat') this.custom?.processEnded(bound.scope.sessionId)
    for (const hold of bound.holds) hold.abort()
  }

  /** A staff member allowed this tool call on the chat's card: it may run once. Calls that need no approval are not kept. `server`: `serverOf` when the card opened. */
  approve(sessionId: string, toolName: string, input: Record<string, unknown>, server: string | null = this.serverOf(toolName)): void {
    // One for a person's own server is kept also when its rule is Allow by now: the rule can be of another server (useApproval).
    const { behavior } = this.decide({ kind: 'chat', sessionId }, toolName, input)
    if (behavior === 'deny' || (behavior === 'allow' && server === null)) return
    const approval = { call: callKey(toolName, input), at: this.now(), server }
    this.approvals.set(sessionId, [...(this.approvals.get(sessionId) ?? []), approval])
  }

  /** Which of the person's own servers a tool is of now (`CustomMcp.serverOf`); null for every other tool. */
  private serverOf(toolName: string): string | null {
    return this.custom?.serverOf(toolName) ?? null
  }

  /** The turn was stopped: a call that staff allowed and that did not run yet needs a new card. */
  dropApprovals(sessionId: string): void {
    this.approvals.delete(sessionId)
  }

  /** Uses up the approval of this call: `other` when its card was for another own server of the same name. */
  private useApproval(scope: ProxyScope, server: string, params: unknown): 'yes' | 'none' | 'other' {
    if (scope.kind !== 'chat' || !isMessage(params)) return 'none'
    const fresh = (this.approvals.get(scope.sessionId) ?? []).filter(({ at }) => this.now() - at <= APPROVAL_MS)
    const toolName = `mcp__${server}__${String(params.name)}`
    const call = callKey(toolName, params.arguments)
    const now = this.serverOf(toolName)
    const right = fresh.findIndex((approval) => approval.call === call && approval.server === now)
    const index = right >= 0 ? right : fresh.findIndex((approval) => approval.call === call)
    if (index >= 0) fresh.splice(index, 1)
    this.approvals.set(scope.sessionId, fresh)
    return right >= 0 ? 'yes' : index >= 0 ? 'other' : 'none'
  }

  get liveKeys(): number {
    return this.keys.size
  }

  private entry(req: Request): Entry | null {
    const now = this.now()
    // An agent process's key is released with the process: it may be quiet for days.
    for (const [k, e] of this.keys) if (!e.threads && now - e.lastUsed > IDLE_MS) this.keys.delete(k)
    const m = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get('authorization') ?? '')
    const entry = m ? this.keys.get(m[1]!) : undefined
    if (!entry) return null
    entry.lastUsed = now
    return entry
  }

  /** One request to `/mcp-proxy/<server>`. */
  async handle(req: Request, server: string): Promise<Response> {
    // Only the CLI on this host. One tunnel that can serve this port too adds these headers. No other proxy or tunnel is
    // recognised: it must block /mcp-proxy itself, or only the key protects this route.
    if (req.headers.has('cf-connecting-ip') || req.headers.has('cf-ray')) return error(404, 'not_found', 'no such route')
    const entry = this.entry(req)
    if (!entry) return error(401, 'unauthorized', 'missing or invalid proxy key')
    // Madison's own tools, served here, for an agent process only (Claude Code has them in-process).
    const own = entry.threads !== undefined && server === MADISON_SERVER
    // A person's own server: this service answers for it, and makes the calls (custom-mcp.ts).
    const custom = isCustomServerName(server) && this.custom?.has(server) ? this.custom : null
    const here = own || custom !== null
    const upstream = here ? undefined : this.upstreams.get(server)
    if (!here && !upstream) return error(404, 'not_found', `no MCP server ${server}`)
    // Streamable HTTP: POST sends messages, GET opens the server's event stream, DELETE ends the session.
    if (req.method !== 'POST' && req.method !== 'GET' && req.method !== 'DELETE')
      return error(405, 'method_not_allowed', `${req.method} is not used by MCP`)
    // Madison's server keeps no session and sends nothing unasked.
    if (here && req.method !== 'POST') return error(405, 'method_not_allowed', `${server} answers POST only`)

    const headers: Record<string, string> = {}
    for (const name of FORWARD_REQUEST) {
      const v = req.headers.get(name)
      if (v !== null) headers[name] = v
    }
    let body: string | undefined
    if (req.method === 'POST') {
      const bytes = await readCapped(req, MAX_BODY)
      if (!bytes) return error(413, 'too_large', 'request too large')
      const named = req.headers.get(THREAD_HEADER)
      const checked = await this.check(entry, server, bytes, req.signal, named !== null && THREAD_ID.test(named) ? named : null)
      if (checked instanceof Response) return checked
      if (own) return this.serveOwn(checked)
      if (custom && checked.batch) return error(400, 'invalid_request', 'send one JSON-RPC message per request')
      const chat = checked.scope?.kind === 'chat' ? { sessionId: checked.scope.sessionId, checked: checked.customServer ?? null } : null
      if (custom) return custom.serve(server, checked.message, chat, req.signal)
      body = checked.body
      headers['content-type'] = 'application/json'
    }
    Object.assign(headers, upstream!.headers)

    let res: Response
    try {
      // Note: fetch cuts a call whose answer takes over 300 s, and an event stream quiet that long (undici's default).
      res = await this.fetchFn(upstream!.url, { method: req.method, headers, body, signal: req.signal, redirect: 'manual' })
    } catch (err) {
      this.log(`mcp-proxy ${server}: upstream failed: ${(err as Error).message}`)
      return error(502, 'upstream', `${server} could not be reached`)
    }
    const out = new Headers()
    for (const name of FORWARD_RESPONSE) {
      const v = res.headers.get(name)
      if (v !== null) out.set(name, v)
    }
    // A Response cannot carry a 1xx status, and the CLI expects none: treat it as a bad upstream.
    if (res.status < 200 || res.status > 599) {
      await res.body?.cancel().catch(() => {})
      this.log(`mcp-proxy ${server}: upstream answered ${res.status}`)
      return error(502, 'upstream', `${server} gave an invalid answer`)
    }
    return new Response(res.body, { status: res.status, headers: out })
  }

  /** A checked message to Madison's own tools: the tools of its scope, or the listed ones before any call names one. */
  private async serveOwn(checked: Checked): Promise<Response> {
    const { message, scope } = checked
    let tools: ToolDefinition[]
    if (scope?.kind === 'chat') {
      const ctx = this.host?.chat(scope.sessionId)
      if (!ctx) return json(200, refusal(message, 'This chat is not open on the agent service.'))
      tools = [...madisonTools(ctx), ...harnessTools(this.host?.folder(scope) ?? null)]
    } else if (scope?.kind === 'job') tools = [...madisonTools(), ...harnessTools(this.host?.folder(scope) ?? null)]
    else tools = listedTools(harnessTools(null))
    try {
      return await serveTools(tools, message)
    } catch (err) {
      this.log(`mcp-proxy ${MADISON_SERVER}: ${(err as Error).message}`)
      return error(500, 'internal', 'the tool call failed')
    }
  }

  /**
   * The body to send on (the proxy's own serialization of what it checked), or the answer when a message is refused.
   * Fails closed: a body that is not strict UTF-8 JSON, of one message or a flat batch of messages, gets a 400. A
   * refused message makes the whole body refused, with a tool error (as the CLI shows a hook's deny) for a refused
   * `tools/call` and a JSON-RPC error for another method.
   */
  private async check(
    entry: Entry,
    server: string,
    bytes: Uint8Array,
    signal: AbortSignal,
    headerThread: string | null = null,
  ): Promise<Checked | Response> {
    const parsed = parseMessages(bytes)
    if (typeof parsed === 'string') return error(400, 'invalid_request', parsed)
    const { batch, items } = parsed
    // An agent process: one message per request, so each answer belongs to one thread (MCP has no batches since 2025-06-18).
    if (entry.threads && batch) return error(400, 'invalid_request', 'send one JSON-RPC message per request')
    const messages: Record<string, unknown>[] = []
    const threadIds = new Map<Record<string, unknown>, string | null>()
    // Keys a server could read as one in a tool's arguments: a tool error the model can act on.
    const clashes = new Map<Record<string, unknown>, string>()
    for (const { original, message: c, clash } of items) {
      messages.push(c)
      // A key with threadHeader: the header only, never what the message says.
      threadIds.set(c, entry.threads && entry.threadHeader ? headerThread : threadOf(original))
      if (clash) clashes.set(c, clash)
    }

    if (entry.scope === null)
      return this.checkThreaded(entry.threads, server, messages[0]!, threadIds.get(messages[0]!) ?? null, clashes, signal)

    const scope = entry.scope
    const denied = new Map<Record<string, unknown>, string>()
    for (const m of messages) {
      const clash = clashes.get(m)
      if (clash) {
        denied.set(m, clash)
        continue
      }
      const d = this.messageDecision(scope, server, m)
      if (d.behavior === 'deny') denied.set(m, d.message)
      if (d.behavior === 'deny' || (d.behavior === 'allow' && !(this.custom && isCustomServerName(server)))) continue
      const approval = this.useApproval(scope, server, m.params)
      if (approval === 'other' || (d.behavior === 'ask' && approval === 'none'))
        denied.set(m, 'A staff member must allow this call on its card in the chat first. An Allow counts for one call.')
    }
    if (denied.size === 0) {
      const customServer = this.serverOf(`mcp__${server}__${String(isMessage(messages[0]!.params) ? messages[0]!.params.name : '')}`)
      return { body: JSON.stringify(batch ? messages : messages[0]), message: messages[0]!, scope, batch, customServer }
    }
    return this.refuse(scope, server, messages, denied, batch)
  }

  /**
   * The check of one message of an agent process: the scope of the thread it names (none for setup, lists and
   * notifications), then the rules of that scope. A call that needs staff's Allow waits here for the card.
   */
  private async checkThreaded(
    threads: Map<string, Bound>,
    server: string,
    m: Record<string, unknown>,
    threadId: string | null,
    clashes: Map<Record<string, unknown>, string>,
    signal: AbortSignal,
  ): Promise<Checked | Response> {
    const method = m.method
    const setup =
      method === undefined || (typeof method === 'string' && (method.startsWith('notifications/') || CONNECT_METHODS.has(method)))
    if (setup) return { body: JSON.stringify(m), message: m, scope: null }
    const bound = threadId === null ? undefined : threads.get(threadId)
    const deny = (message: string, scope: ProxyScope | null = bound?.scope ?? null) =>
      this.refuse(scope ?? { kind: 'probe' }, server, [m], new Map([[m, message]]), false, threadId)
    if (!bound)
      return deny(
        threadId === null
          ? 'This call names no thread (params._meta.threadId, or the x-madison-thread header for Gemini): the agent service refuses it.'
          : 'This call names a thread that no chat or job of the agent service runs.',
      )
    const scope = bound.scope
    const clash = clashes.get(m)
    if (clash) return deny(clash)
    const params = isMessage(m.params) ? m.params : {}
    if (method === 'tools/call' && params.task !== undefined) return deny('Tool calls as tasks are not used by this agent.')
    if (method !== 'tools/call' && TASK_METHODS.has(String(method))) return deny(`${String(method)} is not used by this agent.`)
    // A model that did not pass the tool test only reads: before any card is shown.
    const readOnly = bound.gate?.() ?? null
    if (readOnly !== null) {
      const refused = readOnlyRefusal(
        readOnly,
        method,
        `mcp__${server}__${String(params.name)}`,
        isMessage(params.arguments) ? params.arguments : {},
      )
      if (refused !== null) return deny(refused)
    }
    let d = this.messageDecision(scope, server, m)
    // A job reads the brain with Madison's file tools, as Claude's job does with Read (JOB_CLI_TOOLS).
    if (method === 'tools/call' && scope.kind === 'job' && server === MADISON_SERVER && HARNESS_READ_TOOLS.includes(String(params.name)))
      d = { behavior: 'allow' }
    // A job writes nothing, as the job gate refuses Claude's Edit and Write.
    if (method === 'tools/call' && scope.kind === 'job' && server === MADISON_SERVER && String(params.name) === HARNESS_WRITE_TOOL)
      d = { behavior: 'deny', message: `Jobs are read-only: ${HARNESS_WRITE_TOOL} is not allowed in a job.` }
    // BYPASS_PERMISSIONS=false: each call waits for its card, as in Claude Code's default mode (askBeforeCalls).
    const asksAll = this.askExempt !== null && scope.kind === 'chat'
    if (asksAll && method !== 'tools/call' && CHAT_METHODS.has(String(method)))
      return deny(`${String(method)} is not available here: this install asks staff before each call, and it has no card.`)
    const askedForAll = asksAll && method === 'tools/call' && d.behavior === 'allow' && !this.exempt(server, String(params.name))
    if (askedForAll) d = { behavior: 'ask', message: 'Madison asks staff before each tool call in this install.' }
    const toolName = `mcp__${server}__${String(params.name)}`
    const input = isMessage(params.arguments) ? params.arguments : {}
    // Before the card: what the card shows is what runs, also when the owner changes the servers while it waits.
    const customServer = this.serverOf(toolName)
    if (method === 'tools/call' && scope.kind === 'chat' && d.behavior !== 'deny') {
      const ctx = this.host?.chat(scope.sessionId)
      if (!ctx) return deny('This chat is not open on the agent service.')
      if (server === MADISON_SERVER && AGENT_WRITE_TOOLS.includes(toolName)) {
        const w = writeHookDecision(ctx.store, scope.sessionId, toolName, { hasTarget: ctx.actions?.target != null, input })
        d = w.decision === 'deny' ? { behavior: 'deny', message: w.reason } : { behavior: 'ask', message: w.reason }
      } else if (d.behavior === 'ask' && isUnattendedTurn(ctx.store, scope.sessionId))
        d = {
          behavior: 'deny',
          message: askedForAll
            ? 'This install asks staff before each tool call, and nobody watches a scheduled routine run, so this call did not run. Say in the summary what you would look up, and staff can ask for it in a chat.'
            : 'This write is not available in a scheduled routine run: nobody is watching to approve it. Say in the summary what you would change, and staff can ask for it in a chat.',
        }
      // A Zernio read or a staged ad change whose address Zernio opens: the same sites as web_fetch, in a scheduled run and in a chat that
      // an app wrote in, which opens none.
      const fromApp = isAppChat(ctx.store, scope.sessionId)
      if (d.behavior === 'allow' && toolName.startsWith(ZERNIO_TOOL_PREFIX) && (fromApp || isUnattendedTurn(ctx.store, scope.sessionId)))
        for (const host of zernioCallHosts(toolName, input)) {
          const refused = siteRefusalOf(ctx.store, scope.sessionId, host)
          if (refused === null) continue
          d = { behavior: 'deny', message: fromApp ? zernioNotRun(refused) : zernioSiteRefusal(refused) }
          break
        }
      // A scheduled run changes no file, as on Claude Code (guard.ts WRITE_TOOLS).
      if (server === MADISON_SERVER && String(params.name) === HARNESS_WRITE_TOOL && isUnattendedTurn(ctx.store, scope.sessionId))
        d = {
          behavior: 'deny',
          message:
            'A scheduled routine changes no file: nobody is watching. Say in your answer what you learned, and staff can ask for the edit in a chat.',
        }
      // A chat that an app wrote in changes no file either (app-chats.ts).
      if (server === MADISON_SERVER && String(params.name) === HARNESS_WRITE_TOOL && fromApp)
        d = {
          behavior: 'deny',
          message:
            'An app wrote in this chat, so it changes no file. Say in your answer what you learned, and staff can ask for the edit in another chat.',
        }
      // Plan mode reads and plans: no learning is written, no card is opened (Claude Code's plan mode blocks them too).
      const writes = d.behavior === 'ask' || (server === MADISON_SERVER && String(params.name) === HARNESS_WRITE_TOOL)
      if (writes && d.behavior !== 'deny' && ctx.store.getSession(scope.sessionId)?.permissionMode === 'plan')
        d = {
          behavior: 'deny',
          message: 'This chat is in plan mode: Madison reads and plans, and makes changes only after staff approve the plan.',
        }
    }
    if (d.behavior === 'deny') return deny(d.message)
    if (d.behavior === 'ask') {
      if (scope.kind !== 'chat') return deny('Nobody can allow this call here.')
      const toolUseId = `madison_${randomBytes(12).toString('hex')}`
      const refused = await this.hold(bound, { sessionId: scope.sessionId, toolName, input, toolUseId }, signal)
      if (refused !== null) return deny(refused)
      // The tool of Madison's own runs the write against the Allow of this card (agent-actions.ts, toolUseIdOf).
      if (server === MADISON_SERVER)
        m = { ...m, params: { ...params, _meta: { ...(isMessage(params._meta) ? params._meta : {}), 'claudecode/toolUseId': toolUseId } } }
    }
    return { body: JSON.stringify(m), message: m, scope, customServer }
  }

  /** Waits for staff's answer on the call's card; null when they allowed it, else why it is refused. */
  private async hold(bound: Bound, call: Omit<HeldCall, 'signal'>, signal: AbortSignal): Promise<string | null> {
    const host = this.host
    if (!host) return 'A staff member must allow this call, and the agent service cannot show its card.'
    const ended = 'The call ended before staff answered its card.'
    if (signal.aborted) return ended
    if (bound.holds.size >= MAX_HOLDS)
      return 'Other calls of this chat already wait for staff on their cards: wait for their answers, then call again.'
    const ctl = new AbortController()
    // It listens before anything can abort the hold.
    const aborted = new Promise<null>((resolve) => ctl.signal.addEventListener('abort', () => resolve(null), { once: true }))
    let why = ended
    const timer = setTimeout(() => {
      why = `Nobody answered the card for this call within ${Math.round(this.holdMs / 60_000)} minutes, so it did not run. Ask staff in the chat, then call it again.`
      ctl.abort()
    }, this.holdMs)
    const onClose = () => ctl.abort()
    signal.addEventListener('abort', onClose, { once: true })
    bound.holds.add(ctl)
    this.log(`mcp-proxy: session ${call.sessionId}: ${call.toolName} waits for the card`)
    try {
      // The host gets a copy: what runs is what was checked, whatever the card does with its input.
      const asked = { ...call, input: structuredClone(call.input), signal: ctl.signal }
      const answer = await Promise.race([
        Promise.resolve()
          .then(() => host.ask(asked))
          .catch((): { allow: false; message?: string } => ({ allow: false })),
        aborted,
      ])
      if (answer === null || ctl.signal.aborted) return why
      if (answer.allow) return null
      return answer.message?.trim() || 'The user denied this action.'
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onClose)
      bound.holds.delete(ctl)
    }
  }

  /** The answer for refused messages: a tool error for a refused `tools/call`, a JSON-RPC error for another method. */
  private refuse(
    scope: ProxyScope,
    server: string,
    messages: Record<string, unknown>[],
    denied: Map<Record<string, unknown>, string>,
    batch: boolean,
    threadId?: string | null,
  ): Response {
    const who =
      threadId !== undefined
        ? `thread ${threadId === null ? '(none)' : JSON.stringify(threadId)}${scope.kind === 'chat' ? ` of session ${scope.sessionId}` : scope.kind === 'job' ? ` of job ${scope.jobId}` : ''}`
        : scope.kind === 'chat'
          ? `session ${scope.sessionId}`
          : scope.kind === 'job'
            ? `job ${scope.jobId}`
            : 'probe'
    const what = [...denied.keys()].map((m) =>
      m.method === 'tools/call' && isMessage(m.params) ? `tools/call ${String(m.params.name)}` : String(m.method ?? 'answer'),
    )
    this.log(`mcp-proxy ${server}: ${who}: refused ${what.join(', ').slice(0, 300)}`)
    // Only requests (a method and an id) get an answer; a refused notification or client answer gets 202, like one taken.
    const replies = messages
      .filter((m) => typeof m.method === 'string' && m.id !== undefined && m.id !== null)
      .map((m) => refusal(m, denied.get(m) ?? 'Refused: another message in the same batch was refused.'))
    if (replies.length === 0) return new Response(null, { status: 202 })
    return json(200, batch ? replies : replies[0])
  }
}

/** What passed the check: the body to send on, the one message (of an agent process), its scope, and which own server it was checked for. */
type Checked = {
  body: string
  message: Record<string, unknown>
  scope: ProxyScope | null
  batch?: boolean
  customServer?: string | null
}

const sameScope = (a: ProxyScope, b: ProxyScope): boolean =>
  a.kind === 'chat'
    ? b.kind === 'chat' && a.sessionId === b.sessionId
    : a.kind === 'job'
      ? b.kind === 'job' && a.jobId === b.jobId
      : a.kind === b.kind

/** The servers for one CLI process: through the proxy when it is on, else the configured ones as before. `custom`: a person's own (chats only). */
export function mcpServersFor(
  cfg: { mcp: { servers: Record<string, McpServerConfig> }; mcpProxy?: McpProxy | null },
  scope: ProxyScope,
  custom: Record<string, McpServerConfig> = {},
): { servers: Record<string, McpServerConfig>; release: () => void } {
  if (!cfg.mcpProxy) return { servers: cfg.mcp.servers, release: () => {} }
  return cfg.mcpProxy.servers({ ...cfg.mcp.servers, ...custom }, scope)
}

/**
 * The proxy for an agent program other than Claude Code (`runtime`, e.g. codex). Such a program has none of Claude
 * Code's hooks or deny rules, so the proxy's checks are its only guard: without the proxy it does not start.
 */
export function proxyForRuntime(cfg: { mcpProxy?: McpProxy | null }, runtime: string): McpProxy {
  if (cfg.mcpProxy) return cfg.mcpProxy
  throw new Error(
    `the ${runtime} agent runs only through the MCP proxy, which checks every tool call: set AGENT_MCP_PROXY=on and AGENT_USER (docs/user/agent-user.md)`,
  )
}
