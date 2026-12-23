// The JSON-RPC side of an MCP request that Madison checks before it sends it on: the strict parse, the rebuilt message
// (`canonical`), and which methods each kind of process may send. Pure code with no `node:` import and no SDK import:
// the agent service's MCP proxy (mcp-proxy.ts) and the cloud outbound hook (infra/worker) run this same code.

/** Who sends a message: a chat's process, a job's process, or the startup probe (it calls no tools). */
export type ProcessKind = 'chat' | 'job' | 'probe'

export type MessageDecision = { behavior: 'allow' } | { behavior: 'deny'; message: string } | { behavior: 'ask'; message: string }

/** What the CLI sends while it connects, in every kind of process: setup, lists and notifications. */
export const CONNECT_METHODS = new Set([
  'server/discover',
  'initialize',
  'ping',
  'tools/list',
  'resources/list',
  'resources/templates/list',
  'prompts/list',
  'logging/setLevel',
])
/** Work that goes on after its call: no process starts any, and an id does not say which chat or job it belongs to. */
export const TASK_METHODS = new Set(['tasks/get', 'tasks/result', 'tasks/list', 'tasks/cancel'])
/** What only a chat's CLI may do on top (ReadMcpResourceTool, an MCP prompt). Jobs deny those tools; the probe calls nothing. */
export const CHAT_METHODS = new Set([
  'resources/read',
  'resources/subscribe',
  'resources/unsubscribe',
  'prompts/get',
  'completion/complete',
])
/** Any tool name: plain ASCII, no spaces (servers name tools in snake, kebab or camel case). */
const TOOL_NAME = /^[A-Za-z0-9_.-]+$/

/**
 * A key or name as a loose reader may see it: Unicode case folding as Go's encoding/json does it (ſ is s, the Kelvin
 * sign is k, İ is i, ẞ is ß), and - . _ left out (Go's json v2 drops them when it ignores case).
 */
const fold = (k: string): string =>
  k
    .normalize('NFKC')
    .replace(/\u0130/g, 'i')
    .replace(/\u1E9E/g, 'ss')
    .toUpperCase()
    .toLowerCase()
    .replace(/[-._]/g, '')

/** What a server may ask of a client only when the client says that it answers it. */
const UNANSWERED: ReadonlySet<string> = new Set(['elicitation', 'sampling'])

/**
 * One message rebuilt from the fields JSON-RPC and MCP define, or a reason it is refused (400). What goes on is this
 * copy, so a server that reads keys loosely (in another case, or extra ones) sees only what was checked:
 * - `jsonrpc` must be "2.0", an `id` a string or a number, `params` an object.
 * - The client's answer to a server request keeps `id` and `result` or `error`.
 * - `tools/call` keeps `name`, `arguments` (an object), `_meta` and `task`.
 * - Every request's `_meta` keeps only `progressToken` (`metaKept`).
 * - `initialize` keeps `protocolVersion`, `clientInfo` and `capabilities`, without the client's `elicitation` and
 *   `sampling` in any spelling: the service answers neither, and staff confirm, not the client.
 */
function canonical(m: Record<string, unknown>): Record<string, unknown> | string {
  if (m.jsonrpc !== '2.0') return 'jsonrpc must be "2.0"'
  const id = m.id
  if (id !== undefined && typeof id !== 'string' && !(typeof id === 'number' && Number.isFinite(id)))
    return 'id must be a string or a number'
  if (m.method === undefined) {
    if (id === undefined) return 'a message needs a method or an id'
    if ('result' in m === 'error' in m) return 'an answer has a result or an error'
    return 'result' in m ? { jsonrpc: '2.0', id, result: m.result } : { jsonrpc: '2.0', id, error: m.error }
  }
  if (typeof m.method !== 'string') return 'method must be a string'
  if (m.params !== undefined && !isMessage(m.params)) return 'params must be an object'
  const out: Record<string, unknown> = { jsonrpc: '2.0', ...(id !== undefined ? { id } : {}), method: m.method }
  let params = m.params as Record<string, unknown> | undefined
  if (m.method === 'tools/call') {
    const p = params ?? {}
    if (p.arguments !== undefined && !isMessage(p.arguments)) return 'tools/call arguments must be an object'
    if (p._meta !== undefined && !isMessage(p._meta)) return 'tools/call _meta must be an object'
    if (p.task !== undefined && !isMessage(p.task)) return 'tools/call task must be an object'
    params = {
      name: p.name,
      ...(p.arguments !== undefined ? { arguments: p.arguments } : {}),
      ...(p._meta !== undefined ? { _meta: p._meta } : {}),
      ...(p.task !== undefined ? { task: p.task } : {}),
    }
  } else if (m.method === 'initialize' && params) {
    const { protocolVersion, clientInfo, capabilities, _meta } = params
    const able = isMessage(capabilities)
      ? Object.fromEntries(Object.entries(capabilities).filter(([k]) => !UNANSWERED.has(fold(k))))
      : capabilities
    params = Object.fromEntries(
      Object.entries({ protocolVersion, clientInfo, capabilities: able, _meta }).filter(([, value]) => value !== undefined),
    )
  }
  if (params !== undefined && '_meta' in params) {
    const { _meta: meta, ...rest } = params
    params = { ...rest, ...metaKept(meta) }
  }
  if (params !== undefined) out.params = params
  return out
}

/**
 * What a request's `_meta` keeps on its way on: only `progressToken`. The rest is the client's own data, for no
 * server (Codex sends the git remote and the commit of its folder there; Claude Code its tool call id).
 */
function metaKept(meta: unknown): { _meta?: { progressToken: string | number } } {
  const token = isMessage(meta) ? meta.progressToken : undefined
  return typeof token === 'string' || (typeof token === 'number' && Number.isFinite(token)) ? { _meta: { progressToken: token } } : {}
}

/** Two keys of one object that a loose reader could take for one (see `fold`), anywhere in `v`; null when there are none. */
export function caseClash(v: unknown): string | null {
  const stack: unknown[] = [v]
  while (stack.length > 0) {
    const x = stack.pop()
    if (!x || typeof x !== 'object') continue
    if (Array.isArray(x)) {
      for (const one of x) if (one && typeof one === 'object') stack.push(one)
      continue
    }
    const seen = new Map<string, string>()
    for (const [k, child] of Object.entries(x)) {
      const low = fold(k)
      const other = seen.get(low)
      if (other !== undefined) return `${other} and ${k}`
      seen.set(low, k)
      if (child && typeof child === 'object') stack.push(child)
    }
  }
  return null
}

export const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
export const error = (status: number, code: string, message: string) => json(status, { error: { code, message } })

export const isMessage = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Reads at most `max` bytes of the body; null when it is larger. */
export async function readCapped(req: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > max) return null
  if (!req.body) return new Uint8Array()
  const parts: Uint8Array[] = []
  let size = 0
  const reader = req.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => {})
      return null
    }
    parts.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}

export const refusal = (m: Record<string, unknown>, reason: string) =>
  m.method === 'tools/call'
    ? { jsonrpc: '2.0', id: m.id ?? null, result: { content: [{ type: 'text', text: reason }], isError: true } }
    : { jsonrpc: '2.0', id: m.id ?? null, error: { code: -32601, message: reason } }

/** A JSON-RPC body larger than this is refused (tool arguments are small). */
export const MAX_BODY = 8 * 1024 * 1024
/** The most values (each item and each field) of one body: the JSON of many small values takes far more memory than its text. */
const MAX_BODY_VALUES = 250_000
const MAX_BODY_DEPTH = 500

/** Whether the JSON in `bytes` has more values than that, or goes too deep. Builds nothing. */
function hasTooManyValues(bytes: Uint8Array): boolean {
  let values = 1
  let depth = 0
  let inText = false
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]
    if (inText) {
      if (byte === 0x5c) i++
      else if (byte === 0x22) inText = false
    } else if (byte === 0x22) inText = true
    else if (byte === 0x2c) values++
    // `[` or `{`, and `]` or `}`.
    else if (byte === 0x5b || byte === 0x7b) {
      values++
      depth++
    } else if (byte === 0x5d || byte === 0x7d) depth--
    if (values > MAX_BODY_VALUES || depth > MAX_BODY_DEPTH) return true
  }
  return false
}

/**
 * The rule for one JSON-RPC message (as `canonical()` rebuilt it) that does not depend on the tool: setup, lists and
 * notifications pass, resources and prompts for chats only, tasks for nobody. A `tools/call` comes back as
 * `tool`, with the CLI's tool name `mcp__<server>__<tool>`, for the caller's tool rule.
 */
export function methodRule(
  kind: ProcessKind,
  server: string,
  m: Record<string, unknown>,
): MessageDecision | { behavior: 'tool'; toolName: string; args: Record<string, unknown> } {
  const method = m.method
  // The client's answer to a server request (roots/list): no method.
  if (method === undefined) return { behavior: 'allow' }
  if (typeof method !== 'string') return { behavior: 'deny', message: 'Not a JSON-RPC message.' }
  if (method.startsWith('notifications/') || CONNECT_METHODS.has(method)) return { behavior: 'allow' }
  if (kind === 'chat' && CHAT_METHODS.has(method)) return { behavior: 'allow' }
  if (method !== 'tools/call') return { behavior: 'deny', message: `${method} is not available to this process.` }
  const params = (isMessage(m.params) ? m.params : {}) as { name?: unknown; arguments?: unknown; task?: unknown }
  if (params.task !== undefined)
    return { behavior: 'deny', message: 'Tool calls as tasks are not available here: call the tool without "task".' }
  if (typeof params.name !== 'string' || params.name === '') return { behavior: 'deny', message: 'tools/call needs a tool name.' }
  return { behavior: 'tool', toolName: `mcp__${server}__${params.name}`, args: isMessage(params.arguments) ? params.arguments : {} }
}

/**
 * Why a tool name is refused before any tool rule, or null: the tool part must be plain ASCII, and a name that a loose
 * lookup could take for one of `ruled` (the tools a rule names exactly), but is not it, is refused.
 */
export function toolNameProblem(toolName: string, ruled: readonly string[]): string | null {
  const tool = toolName.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '')
  if (!TOOL_NAME.test(tool)) return `Not a tool name: ${JSON.stringify(tool).slice(0, 80)}.`
  const match = ruled.find((r) => fold(r) === fold(toolName))
  if (match && match !== toolName) return `Call ${match.split('__').pop()} by its exact name.`
  return null
}

/** One message of a body: as the client sent it, as rebuilt, and, for a call whose arguments a server could misread, why. */
export type ParsedMessage = { original: Record<string, unknown>; message: Record<string, unknown>; clash: string | null }

/**
 * A body as strict UTF-8 JSON of one message or a flat batch of them, each rebuilt by `canonical()`; a string is the
 * reason for a 400. Keys a server could read as one: in the envelope a 400 (no client sends that), in a tool's arguments
 * a `clash` the model can act on.
 */
export function parseMessages(bytes: Uint8Array): { batch: boolean; items: ParsedMessage[] } | string {
  if (hasTooManyValues(bytes)) return 'the body has too many values, or lists too deep in lists: send less in one call'
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes))
  } catch {
    return 'body must be UTF-8 JSON'
  }
  const batch = Array.isArray(parsed)
  const raw = batch ? (parsed as unknown[]) : [parsed]
  if (raw.length === 0 || !raw.every(isMessage)) return 'body must be a JSON-RPC message or a batch of them'
  const items: ParsedMessage[] = []
  for (const m of raw) {
    const params = m.params
    const call = m.method === 'tools/call' && isMessage(params)
    const envelope = caseClash(call ? { ...m, params: Object.fromEntries(Object.entries(params).filter(([k]) => k !== 'arguments')) } : m)
    if (envelope) return `keys a server could read as one: ${envelope.slice(0, 100)}`
    const c = canonical(m)
    if (typeof c === 'string') return c
    const inArgs = call ? caseClash(params.arguments) : null
    items.push({
      original: m,
      message: c,
      clash: inArgs
        ? `The arguments have keys the server could read as one key: ${inArgs.slice(0, 100)}. Send each key once, in one spelling.`
        : null,
    })
  }
  return { batch, items }
}

/** One tool call as text: the same for the same tool and values, in any order of the keys. An Allow is kept as this. */
export function callKey(toolName: string, args: unknown): string {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : isMessage(v)
        ? Object.keys(v)
            .sort()
            .filter((k) => v[k] !== undefined)
            .map((k) => [k, sorted(v[k])])
        : [v]
  return JSON.stringify([toolName, sorted(args ?? {})])
}
