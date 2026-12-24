// One Gemini CLI process in ACP mode (`gemini --acp`, the Agent Client Protocol: JSON-RPC 2.0, one message per line
// on stdio) for many sessions. Madison is the ACP client: it offers no file system and no terminal, and
// refuses every permission request (with Madison's settings the CLI sends none: the MCP proxy is the guard).

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

/** A JSON-RPC error the agent sent: `code` and `message` as sent. */
class AcpError extends Error {
  readonly code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

export type SessionUpdate = { sessionUpdate: string; [key: string]: unknown }

export type AcpSpawn = (
  command: string,
  args: string[],
  opts: { env: Record<string, string>; cwd: string },
) => ChildProcessWithoutNullStreams

const LINE_MAX = 16 * 1024 * 1024

/**
 * The connection to one `gemini --acp` process. `onUpdate` gets each session's updates in order; `onExit` runs once,
 * when the process ends or cannot start.
 */
export class AcpConnection {
  private proc: ChildProcessWithoutNullStreams
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private listeners = new Map<string, (update: SessionUpdate) => void>()
  private exitListeners: ((reason: string) => void)[] = []
  /** Settles when the process has really ended (its 'exit' or 'error'), also after close(): then it writes nothing more. */
  readonly exited: Promise<void>
  private ended: string | null = null
  readonly ready: Promise<{ agentInfo?: { version?: string } }>

  constructor(
    command: string,
    args: string[],
    opts: {
      env: Record<string, string>
      cwd: string
      log: (msg: string) => void
      spawn?: AcpSpawn
      /** Tests: a smaller line limit. */
      lineMax?: number
    },
  ) {
    const lineMax = opts.lineMax ?? LINE_MAX
    const start: AcpSpawn = opts.spawn ?? ((c, a, o) => spawn(c, a, { ...o, stdio: ['pipe', 'pipe', 'pipe'] }))
    this.proc = start(command, [...args, '--acp'], {
      env: opts.env,
      cwd: opts.cwd,
    })
    let buf = ''
    // A line over the limit is dropped, not the process: it serves every chat. A reply in it fails its request.
    let dropping = false
    this.proc.stdout.setEncoding('utf8')
    this.proc.stdout.on('data', (chunk: string) => {
      buf += chunk
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (dropping) dropping = false
        else if (line) this.onLine(line, opts.log)
      }
      if (!dropping && buf.length > lineMax) {
        dropping = true
        opts.log(`gemini: dropped a line over ${lineMax} bytes`)
        // A reply only: a request of the agent has an id of its own counter.
        const id = /^\s*\{"jsonrpc":"2\.0","id":(\d+),"(?:result|error)"/.exec(buf.slice(0, 64))?.[1]
        const p = id === undefined ? undefined : this.pending.get(Number(id))
        if (p) {
          this.pending.delete(Number(id))
          p.reject(new Error(`the Gemini CLI's reply was over ${lineMax} bytes`))
        }
      }
      if (dropping) buf = ''
    })
    this.proc.stderr.setEncoding('utf8')
    this.proc.stderr.on('data', (chunk: string) => {
      for (const line of chunk.split('\n')) if (line.trim()) opts.log(`gemini: ${line.slice(0, 500)}`)
    })
    this.exited = new Promise((resolve) => {
      // 'error' also comes for a failed kill of a process that still runs: only one that never started has ended.
      this.proc.on('error', () => {
        if (this.proc.pid === undefined) resolve()
      })
      this.proc.on('exit', () => resolve())
    })
    this.proc.on('error', (err) => this.end(`the Gemini CLI did not start: ${err.message}`))
    this.proc.on('exit', (code, signal) => this.end(`the Gemini CLI ended (${signal ?? `exit ${code}`})`))
    this.proc.stdin.on('error', () => {})
    this.ready = this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
    }) as Promise<{ agentInfo?: { version?: string } }>
    this.ready.catch(() => {})
  }

  get closed(): boolean {
    return this.ended !== null
  }

  private onLine(line: string, log: (msg: string) => void): void {
    let msg: {
      id?: number | string
      method?: string
      params?: any
      result?: unknown
      error?: {
        code?: number
        message?: string
        data?: {
          details?: unknown
          error?: {
            message?: unknown
            code?: unknown
            status?: unknown
            details?: { reason?: unknown; violations?: ({ quotaId?: unknown } | null)[] }[]
          }
        }
      }
    }
    try {
      msg = JSON.parse(line)
    } catch {
      return log(`gemini: not JSON on stdout: ${line.slice(0, 200)}`)
    }
    if (msg.method && msg.id !== undefined) {
      // A request of the agent: Madison grants nothing it asks for.
      if (msg.method === 'session/request_permission') {
        log(`gemini: refused a permission request in session ${String(msg.params?.sessionId)}`)
        return this.write({
          jsonrpc: '2.0',
          id: msg.id,
          result: { outcome: { outcome: 'cancelled' } },
        })
      }
      return this.write({
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: -32601,
          message: `Madison does not offer ${msg.method}`,
        },
      })
    }
    if (msg.method) {
      if (msg.method === 'session/update' && typeof msg.params?.sessionId === 'string' && msg.params.update)
        this.listeners.get(msg.params.sessionId)?.(msg.params.update)
      return
    }
    if (typeof msg.id !== 'number') return
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    if (msg.error) {
      // The CLI sends most of its errors as "Internal error", with its own text in data.details; a text that was JSON
      // (a Gemini API error) is there parsed.
      // Its code, status and reasons stay with the message: they tell a refused key (isGeminiLoginError). So do the names of the limits
      // that it reached: they tell the limit of a day from too many calls at once.
      const data = msg.error.data
      const api = data?.error
      const reasons = Array.isArray(api?.details) ? api.details.map((d) => d?.reason).filter((r) => typeof r === 'string') : []
      const limits = (Array.isArray(api?.details) ? api.details : [])
        .flatMap((d) => (Array.isArray(d?.violations) ? d.violations : []))
        .map((violation) => violation?.quotaId)
        .filter((name) => typeof name === 'string' && /^[\w-]{1,120}$/.test(name))
      const details =
        typeof data?.details === 'string'
          ? data.details
          : typeof api?.message === 'string'
            ? `${api.message} ${JSON.stringify({ code: api.code, status: api.status, reasons, ...(limits.length > 0 ? { limits } : {}) })}`
            : data && Object.keys(data).length > 0
              ? JSON.stringify(data)
              : ''
      const message = String(msg.error.message ?? 'agent error')
      const text = details ? `${message}: ${details}` : message
      p.reject(new AcpError(Number(msg.error.code ?? -32603), text.slice(0, 4000)))
    } else p.resolve(msg.result)
  }

  private write(msg: unknown): void {
    if (this.ended) return
    this.proc.stdin.write(`${JSON.stringify(msg)}\n`)
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.ended) return Promise.reject(new Error(this.ended))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params })
  }

  /** The updates of one session go to `listener` until `off()`. */
  listen(sessionId: string, listener: (update: SessionUpdate) => void): () => void {
    this.listeners.set(sessionId, listener)
    return () => {
      if (this.listeners.get(sessionId) === listener) this.listeners.delete(sessionId)
    }
  }

  /** `listener` hears the end of the process, until `off()`. */
  onExit(listener: (reason: string) => void): () => void {
    if (this.ended) listener(this.ended)
    else this.exitListeners.push(listener)
    return () => {
      this.exitListeners = this.exitListeners.filter((l) => l !== listener)
    }
  }

  private end(reason: string): void {
    if (this.ended) return
    this.ended = reason
    for (const p of this.pending.values()) p.reject(new Error(reason))
    this.pending.clear()
    const listeners = this.exitListeners
    this.exitListeners = []
    for (const l of listeners) l(reason)
    this.proc.kill('SIGTERM')
  }

  /** Ends the process; `reason` is what its sessions' turns end with. */
  close(reason = 'closed by Madison'): void {
    this.end(reason)
  }
}
