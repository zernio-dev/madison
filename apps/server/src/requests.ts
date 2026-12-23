import type { RequestReply } from './types.ts'

export type CancelReason = 'interrupted' | 'aborted' | 'closed' | 'expired'

export type Resolution = { type: 'reply'; reply: RequestReply } | { type: 'cancelled'; reason: CancelReason }

type Pending = { sessionId: string; at: number; resolve: (r: Resolution) => void; detach: () => void }

/** How long a card waits for a person, as in the cloud: its turn holds one of the few places for agents. */
export const CARD_MS = 24 * 60 * 60 * 1000

/** How long a card keeps its place while another chat or a job waits for one (agent.ts makeRoom). */
export const CARD_KEEPS_PLACE_MS = 30 * 60 * 1000

export type SettledHook = (sessionId: string, requestId: string, resolution: Resolution) => void

/**
 * In-memory registry of requests a turn is blocked on. `open` returns a promise that settles
 * exactly once: with the user's reply, or with a cancellation (interrupt, SDK abort, close, no reply in `cardMs`).
 * `onSettled` runs synchronously at the moment of settling, before the awaiting turn continues,
 * so the caller can log the resolution in a deterministic order.
 */
export class RequestRegistry {
  private pending = new Map<string, Pending>()
  private onSettled: SettledHook | undefined
  private readonly cardMs: number

  constructor(onSettled?: SettledHook, cardMs = CARD_MS) {
    this.onSettled = onSettled
    this.cardMs = cardMs
  }

  open(sessionId: string, requestId: string, signal?: AbortSignal): Promise<Resolution> {
    if (this.pending.has(requestId)) throw new Error(`request ${requestId} is already open`)
    return new Promise<Resolution>((resolve) => {
      const onAbort = () => this.settle(requestId, { type: 'cancelled', reason: 'aborted' })
      const timer = setTimeout(() => this.settle(requestId, { type: 'cancelled', reason: 'expired' }), this.cardMs)
      timer.unref()
      this.pending.set(requestId, {
        sessionId,
        at: Date.now(),
        resolve,
        detach: () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
        },
      })
      if (signal?.aborted) onAbort()
      else signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  /** Delivers a user reply. False when the request is not open (unknown or already settled). */
  reply(requestId: string, reply: RequestReply): boolean {
    return this.settle(requestId, { type: 'reply', reply })
  }

  /** Cancels every open request of a session. Returns the cancelled request ids. */
  cancelAll(sessionId: string, reason: CancelReason): string[] {
    const ids = [...this.pending].filter(([, p]) => p.sessionId === sessionId).map(([id]) => id)
    for (const id of ids) this.settle(id, { type: 'cancelled', reason })
    return ids
  }

  isOpen(requestId: string): boolean {
    return this.pending.has(requestId)
  }

  openCount(sessionId: string): number {
    let n = 0
    for (const p of this.pending.values()) if (p.sessionId === sessionId) n++
    return n
  }

  /** Since when a session only waits for its open cards: the time of the newest one. Null when it has none. */
  waitingSince(sessionId: string): number | null {
    const times = [...this.pending.values()].filter((p) => p.sessionId === sessionId).map((p) => p.at)
    return times.length > 0 ? Math.max(...times) : null
  }

  private settle(requestId: string, resolution: Resolution): boolean {
    const p = this.pending.get(requestId)
    if (!p) return false
    this.pending.delete(requestId)
    p.detach()
    this.onSettled?.(p.sessionId, requestId, resolution)
    p.resolve(resolution)
    return true
  }
}
