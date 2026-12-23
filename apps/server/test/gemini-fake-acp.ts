// A fake `gemini --acp` for tests (ZERNIO-4972): it speaks ACP on in-memory stdio, given to GeminiHost as its spawn.
// Each prompt runs the script the test set for it; what the client sent is kept for the checks.

import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { AcpSpawn } from '../src/runtime/gemini-acp.ts'
import { GEMINI_CLI_VERSION } from '../src/runtime/gemini-config.ts'

/**
 * One step of a prompt: an update to send, a wait for the client's cancel, work of the test (a tool call through the MCP
 * servers the session got, as the CLI makes it), or the prompt's end.
 */
export type FakeStep =
  | { update: Record<string, unknown> }
  | { run: () => Promise<void> }
  | { waitForCancel: true }
  | {
      end: {
        stopReason: string
        usage?: { inputTokens: number; outputTokens: number }
      }
    }
  | { error: { code: number; message: string } }

type Msg = {
  jsonrpc: '2.0'
  id?: number
  method?: string
  params?: any
  result?: unknown
  error?: unknown
}

export class FakeAcpAgent {
  received: Msg[] = []
  spawned: {
    command: string
    args: string[]
    env: Record<string, string>
    cwd: string
  }[] = []
  /** The script of the next prompts, in order. */
  prompts: FakeStep[][] = []
  /** What session/new and session/load answer: an error, or nothing for a new session. */
  newSessionError: { code: number; message: string; data?: unknown } | null = null
  /** The updates session/load sends before it answers (the history it replays). */
  replay: Record<string, unknown>[] = []
  /** What session/load answers, when not newSessionError. */
  loadError: { code: number; message: string; data?: unknown } | null = null
  /** Runs while authenticate is answered, before its answer. */
  onAuthenticate: (() => void) | null = null
  /** The version initialize reports. */
  version = GEMINI_CLI_VERSION
  private out: PassThrough | null = null
  private child: (EventEmitter & { kill: () => boolean }) | null = null
  /** How long the process takes to end after SIGTERM: a real CLI can still write meanwhile. */
  exitAfterKillMs = 0
  private sessions = 0
  private cancel: (() => void) | null = null

  spawn: AcpSpawn = (command, args, opts) => {
    this.spawned.push({ command, args, ...opts })
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    this.out = stdout
    const child = Object.assign(new EventEmitter(), {
      stdin,
      stdout,
      stderr,
      kill: () => {
        if (this.exitAfterKillMs > 0) setTimeout(() => child.emit('exit', null, 'SIGTERM'), this.exitAfterKillMs)
        else queueMicrotask(() => child.emit('exit', null, 'SIGTERM'))
        return true
      },
    })
    this.child = child
    let buf = ''
    stdin.setEncoding('utf8')
    stdin.on('data', (chunk: string) => {
      buf += chunk
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        if (line.trim()) void this.handle(JSON.parse(line) as Msg)
      }
    })
    return child as unknown as ChildProcessWithoutNullStreams
  }

  /** The process dies, as a crash would. */
  crash(): void {
    this.child?.emit('exit', 1, null)
  }

  /** A raw line on the agent's stdout. */
  raw(line: string): void {
    this.out?.write(line)
  }

  /** A request of the agent to the client (a permission request), answered or not. */
  ask(method: string, params: unknown): void {
    this.send({
      jsonrpc: '2.0',
      id: 9000 + this.received.length,
      method,
      params,
    })
  }

  private send(m: Msg): void {
    this.out?.write(`${JSON.stringify(m)}\n`)
  }

  private update(sessionId: string, update: Record<string, unknown>): void {
    this.send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId, update },
    })
  }

  private async handle(m: Msg): Promise<void> {
    this.received.push(m)
    const reply = (result: unknown) => this.send({ jsonrpc: '2.0', id: m.id, result })
    const fail = (error: { code: number; message: string; data?: unknown }) => this.send({ jsonrpc: '2.0', id: m.id, error })
    switch (m.method) {
      case 'initialize':
        return reply({
          protocolVersion: 1,
          agentInfo: { name: 'gemini-cli', version: this.version },
          agentCapabilities: { loadSession: true },
        })
      case 'session/new':
        if (this.newSessionError) return fail(this.newSessionError)
        return reply({
          sessionId: `sess-${++this.sessions}`,
          models: { currentModelId: 'gemini-fake' },
        })
      case 'session/load':
        if (this.newSessionError) return fail(this.newSessionError)
        if (this.loadError) return fail(this.loadError)
        for (const u of this.replay) this.update(m.params.sessionId, u)
        return reply({})
      case 'authenticate':
        this.onAuthenticate?.()
        await new Promise((r) => setImmediate(r))
        return reply({})
      case 'session/close':
        return reply({})
      case 'session/cancel':
        this.cancel?.()
        return
      case 'session/prompt': {
        const steps = this.prompts.shift() ?? [{ end: { stopReason: 'end_turn' } }]
        for (const step of steps) {
          if ('update' in step) this.update(m.params.sessionId, step.update)
          else if ('run' in step) await step.run()
          else if ('waitForCancel' in step) {
            await new Promise<void>((resolve) => (this.cancel = resolve))
            this.cancel = null
            return reply({ stopReason: 'cancelled' })
          } else if ('end' in step) return reply(step.end)
          else return fail(step.error)
          await new Promise((r) => setImmediate(r))
        }
        return reply({ stopReason: 'end_turn' })
      }
      default:
        if (m.id !== undefined && m.method) return fail({ code: -32601, message: `no ${m.method}` })
    }
  }
}

export const text = (t: string) => ({
  update: {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: t },
  },
})
export const toolCall = (id: string, title: string) => ({
  update: {
    sessionUpdate: 'tool_call',
    toolCallId: id,
    status: 'in_progress',
    title,
    content: [],
    kind: 'other',
  },
})
export const toolDone = (id: string, result: string, failed = false) => ({
  update: {
    sessionUpdate: 'tool_call_update',
    toolCallId: id,
    status: failed ? 'failed' : 'completed',
    content: [{ type: 'content', content: { type: 'text', text: result } }],
  },
})
