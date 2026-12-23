// The Gemini runtime: the Gemini CLI in ACP mode, behind the AgentProcess interface of types.ts. One
// `gemini --acp` process (GeminiHost) serves every chat; each chat is one ACP session with its own MCP servers, so each
// gets its own proxy key (geminiMcp): a key of an agent process, whose calls take the rules of the session's chat or job
// from a header that the session's config sets and the model cannot change. A call that needs staff's Allow waits in the
// proxy for the chat's card. A paid Gemini API key only: the CLI's Google sign-in is gone.
// Not in v1 (as the plan says): plan mode, subagents, rewinding to an old message, the question card. Jobs ask for JSON
// in the prompt and check it with schema.ts: ACP has no output schema.

import { randomBytes } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, openSync, readdirSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { InputQueue } from '../input-queue.ts'
import { type McpProxy, type ProxyScope, THREAD_HEADER } from '../mcp-proxy.ts'
import { AcpConnection, type AcpSpawn, type SessionUpdate } from './gemini-acp.ts'
import { GEMINI_CLI_VERSION, geminiEnv, writeGeminiHome, type GeminiHome } from './gemini-config.ts'
import type { AgentEvent, AgentProcess, AssistantBlock, TurnResult, UserTurn } from './types.ts'

const TOOL_RESULT_MAX = 20_000

/** A chat's stored conversation is `gemini:<ACP session id>`, so the chat stays on the runtime it started with. */
const GEMINI_PREFIX = 'gemini:'
export const isGeminiConversation = (id: string | null | undefined): boolean => !!id && id.startsWith(GEMINI_PREFIX)
export const geminiSessionOf = (conversationId: string): string => conversationId.slice(GEMINI_PREFIX.length)

/** What a Gemini chat says when the Gemini API refuses the key, or there is none. */
export const GEMINI_LOGIN_MESSAGE =
  'Gemini could not log in to the Gemini API. The person who runs Madison checks GEMINI_API_KEY in its .env, or the Gemini key typed in the web app.'

/** An MCP server of one session, as ACP takes it. */
export type AcpMcpServer = {
  type: 'http'
  name: string
  url: string
  headers: { name: string; value: string }[]
}

/** Madison's MCP servers (HTTP, through the proxy) as ACP takes them. A server that is not HTTP is refused. */
export function toAcpServers(servers: Record<string, { type?: string; url?: string; headers?: Record<string, string> }>): AcpMcpServer[] {
  return Object.entries(servers).map(([name, def]) => {
    if (def.type !== 'http' || typeof def.url !== 'string') throw new Error(`MCP server ${name}: only HTTP servers run with Gemini`)
    return {
      type: 'http',
      name,
      url: def.url,
      headers: Object.entries(def.headers ?? {}).map(([n, value]) => ({
        name: n,
        value,
      })),
    }
  })
}

/** A session's MCP servers, and its thread in the MCP proxy, which gives its calls the rules of its chat or job. */
export type GeminiMcp = {
  servers: AcpMcpServer[]
  /** Before each prompt: Stop unbinds the thread. */
  bind(): void
  /** Stop: the stopped turn's calls are refused, and the cards they wait on close. */
  unbind(): void
  /** The session ended: its key no longer works. */
  release(): void
}

/**
 * The MCP servers of one Gemini session: every HTTP server and Madison's own tools through the proxy, under a new key of
 * an agent process. The CLI cannot name a thread in each call, so the key reads it only from the header THREAD_HEADER,
 * set here in the session's config: the model sees neither. A stdio server is left out (its token would be in the config).
 */
export function geminiMcp(
  proxy: Pick<McpProxy, 'processServers' | 'bindThread' | 'unbindThread'>,
  all: Record<string, McpServerConfig>,
  scope: ProxyScope & { kind: 'chat' | 'job' },
): GeminiMcp {
  const mcp = proxy.processServers(all, { threadHeader: true })
  const thread = `gemini_${randomBytes(12).toString('hex')}`
  try {
    const withThread: Record<string, { type?: string; url?: string; headers?: Record<string, string> }> = {}
    for (const [name, def] of Object.entries(mcp.servers)) {
      const http = def as { type?: string; url?: string; headers?: Record<string, string> }
      withThread[name] = { ...http, headers: { ...http.headers, [THREAD_HEADER]: thread } }
    }
    const servers = toAcpServers(withThread)
    proxy.bindThread(mcp.key, thread, scope)
    return {
      servers,
      bind: () => proxy.bindThread(mcp.key, thread, scope),
      unbind: () => proxy.unbindThread(mcp.key, thread),
      release: mcp.release,
    }
  } catch (err) {
    mcp.release()
    throw err
  }
}

/**
 * A person's message as ACP takes it: the images first, then the text. A text that starts with `/` or `$` would run a
 * CLI command (`/memory`, `/extensions`, ...) and never reach the model: a zero-width space in front keeps it a message.
 */
export function toAcpPrompt(turn: UserTurn): Record<string, string>[] {
  const prompt: Record<string, string>[] = turn.images.map((img) => ({
    type: 'image',
    mimeType: img.mediaType,
    data: img.data,
  }))
  if (turn.text)
    prompt.push({
      type: 'text',
      text: /^\s*[/$]/.test(turn.text) ? `\u200b${turn.text}` : turn.text,
    })
  return prompt
}

/** A tool call as Madison names it: `mcp__<server>__<tool>`, and its input. */
export type ToolCallInfo = { name: string; input: unknown }

const HEAD_MAX = 64 * 1024
/** How long a chat that is deleted for good waits for the CLI to close its session. */
const CLOSE_WAIT_MS = 5_000

/** The session id on the first line of a session file, read alone. */
function sessionIdOf(file: string): string | null {
  let fd: number | null = null
  try {
    fd = openSync(file, 'r')
    const buf = Buffer.alloc(HEAD_MAX)
    const n = readSync(fd, buf, 0, HEAD_MAX, 0)
    const head = buf.subarray(0, n).toString('utf8').split('\n', 1)[0] ?? ''
    const id = (JSON.parse(head) as { sessionId?: unknown }).sessionId
    return typeof id === 'string' ? id : null
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/**
 * The CLI's files of one session, under GEMINI_CLI_HOME: `<home>/.gemini/tmp/<folder>/chats/session-<time>-<id first 8>.jsonl`,
 * whose first line names the session.
 */
function sessionFiles(home: string, sessionId: string): string[] {
  const tmp = join(home, '.gemini', 'tmp')
  const suffix = `-${sessionId.slice(0, 8)}.jsonl`
  const found: string[] = []
  let folders: string[] = []
  try {
    folders = readdirSync(tmp)
  } catch {
    return found
  }
  for (const folder of folders) {
    const chats = join(tmp, folder, 'chats')
    let names: string[] = []
    try {
      names = readdirSync(chats)
    } catch {
      continue
    }
    for (const name of names) if (name.endsWith(suffix) && sessionIdOf(join(chats, name)) === sessionId) found.push(join(chats, name))
  }
  return found
}

/** The session ids that the CLI makes: only such a one is the name of a file or folder. */
const CLI_SESSION = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/**
 * Everything that the CLI (0.74.1) keeps of one session, as its own delete has it (deleteSessionArtifactsAsync): the session files and,
 * under names with this very id, the long tool answers that it put aside, its log and its folder. Nothing behind a link. `unread` has
 * the places that can have more of it: each link, folder or file on the way that Madison does not follow or cannot read.
 */
function sessionPaths(home: string, sessionId: string): { paths: string[]; unread: string[] } {
  const paths: string[] = []
  const unread = new Set<string>()
  const read = <T>(path: string, look: () => T): T | undefined => {
    try {
      return look()
    } catch (err) {
      const { code, message } = err as NodeJS.ErrnoException
      // Gone since the look before.
      if (code !== 'ENOENT') unread.add(`${path} (${code ?? message})`)
      return undefined
    }
  }
  const at = (path: string) => {
    const stat = read(path, () => lstatSync(path, { throwIfNoEntry: false }))
    if (!stat?.isSymbolicLink()) return stat
    unread.add(`${path} (a link)`)
    return undefined
  }
  const isFolder = (path: string) => at(path)?.isDirectory() ?? false
  const namesIn = (path: string) => (isFolder(path) ? (read(path, () => readdirSync(path)) ?? []) : [])
  const isOfSession = (file: string) =>
    read(file, () => {
      closeSync(openSync(file, 'r'))
      return sessionIdOf(file) === sessionId
    })
  const tmp = join(home, '.gemini', 'tmp')
  const suffix = `-${sessionId.slice(0, 8)}.jsonl`
  for (const folder of (isFolder(join(home, '.gemini')) ? namesIn(tmp) : []).map((name) => join(tmp, name))) {
    if (!isFolder(folder)) continue
    const chats = join(folder, 'chats')
    // The name has only the start of the id: the first line of the file has all of it.
    for (const file of namesIn(chats).flatMap((name) => (name.endsWith(suffix) ? [join(chats, name)] : [])))
      if (at(file)?.isFile() && isOfSession(file)) paths.push(file)
    if (!CLI_SESSION.test(sessionId)) continue
    const named = [
      [chats, sessionId],
      [join(folder, 'tool-outputs'), `session-${sessionId}`],
      [join(folder, 'logs'), `session-${sessionId}.jsonl`],
      [folder, sessionId],
    ] as const
    for (const [parent, name] of named) if (isFolder(parent) && at(join(parent, name))) paths.push(join(parent, name))
  }
  return { paths, unread: [...unread] }
}

const keptError = (unread: string[]) => new Error(`files of the session can be in ${unread.join(', ')}`)

/** Removes what the CLI under `home` keeps of one session. Fails when something stays, or can be where Madison does not look. */
export function removeGeminiSession(home: string, sessionId: string): void {
  const { paths, unread } = sessionPaths(home, sessionId)
  for (const path of paths) rmSync(path, { recursive: true, force: true })
  if (unread.length > 0) throw keptError(unread)
}

/**
 * The tool calls of one session, from the CLI's own session file: ACP's tool updates carry only a title. The CLI only
 * appends to the file: each lookup reads what came since the last one.
 */

export class SessionToolCalls {
  private file: string | null = null
  private offset = 0
  private rest = Buffer.alloc(0)
  private readonly calls = new Map<string, ToolCallInfo>()
  private readonly home: string
  private readonly sessionId: string

  constructor(home: string, sessionId: string) {
    this.home = home
    this.sessionId = sessionId
  }

  private findFile(): string | null {
    return sessionFiles(this.home, this.sessionId)[0] ?? null
  }

  private readNew(): void {
    this.file ??= this.findFile()
    if (!this.file) return
    let fd: number | null = null
    try {
      fd = openSync(this.file, 'r')
      const size = fstatSync(fd).size
      // A file that got shorter was written again: read it all.
      if (size < this.offset) this.reset()
      if (size === this.offset) return
      const buf = Buffer.alloc(size - this.offset)
      const n = readSync(fd, buf, 0, buf.length, this.offset)
      this.offset += n
      // Split on the bytes: a record half written may end inside a character.
      let data = Buffer.concat([this.rest, buf.subarray(0, n)])
      let i: number
      while ((i = data.indexOf(0x0a)) >= 0) {
        this.add(data.subarray(0, i).toString('utf8'))
        data = data.subarray(i + 1)
      }
      this.rest = Buffer.from(data)
    } catch {
      // The CLI writes a file again by renaming it away first: the next lookup finds the new one and reads it all.
      this.file = null
      this.reset()
    } finally {
      if (fd !== null) closeSync(fd)
    }
  }

  private reset(): void {
    this.offset = 0
    this.rest = Buffer.alloc(0)
  }

  private add(line: string): void {
    if (!line.includes('"toolCalls"')) return
    try {
      const record = JSON.parse(line) as { toolCalls?: { id?: string; name?: string; args?: unknown; displayName?: string }[] }
      for (const c of record.toolCalls ?? [])
        if (c.id && c.name) this.calls.set(c.id, { name: madisonToolName(c.name, c.displayName), input: c.args ?? {} })
    } catch {}
  }

  get(toolCallId: string): ToolCallInfo | null {
    if (!this.calls.has(toolCallId)) this.readNew()
    return this.calls.get(toolCallId) ?? null
  }
}

/**
 * Gemini names an MCP tool `mcp_<server>_<tool>` (cut when long); its display name is `<tool> (<server> MCP Server)`.
 * Madison's name is Claude's form, which the guards and the ad-change log read.
 */
export function madisonToolName(name: string, displayName?: string): string {
  const shown = displayName ? /^(.+) \(([A-Za-z0-9-]+) MCP Server\)$/.exec(displayName) : null
  if (shown) return `mcp__${shown[2]}__${shown[1]}`
  const m = /^mcp_([A-Za-z0-9-]+)_(.+)$/.exec(name)
  return m ? `mcp__${m[1]}__${m[2]}` : name
}

/** A refusal of the API key: the chat shows the sign-in card. */
export function isGeminiLoginError(message: string): boolean {
  return /API_KEY_INVALID|API key not valid|API key is missing|API key expired|no Gemini API key|PERMISSION_DENIED|"code":\s*40[13]\b/i.test(
    message,
  )
}

const textOf = (content: unknown): string => {
  const parts: string[] = []
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      if (o.type === 'text' && typeof o.text === 'string') parts.push(o.text)
      else if (o.content) walk(o.content)
    }
  }
  walk(content)
  const text = parts.join('\n')
  return text.length > TOOL_RESULT_MAX ? text.slice(0, TOOL_RESULT_MAX) : text
}

/**
 * The events of one prompt of one session, from its ACP updates. A model message (text, thinking) ends at a tool call,
 * which belongs to it, or at the end of the prompt. `lookup` names a tool call; without it the title is all there is.
 */
export class GeminiTurn {
  private messageId: string | null = null
  private text = ''
  private thinking = ''
  private lastText: string | null = null
  private messages = 0
  private calls = new Set<string>()
  private readonly startedAt: number
  private readonly sessionId: string | null
  private readonly lookup: (toolCallId: string) => ToolCallInfo | null
  private readonly nextId: () => string
  private readonly now: () => number

  constructor(
    sessionId: string | null,
    lookup: (toolCallId: string) => ToolCallInfo | null,
    nextId: () => string,
    now: () => number = Date.now,
  ) {
    this.sessionId = sessionId
    this.lookup = lookup
    this.nextId = nextId
    this.now = now
    this.startedAt = now()
  }

  private start(events: AgentEvent[]): void {
    if (this.messageId) return
    this.messageId = this.nextId()
    this.messages++
    events.push({ type: 'message.start', messageId: this.messageId })
  }

  private flush(extra: AssistantBlock[] = []): AgentEvent[] {
    if (!this.messageId) return []
    const content: AssistantBlock[] = []
    if (this.thinking) content.push({ type: 'thinking', thinking: this.thinking })
    if (this.text) content.push({ type: 'text', text: this.text })
    content.push(...extra)
    // The result is the text of the last message, as with Claude: an earlier one is no answer.
    this.lastText = this.text || null
    const messageId = this.messageId
    this.messageId = null
    this.text = ''
    this.thinking = ''
    return [
      {
        type: 'assistant',
        messageId,
        content,
        chainPoint: { sdkSessionId: this.sessionId, uuid: messageId },
        loginRefused: false,
      },
    ]
  }

  update(u: SessionUpdate): AgentEvent[] {
    const events: AgentEvent[] = []
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = textOf([u.content])
        const meta = u._meta as { retry?: boolean; reset?: boolean } | undefined
        events.push({ type: 'activity' })
        this.start(events)
        // The model's stream broke and the CLI asked again: the new answer replaces the text so far.
        if (meta?.retry && meta.reset) this.text = ''
        if (text) {
          this.text += text
          events.push({ type: 'text.delta', text })
        }
        return events
      }
      case 'agent_thought_chunk': {
        events.push({ type: 'activity' })
        if ((u._meta as { retry?: boolean } | undefined)?.retry) return events
        this.start(events)
        this.thinking += textOf([u.content])
        return events
      }
      case 'tool_call': {
        const id = String(u.toolCallId ?? '')
        if (!id) return []
        events.push({ type: 'activity' }, ...this.toolUse(u))
        if (u.status === 'failed' || u.status === 'completed') events.push(this.result(u))
        return events
      }
      case 'tool_call_update': {
        const id = String(u.toolCallId ?? '')
        if (!id || (u.status !== 'completed' && u.status !== 'failed')) return []
        // A call the CLI refused before it ran (a policy) has no tool_call before its update.
        return [{ type: 'activity' }, ...(this.calls.has(id) ? [] : this.toolUse(u)), this.result(u)]
      }
      default:
        return []
    }
  }

  /** The model message so far, with this tool call as its last block. */
  private toolUse(u: SessionUpdate): AgentEvent[] {
    const id = String(u.toolCallId)
    this.calls.add(id)
    const events: AgentEvent[] = []
    this.start(events)
    const title = typeof u.title === 'string' ? u.title : ''
    const info = this.lookup(id) ?? {
      name: madisonToolName(title.split('(')[0]?.trim() || 'tool', title),
      input: {},
    }
    events.push(...this.flush([{ type: 'tool_use', id, name: info.name, input: info.input }]))
    return events
  }

  private result(u: SessionUpdate): AgentEvent {
    const id = String(u.toolCallId ?? '')
    return {
      type: 'tool.results',
      results: [
        {
          toolUseId: id,
          content: textOf(u.content),
          isError: u.status === 'failed',
        },
      ],
      chainPoint: { sdkSessionId: this.sessionId, uuid: `${id}:result` },
    }
  }

  /** The end of the prompt: its last message, then the result. */
  end(
    outcome:
      | {
          stopReason: string
          usage?: { inputTokens?: number; outputTokens?: number }
        }
      | { error: string },
  ): AgentEvent[] {
    const events: AgentEvent[] = []
    const error = 'error' in outcome ? outcome.error : outcome.stopReason === 'end_turn' ? null : `stopped: ${outcome.stopReason}`
    if ('error' in outcome && isGeminiLoginError(outcome.error)) {
      this.text = ''
      this.thinking = ''
      this.messageId = null
      const messageId = this.nextId()
      events.push({
        type: 'assistant',
        messageId,
        content: [],
        chainPoint: { sdkSessionId: this.sessionId, uuid: messageId },
        loginRefused: true,
      })
    } else events.push(...this.flush())
    const usage = 'error' in outcome ? undefined : outcome.usage
    const result: TurnResult = {
      ok: error === null,
      text: error === null ? this.lastText : null,
      error,
      numTurns: this.messages,
      durationMs: this.now() - this.startedAt,
      // Gemini reports tokens, not money.
      totalCostUsd: 0,
      usage: {
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
      },
    }
    events.push({ type: 'result', result })
    return events
  }
}

export type GeminiHostOptions = {
  /** The program and its first arguments: `gemini`, or `node <gemini.js>`. `--acp` is added. */
  command: string
  args?: string[]
  /** GEMINI_CLI_HOME: Madison writes its settings there on every start. */
  root: string
  /** The model of new sessions: read at each start of the CLI; a new one starts the CLI again once its sessions end. */
  model: string | (() => string)
  /** The MCP servers a session may get, by name: read at each start of the CLI. */
  servers: readonly string[] | (() => readonly string[])
  /** Madison's instructions: the whole system prompt, read at each start of the CLI. */
  instructions: string | (() => string)
  /** Read for each new session: a key typed in the web app or set in .env. A new one goes to the running CLI. */
  apiKey: () => string | null
  baseUrl?: string
  log: (msg: string) => void
  spawn?: AcpSpawn
  /** The first wait before a one-turn session's file paths are removed again (forgetSession); for tests. */
  sweepMs?: number
}

/** The one Gemini CLI process of the service; a new one starts when it is needed and the last one ended. */
export class GeminiHost {
  private conn: AcpConnection | null = null
  private home: GeminiHome | null = null
  private key: string | null = null
  /** The server names the running CLI's settings have. */
  private written: readonly string[] = []
  private writtenModel = ''
  /** The sessions of geminiProcess that have not ended. */
  private sessions = 0
  /** The sessions nobody resumes whose files are removed (forgetSession), with the paths found so far, by their CLI. */
  private forgotten = new Map<AcpConnection, Map<string, Set<string>>>()

  readonly opts: GeminiHostOptions

  constructor(opts: GeminiHostOptions) {
    this.opts = opts
  }

  /** The servers the settings name now. */
  servers(): readonly string[] {
    const s = this.opts.servers
    return typeof s === 'function' ? s() : s
  }

  /** The model chosen now: the next start of the CLI writes it. */
  get model(): string {
    return typeof this.opts.model === 'function' ? this.opts.model() : this.opts.model
  }

  /** The model of the CLI that runs now (a new choice waits until its sessions end), or the chosen one before a start. */
  get runningModel(): string {
    return this.conn && !this.conn.closed && this.writtenModel ? this.writtenModel : this.model
  }

  connection(): AcpConnection {
    const o = this.opts
    const servers = this.servers()
    const model = this.model
    if (this.conn && !this.conn.closed) {
      // The settings name the servers a session may use and the model: a new list (a key typed later adds a server) or
      // model (chosen in the page) needs a new CLI, once no session runs on this one.
      const same = model === this.writtenModel && servers.length === this.written.length && servers.every((n) => this.written.includes(n))
      if (same) return this.conn
      const sameServers = servers.length === this.written.length && servers.every((n) => this.written.includes(n))
      const what =
        model === this.writtenModel
          ? 'the MCP servers changed'
          : sameServers
            ? 'the model changed'
            : 'the model and the MCP servers changed'
      if (this.sessions > 0) {
        // Until the chats on it end, a new session gets this CLI: a server its settings do not name has no tools there.
        o.log(`gemini: ${what}: the CLI starts again once its chats end`)
        return this.conn
      }
      o.log(`gemini: ${what}: the CLI starts again`)
      this.close()
    }
    this.writtenModel = model
    this.home = writeGeminiHome(o.root, {
      model,
      servers,
      instructions: typeof o.instructions === 'function' ? o.instructions() : o.instructions,
    })
    this.written = [...servers]
    this.key = o.apiKey()
    this.conn = new AcpConnection(o.command, o.args ?? [], {
      env: geminiEnv(this.home, { apiKey: this.key, baseUrl: o.baseUrl }),
      cwd: this.home.cwd,
      log: o.log,
      spawn: o.spawn,
    })
    this.conn.onExit((reason) => o.log(`gemini: ${reason}`))
    return this.conn
  }

  /**
   * Removes the files of a session nobody resumes (a title, a draft, a job, a deleted chat) on `conn`: they hold the person's text. The CLI
   * does not wait for an aborted turn, or the tool call it runs, when it closes a session, and it appends to the same path
   * when that turn ends, making the file again with no first line. So the paths are removed now, again after 1, 6 and 30
   * times `sweepMs` (10 s, 1 min, 5 min), and once the CLI's process has ended; they are kept until then.
   */
  forgetSession(conn: AcpConnection, sessionId: string): void {
    let sessions = this.forgotten.get(conn)
    if (!sessions) {
      this.forgotten.set(conn, (sessions = new Map()))
      // Once the process has really ended, a turn that was still running can no longer write: the last sweep. Also for a
      // process that ended already (a crash during the turn): it settled, so this runs at once.
      void conn.exited.then(() => {
        this.sweep(conn)
        this.forgotten.delete(conn)
      })
    }
    // A second delete keeps the paths of the first: a file that the CLI made again has no first line to know it by.
    if (!sessions.has(sessionId)) sessions.set(sessionId, new Set())
    this.sweep(conn, sessionId)
    const every = this.opts.sweepMs ?? 10_000
    for (const times of [1, 6, 30]) setTimeout(() => this.sweep(conn, sessionId), every * times).unref()
  }

  /** A chat goes on with this session (a delete for good failed, and the chat was restored): its files stay from now on. */
  keepSession(sessionId: string): void {
    for (const sessions of this.forgotten.values()) sessions.delete(sessionId)
  }

  private sweep(conn: AcpConnection, only?: string): void {
    for (const [sessionId, paths] of this.forgotten.get(conn) ?? []) {
      if (only !== undefined && sessionId !== only) continue
      const notRemoved = (err: unknown) => this.opts.log(`gemini: a file of session ${sessionId} not removed: ${(err as Error).message}`)
      const now = sessionPaths(this.opts.root, sessionId)
      for (const path of now.paths) paths.add(path)
      if (now.unread.length > 0) notRemoved(keptError(now.unread))
      for (const path of paths)
        try {
          rmSync(path, { recursive: true, force: true })
        } catch (err) {
          notRemoved(err)
        }
    }
  }

  /**
   * The session of a chat that is deleted for good: closed in the CLI that runs, and its files removed as forgetSession does, since an
   * aborted turn can still write them. Fails when one of them stays now.
   */
  async forgetChat(sessionId: string): Promise<void> {
    const conn = this.conn
    if (conn && !conn.closed) {
      const closed = conn.request('session/close', { sessionId }).catch(() => {})
      await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, CLOSE_WAIT_MS).unref())])
      this.forgetSession(conn, sessionId)
    }
    removeGeminiSession(this.opts.root, sessionId)
  }

  /**
   * Before a session starts: the CLI is of the version Madison's settings are proved with (another one may have other
   * tools or rules), and it has the current key. A key that changed goes to the running CLI with ACP's authenticate.
   */
  async prepare(conn: AcpConnection): Promise<void> {
    const info = (await conn.ready) as { agentInfo?: { version?: string } } | undefined
    const version = info?.agentInfo?.version
    if (version !== GEMINI_CLI_VERSION)
      throw new Error(`the Gemini CLI is ${version ?? 'of an unknown version'}; Madison runs only ${GEMINI_CLI_VERSION}`)
    this.refreshInstructions(conn)
    const key = this.opts.apiKey()
    // A key that was removed: the CLI keeps the old one in its memory, so it ends (forgetKey); this session does not start.
    if (!key && this.key && conn === this.conn) {
      // After this session has said why it did not start: the end of the CLI would end it first.
      setImmediate(() => {
        if (conn === this.conn) this.forgetKey()
      })
      throw new Error('there is no Gemini API key')
    }
    if (!key || key === this.key || conn !== this.conn) return
    await conn.request('authenticate', {
      methodId: 'gemini-api-key',
      _meta: { 'api-key': key, ...(this.opts.baseUrl ? { gateway: { baseUrl: this.opts.baseUrl } } : {}) },
    })
    if (conn !== this.conn) return
    this.key = key
    // The key was removed while the CLI took it: the CLI must not keep it (forgetKey saw no key then). A key replaced
    // meanwhile goes to the CLI before the next session, as any new key does.
    if (!this.opts.apiKey()) {
      setImmediate(() => {
        if (conn === this.conn) this.forgetKey()
      })
      throw new Error('there is no Gemini API key')
    }
  }

  /**
   * Madison's instructions again, before each new session: the CLI reads its system prompt file (GEMINI_SYSTEM_MD) each
   * time it makes one, and it is reused, so an approved learning or a new skill reaches the next chat without a restart.
   * A whole new file, renamed into place: the CLI never reads half of one.
   */
  private refreshInstructions(conn: AcpConnection): void {
    const o = this.opts
    if (!this.home || conn !== this.conn || typeof o.instructions !== 'function') return
    const file = this.home.instructionsFile
    const next = `${file}.next`
    try {
      writeFileSync(next, o.instructions(), { mode: 0o600 })
      renameSync(next, file)
    } catch (err) {
      // The file of the last start is still whole: the session starts with it.
      o.log(`gemini: the instructions not written again, the last ones stay: ${(err as Error).message.slice(0, 300)}`)
    }
  }

  get cwd(): string {
    return this.home?.cwd ?? join(this.opts.root, 'work')
  }

  /**
   * The startup check: the CLI starts and is of Madison's version (no model call, no tokens spent). The servers are the
   * ones its settings name: a session gets them through the proxy.
   */
  async check(): Promise<{ name: string; status: string }[]> {
    await this.prepare(this.connection())
    return this.servers().map((name) => ({ name, status: 'pending' }))
  }

  /** The key was removed: the CLI, which holds it in memory, ends now with its sessions; the next one starts without it. */
  forgetKey(): void {
    if (this.key === null) return
    this.opts.log('gemini: the key was removed: the CLI ends, and its chats with it')
    this.close('the Gemini API key was removed')
  }

  /** geminiProcess counts its session from its start to its end. */
  track(): () => void {
    this.sessions++
    let ended = false
    return () => {
      if (ended) return
      ended = true
      this.sessions--
    }
  }

  close(reason?: string): void {
    this.conn?.close(reason)
    this.conn = null
    this.key = null
  }
}

/**
 * One chat's Gemini session on the host's process: a new ACP session, or `resumeId`'s, loaded. Each ACP update gives
 * one batch of events. Messages sent while a prompt runs wait for it: a new prompt would cancel the one that runs.
 * `lookup` is for tests.
 */
export function geminiProcess(
  host: GeminiHost,
  opts: {
    /** The session's servers and thread (geminiMcp): released when the session ends. */
    mcp: GeminiMcp
    resumeId: string | null
    /** A session nobody resumes (a title, a draft, a job): its file is removed when it ends, as it holds the person's text. */
    ephemeral?: boolean
    /** Called with the id of a new conversation as soon as the CLI has made it, also when the chat closed meanwhile. */
    onConversation?: (conversationId: string) => void
    lookup?: (sessionId: string, toolCallId: string) => ToolCallInfo | null
  },
): AgentProcess {
  const out = new InputQueue<AgentEvent[]>()
  // The stored id has the prefix; the CLI knows the session without it.
  const resumeId = opts.resumeId?.startsWith(GEMINI_PREFIX) ? opts.resumeId.slice(GEMINI_PREFIX.length) : opts.resumeId
  let conn: AcpConnection
  try {
    conn = host.connection()
  } catch (err) {
    opts.mcp.release()
    throw err
  }
  const untrack = host.track()
  // The model of the CLI this session runs on: a new choice reaches the next one.
  const runningModel = host.runningModel
  const cwd = host.cwd
  let calls: SessionToolCalls | null = null
  const lookup =
    opts.lookup ??
    ((sessionId: string, toolCallId: string) => {
      if (!calls) calls = new SessionToolCalls(host.opts.root, sessionId)
      return calls.get(toolCallId)
    })
  let n = 0
  const nextId = () => `gm_${Date.now().toString(36)}_${n++}`
  let sessionId: string | null = null
  let startError: string | null = null
  let closed = false
  let turn: GeminiTurn | null = null
  const queue: UserTurn[] = []
  const servers = opts.mcp.servers.map((s) => s.name)
  let off = () => {}
  let offExit = () => {}

  const emit = (events: AgentEvent[]) => {
    if (!closed && events.length > 0) out.push(events)
  }
  // Set once the session's start is under way: finish can run before it (a CLI that already ended).
  let startedRef: Promise<unknown> | null = null
  const finish = () => {
    closed = true
    off()
    offExit()
    opts.mcp.release()
    untrack()
    out.end()
    // Closed in the CLI first (it writes the file until then), then its file goes; one still starting, once it has.
    if (opts.ephemeral && startedRef)
      void startedRef.then(async () => {
        if (!sessionId) return
        if (!conn.closed) await conn.request('session/close', { sessionId }).catch(() => {})
        host.forgetSession(conn, sessionId)
      })
  }
  offExit = conn.onExit((reason) => {
    if (turn) emit(turn.end({ error: reason }))
    turn = null
    finish()
  })

  const started = (async () => {
    await host.prepare(conn)
    if (resumeId) {
      host.keepSession(resumeId)
      // The CLI replays the history as updates while it loads: those are not new, so nobody listens yet.
      try {
        await conn.request('session/load', {
          sessionId: resumeId,
          cwd,
          mcpServers: opts.mcp.servers,
        })
      } catch (err) {
        // A session file that is gone: said as agent.ts knows it, so the chat starts a new conversation.
        const message = (err as Error)?.message ?? String(err)
        if (/Invalid session identifier|Session not found|No session found/i.test(message)) {
          // The CLI's text names its folders: the log has it, the chat only the reason.
          host.opts.log(`gemini: session ${resumeId} not loaded: ${message.slice(0, 500)}`)
          throw new Error(`No conversation found with session ID: ${resumeId}`)
        }
        throw err
      }
      return { id: resumeId, model: runningModel }
    }
    const r = (await conn.request('session/new', {
      cwd,
      mcpServers: opts.mcp.servers,
    })) as { sessionId: string; models?: { currentModelId?: string } }
    opts.onConversation?.(GEMINI_PREFIX + r.sessionId)
    return {
      id: r.sessionId,
      model: r.models?.currentModelId ?? runningModel,
    }
  })().then(
    ({ id, model }) => {
      sessionId = id
      if (closed) return
      off = conn.listen(id, (u) => {
        if (turn) emit(turn.update(u))
      })
      emit([
        {
          type: 'init',
          conversationId: GEMINI_PREFIX + id,
          model,
          permissionMode: 'default',
          tools: [],
          mcpServers: servers.map((name) => ({ name, status: 'pending' })),
        },
      ])
      pump()
    },
    (err: Error) => {
      startError = err?.message || String(err)
      // No session: its key and thread go now, not when the chat closes.
      opts.mcp.release()
      pump()
    },
  )

  startedRef = started

  const pump = () => {
    if (turn || closed || queue.length === 0) return
    if (!sessionId && !startError) return
    const next = queue.shift()!
    // A turn of a new session that did not start has no conversation to point at; one of a resume points at it.
    const conversation = sessionId ?? resumeId
    const current = new GeminiTurn(
      conversation ? GEMINI_PREFIX + conversation : null,
      (id) => (sessionId ? lookup(sessionId, id) : null),
      nextId,
    )
    turn = current
    if (!sessionId) {
      emit(
        current.end({
          error: `the Gemini session did not start: ${startError}`,
        }),
      )
      turn = null
      return pump()
    }
    // Bound again for each prompt: Stop unbinds it, so that no call or card of the stopped turn goes on. The thread is the
    // session's (its headers are fixed), so a call of the stopped turn that reaches the proxy only after this bind takes
    // the chat's rules again: a write still needs its own card.
    try {
      opts.mcp.bind()
    } catch (err) {
      emit(current.end({ error: `the session's tools are not available: ${(err as Error).message}` }))
      turn = null
      return pump()
    }
    conn
      .request('session/prompt', { sessionId, prompt: toAcpPrompt(next) })
      .then(
        (r) => {
          const res = r as {
            stopReason?: string
            usage?: { inputTokens?: number; outputTokens?: number }
          }
          if (turn === current)
            emit(
              current.end({
                stopReason: String(res?.stopReason ?? 'end_turn'),
                usage: res?.usage,
              }),
            )
        },
        (err: Error) => {
          if (turn === current) emit(current.end({ error: err.message }))
        },
      )
      .finally(() => {
        if (turn === current) turn = null
        pump()
      })
  }

  return {
    send: (t) => {
      if (closed) return
      queue.push(t)
      pump()
    },
    interrupt: async () => {
      opts.mcp.unbind()
      if (sessionId && turn) conn.notify('session/cancel', { sessionId })
      // The session still starts: its message does not go out, and the turn ends here.
      else if (queue.splice(0).length > 0) emit(new GeminiTurn(null, () => null, nextId).end({ stopReason: 'cancelled' }))
    },
    setPermissionMode: async (mode) => {
      if (mode !== 'default' && mode !== 'bypassPermissions') throw new Error(`${mode} mode is not available with Gemini`)
    },
    mcpServerStatus: async () => servers.map((name) => ({ name, status: 'pending' })),
    close: () => {
      if (closed) return
      if (sessionId && turn) conn.notify('session/cancel', { sessionId })
      finish()
      // The CLI keeps a session in memory until it is closed; one that is still starting is closed once it has. An
      // ephemeral one is closed by finish, with its file.
      if (!opts.ephemeral)
        void started.then(() => {
          if (sessionId && !conn.closed) conn.request('session/close', { sessionId }).catch(() => {})
        })
    },
    [Symbol.asyncIterator]: () => out[Symbol.asyncIterator](),
  }
}

/** A Gemini host, or a getter read at each call: a runtime chosen while the service runs (the page's choice). */
export type GeminiSource = GeminiHost | (() => GeminiHost | null) | null
export const geminiHostOf = (source: GeminiSource): GeminiHost | null => (typeof source === 'function' ? source() : source)

/** A session with no MCP servers: in it, the model has no tool at all (the settings register only MCP tools). */
const noTools = (): GeminiMcp => ({ servers: [], bind: () => {}, unbind: () => {}, release: () => {} })

/** A one-turn answer that failed; `login` when the Gemini API refused the key, or there is none (isGeminiLoginError). */
export class GeminiOnceError extends Error {
  readonly login: boolean
  constructor(message: string) {
    super(message)
    this.login = isGeminiLoginError(message)
  }
}

/**
 * One turn with no tools, for a chat title, a rule draft or a job: a new session of the host's CLI with no MCP servers,
 * closed after its answer. The CLI's system prompt is Madison's, so the task's own instructions come first in the message.
 * A stop (`signal`) ends the session and rejects with `stopped`.
 */
export async function geminiOnce(
  host: GeminiHost,
  opts: {
    instructions: string
    text: string
    signal?: AbortSignal
    mcp?: GeminiMcp
    /** As in codexOnce: one tool call more ends the turn, and it fails. Calls of `freeTools` do not count. */
    maxToolCalls?: number
    freeTools?: readonly string[]
  },
): Promise<string> {
  // A job's servers and thread (geminiMcp); none for a title or a draft. Released when the session ends.
  const mcp = opts.mcp ?? noTools()
  if (opts.signal?.aborted) {
    mcp.release()
    throw new Error('stopped')
  }
  const proc = geminiProcess(host, { mcp, resumeId: null, ephemeral: true })
  const onAbort = () => proc.close()
  opts.signal?.addEventListener('abort', onAbort, { once: true })
  let toolCalls = 0
  try {
    proc.send({ text: `${opts.instructions}\n\n${opts.text}`, images: [] })
    for await (const batch of proc)
      for (const e of batch) {
        if (e.type === 'assistant' && opts.maxToolCalls !== undefined) {
          toolCalls += e.content.filter((block) => block.type === 'tool_use' && !opts.freeTools?.includes(block.name)).length
          if (toolCalls > opts.maxToolCalls) throw new Error(`error_max_turns: the run made more than ${opts.maxToolCalls} tool calls`)
        }
        if (e.type !== 'result') continue
        if (e.result.ok) return e.result.text ?? ''
        throw new GeminiOnceError(e.result.error ?? 'the Gemini turn failed')
      }
    throw new Error(opts.signal?.aborted ? 'stopped' : 'the Gemini session ended without an answer')
  } catch (err) {
    // A stop ends the session, and with it its turn: the stop is the reason.
    if (opts.signal?.aborted) throw new Error('stopped')
    throw err
  } finally {
    opts.signal?.removeEventListener('abort', onAbort)
    proc.close()
  }
}
