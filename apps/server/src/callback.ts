import { storableJson } from '@madison/chat-tools'
import type { Store } from './store.ts'
import type { PersistedEvent } from './types.ts'

type Target = { baseUrl: string; token: string | null }

export type CallbackOptions = {
  baseUrl: string | null
  token: string | null
  /** Other apps a session can name at creation (`callback_app`); a session without one uses `baseUrl`. */
  apps?: Record<string, Target>
  fetchImpl?: typeof fetch
  /** Sleep used between retries; injectable for tests. */
  sleep?: (ms: number) => Promise<void>
  batchSize?: number
  /** Serialized size a batch stays under, unless its first event alone is larger. */
  maxBatchBytes?: number
  log?: (msg: string) => void
}

const MAX_BACKOFF_MS = 60_000
// A web host can refuse a request body over 4.5 MB with a 413, so batches stay well under it.
const MAX_BATCH_BYTES = 2_000_000
export const backoffMs = (attempt: number): number => Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(attempt, 10))

/**
 * Pushes persisted events to the app, one request in flight per session, in seq order.
 * The app's ackSeq is the cursor: after every answer we resume from ackSeq + 1.
 */
export class CallbackSender {
  private store: Store
  private opts: CallbackOptions
  private running = new Map<string, Promise<void>>()
  private stopped = false

  constructor(store: Store, opts: CallbackOptions) {
    this.store = store
    this.opts = opts
  }

  get enabled(): boolean {
    return !!this.opts.baseUrl || Object.keys(this.opts.apps ?? {}).length > 0
  }

  /**
   * Where the session's events go: its own app, or the default one. Null when that app is not configured (its env
   * was removed after the session was created): the backlog then waits, unacked, and is sent after a restart that
   * configures the app again.
   */
  private targetOf(sessionId: string): Target | null {
    return this.targetOfApp(this.store.getCallbackApp(sessionId))
  }

  private targetOfApp(app: string | null): Target | null {
    if (app === null) return this.opts.baseUrl ? { baseUrl: this.opts.baseUrl, token: this.opts.token } : null
    return Object.hasOwn(this.opts.apps ?? {}, app) ? this.opts.apps![app]! : null
  }

  start(): void {
    if (!this.enabled) return
    this.store.onPersisted((ev) => this.notify(ev.sessionId))
    for (const id of this.store.sessionsWithBacklog()) this.notify(id)
    for (const id of this.store.jobsAwaitingCallback()) void this.notifyJob(id)
  }

  stop(): void {
    this.stopped = true
  }

  /** Ensures a drain loop is running for the session. */
  notify(sessionId: string): Promise<void> {
    if (!this.enabled || this.stopped) return Promise.resolve()
    let p = this.running.get(sessionId)
    if (!p) {
      // Only other apps are configured: a session of the default app has nowhere to go, as before callback apps.
      if (!this.opts.baseUrl && this.store.getCallbackApp(sessionId) === null) return Promise.resolve()
      p = this.drain(sessionId).finally(() => this.running.delete(sessionId))
      this.running.set(sessionId, p)
    }
    return p
  }

  private headers(token: string | null = this.opts.token): Record<string, string> {
    return { 'content-type': 'application/json', authorization: `Bearer ${token ?? ''}` }
  }

  /** The first `limit` events after the cursor, cut at `maxBatchBytes`; never empty while a backlog exists. */
  private nextBatch(sessionId: string, acked: number, limit: number): PersistedEvent[] {
    const maxBytes = this.opts.maxBatchBytes ?? MAX_BATCH_BYTES
    const batch: PersistedEvent[] = []
    let bytes = 0
    for (const event of this.store.eventsAfter(sessionId, acked, limit)) {
      bytes += JSON.stringify(event).length
      if (batch.length > 0 && bytes > maxBytes) break
      batch.push(event)
    }
    return batch
  }

  private async drain(sessionId: string): Promise<void> {
    const fetchImpl = this.opts.fetchImpl ?? fetch
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms).unref()))
    const batchSize = this.opts.batchSize ?? 100
    let limit = batchSize
    let attempt = 0
    const target = this.targetOf(sessionId)
    if (!target) {
      this.opts.log?.(
        `callback: session ${sessionId} names callback app ${this.store.getCallbackApp(sessionId) ?? '(default)'}, which is not configured; backlog kept`,
      )
      return
    }
    while (!this.stopped) {
      const acked = this.store.getAckedSeq(sessionId)
      const events = this.nextBatch(sessionId, acked, limit)
      if (events.length === 0) return
      let failure: string | null = null
      try {
        const res = await fetchImpl(`${target.baseUrl}/api/internal/madison/agent-events`, {
          method: 'POST',
          headers: this.headers(target.token),
          // One sign that the app cannot store would stop this chat's record for good: the app would refuse the same batch without end.
          body: storableJson({ sessionId, events }),
          signal: AbortSignal.timeout(30_000),
        })
        if (res.status === 404) {
          // The app does not know this session: drop the backlog.
          const last = this.store.getSession(sessionId)?.lastSeq ?? acked
          this.store.setAckedSeq(sessionId, last)
          this.opts.log?.(`callback: session ${sessionId} unknown to the app, dropped backlog up to ${last}`)
          attempt = 0
          continue
        }
        if (res.status === 413 && events.length > 1) {
          limit = Math.max(1, Math.floor(events.length / 2))
          this.opts.log?.(`callback: session ${sessionId} batch of ${events.length} too large, retrying with ${limit}`)
          continue
        }
        if (res.ok) {
          limit = batchSize
          const body = (await res.json().catch(() => null)) as { ackSeq?: unknown } | null
          const ackSeq = body?.ackSeq
          if (typeof ackSeq === 'number' && Number.isInteger(ackSeq) && ackSeq >= 0) {
            const last = events[events.length - 1]!.seq
            this.store.setAckedSeq(sessionId, Math.min(ackSeq, last))
            if (ackSeq > acked) {
              attempt = 0
              continue
            }
            failure = `ackSeq ${ackSeq} did not advance past ${acked}`
          } else {
            failure = 'response had no numeric ackSeq'
          }
        } else {
          failure = `HTTP ${res.status}`
        }
      } catch (err) {
        failure = (err as Error).message
      }
      this.opts.log?.(`callback: session ${sessionId} retry ${attempt + 1}: ${failure}`)
      await sleep(backoffMs(attempt++))
    }
  }

  /**
   * Tells the job's own app (`POST /jobs` `app`), or the default one, that the job finished. Body is the job id only; the
   * app re-reads the job itself. A job whose app is no longer configured stays undelivered.
   */
  async notifyJob(jobId: string): Promise<void> {
    if (!this.enabled) return
    const app = this.store.getJobCallbackApp(jobId)
    const target = this.targetOfApp(app)
    if (!target) {
      this.opts.log?.(`callback: job ${jobId} names callback app ${app ?? '(default)'}, which is not configured; not sent`)
      return
    }
    const fetchImpl = this.opts.fetchImpl ?? fetch
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms).unref()))
    for (let attempt = 0; attempt < 20 && !this.stopped; attempt++) {
      let failure: string
      try {
        const res = await fetchImpl(`${target.baseUrl}/api/internal/madison/agent-result`, {
          method: 'POST',
          headers: this.headers(target.token),
          body: JSON.stringify({ jobId }),
          signal: AbortSignal.timeout(30_000),
        })
        if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429)) {
          // 2xx: delivered. Other 4xx: the app rejected it for good; retrying will not help.
          if (!res.ok) this.opts.log?.(`callback: job ${jobId} rejected with HTTP ${res.status}, not retrying`)
          this.store.markJobCallbackDone(jobId)
          return
        }
        failure = `HTTP ${res.status}`
      } catch (err) {
        failure = (err as Error).message
      }
      this.opts.log?.(`callback: job ${jobId} retry ${attempt + 1}: ${failure}`)
      await sleep(backoffMs(attempt))
    }
  }
}
