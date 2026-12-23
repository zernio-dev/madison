// JSON-RPC with one `codex app-server` process: one JSON message per line on stdin and stdout.
// Requests from Madison get answers; notifications go to the listeners; requests from Codex (a question to the person,
// an approval) go to `onServerRequest`, whose answer, or error, goes back.

import { spawn } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'

export type RpcMessage = { method: string; params: any }
type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }

/** The pipes of the app-server process, and how to stop it. A test gives a fake. */
export type RpcChild = {
  stdin: Writable
  stdout: Readable
  stderr?: Readable | null
  kill(signal?: NodeJS.Signals): void
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
}

export class RpcError extends Error {
  readonly method: string
  readonly code: number | null
  constructor(method: string, code: number | null, message: string) {
    super(`${method}: ${message}`)
    this.method = method
    this.code = code
  }
}

const REQUEST_TIMEOUT_MS = 120_000
const STDERR_KEEP = 20
/** The longest line that is kept, as for the Gemini CLI. */
const LINE_MAX = 16 * 1024 * 1024

export class CodexRpc {
  private next = 1
  private pending = new Map<number, Pending>()
  private listeners = new Set<(n: RpcMessage) => void>()
  private buffer = ''
  /** The last lines Codex wrote to stderr, for the log when it stops. */
  readonly stderr: string[] = []
  /** Settles when the process ends; every pending request then fails. */
  readonly exited: Promise<{ code: number | null; signal: string | null }>
  closed = false
  onServerRequest: (method: string, params: any) => Promise<unknown> = async (method) => {
    throw new RpcError(method, -32601, 'not handled')
  }

  private child: RpcChild
  private readonly lineMax: number
  private dropping = false

  private readonly log: (line: string) => void

  constructor(child: RpcChild, { lineMax = LINE_MAX, log = () => {} }: { lineMax?: number; log?: (line: string) => void } = {}) {
    this.child = child
    this.lineMax = lineMax
    this.log = log
    child.stdout.setEncoding?.('utf8')
    child.stdout.on('data', (chunk: string | Buffer) => this.onData(String(chunk)))
    child.stderr?.on('data', (chunk: string | Buffer) => {
      this.stderr.push(String(chunk).slice(0, 500))
      if (this.stderr.length > STDERR_KEEP) this.stderr.shift()
    })
    // A write to a process that just ended: the exit below fails the request.
    child.stdin.on('error', () => {})
    this.exited = new Promise((resolve) => {
      child.once('exit', (code, signal) => {
        this.closed = true
        for (const [id, p] of this.pending) {
          clearTimeout(p.timer)
          p.reject(new RpcError('exit', null, `codex app-server ended (${signal ?? code})`))
          this.pending.delete(id)
        }
        resolve({ code, signal })
      })
    })
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    let i: number
    while ((i = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, i).trim()
      this.buffer = this.buffer.slice(i + 1)
      if (this.dropping) this.dropping = false
      else if (line) this.onLine(line)
    }
    if (!this.dropping && this.buffer.length > this.lineMax) this.dropLine()
    if (this.dropping) this.buffer = ''
  }

  /** A line over the limit is dropped, not the process: it serves every chat. A reply in it fails its request. */
  private dropLine(): void {
    this.dropping = true
    this.log(`codex: dropped a line over ${this.lineMax} characters`)
    const id = Number(/^\s*\{(?:"jsonrpc":"2\.0",)?"id":(\d+),"(?:result|error)"/.exec(this.buffer.slice(0, 64))?.[1])
    const p = this.pending.get(id)
    if (!p) return
    this.pending.delete(id)
    clearTimeout(p.timer)
    p.reject(new RpcError('request', null, `the reply was over ${this.lineMax} characters`))
  }

  private onLine(line: string): void {
    let msg: any
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (!msg || typeof msg !== 'object') return
    const hasId = typeof msg.id === 'number' || typeof msg.id === 'string'
    if (hasId && typeof msg.method === 'string') {
      const id = msg.id
      this.onServerRequest(msg.method, msg.params).then(
        (result) => this.write({ id, result: result ?? {} }),
        (err: Error) =>
          this.write({ id, error: { code: err instanceof RpcError && err.code !== null ? err.code : -32000, message: err.message } }),
      )
      return
    }
    if (hasId) {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.error) p.reject(new RpcError(String(msg.method ?? 'request'), msg.error.code ?? null, String(msg.error.message ?? 'error')))
      else p.resolve(msg.result)
      return
    }
    if (typeof msg.method === 'string') {
      const n = { method: msg.method, params: msg.params ?? {} }
      for (const l of this.listeners) l(n)
    }
  }

  private write(msg: unknown): void {
    if (this.closed) return
    this.child.stdin.write(`${JSON.stringify(msg)}\n`)
  }

  request<T = any>(method: string, params: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    if (this.closed) return Promise.reject(new RpcError(method, null, 'codex app-server is not running'))
    const id = this.next++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new RpcError(method, null, 'no answer in time'))
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, {
        resolve,
        reject: (e) => reject(e instanceof RpcError ? new RpcError(method, e.code, e.message.replace(/^[^:]*: /, '')) : e),
        timer,
      })
      this.write({ id, method, params })
    })
  }

  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params })
  }

  /** Calls `listener` for each notification until the returned function is called. */
  listen(listener: (n: RpcMessage) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  kill(): void {
    if (!this.closed) this.child.kill('SIGTERM')
  }
}

/** Starts `codex app-server` and does the handshake. */
export async function startCodexRpc(opts: {
  bin: string
  env: NodeJS.ProcessEnv
  cwd: string
  clientVersion: string
  log?: (line: string) => void
}): Promise<CodexRpc> {
  const child = spawn(opts.bin, ['app-server'], { env: opts.env, cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] })
  const rpc = new CodexRpc(child, { log: opts.log })
  const failed = new Promise<never>((_, reject) => child.once('error', (err) => reject(err)))
  failed.catch(() => {})
  try {
    await Promise.race([
      rpc.request('initialize', {
        clientInfo: { name: 'madison', title: 'Madison', version: opts.clientVersion },
        capabilities: null,
      }),
      failed,
    ])
  } catch (err) {
    // An app-server that does not answer the handshake is not left running: the next start makes a new one.
    rpc.kill()
    throw err
  }
  rpc.notify('initialized')
  return rpc
}
