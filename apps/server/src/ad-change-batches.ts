// The ad changes that a person confirmed with one click, sent to Zernio by the server alone. The page can close, and this process can stop: each
// step is saved before the next one. The agent service and the cloud's workspace object both use it, each with its own store and timer.
//
// One click is a batch. Its changes go in one or more calls, in the order of the batch. A call names several changes, and Zernio answers with one
// job; that job confirms them one after the other, and gives the job of each long write. A change is done only when its own job says so.

import type { AdChangeState, CallState, ConfirmedRow } from './ad-change-results.ts'
import { isJobId, mayBeDone, notTakenWords } from './ad-change-results.ts'
import type { AdChangesClient, Compared, ZernioReply } from './ad-changes.ts'
import { accountOf, CALL_SIZE, JOB_MOST_MS, pointsOf } from './ad-create-points.ts'

type Json = Record<string, unknown>
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * One change of a batch. `held`: Madison has not sent it. `given`: it is in a call whose job has not ended. `follow`: that job has ended, and the
 * change's own job (`jobId`) or its record at Zernio says how it stands.
 */
type Entry = {
  id: string
  /** The `version` of the change that the person saw. */
  seen: string
  account: string
  points: number
  step: 'held' | 'given' | 'follow'
  jobId?: string
  /** Since when it is followed. */
  since?: number
  /** Why Zernio did not take it, for when it is still staged. */
  why?: string
  /** It was not open any more when Zernio came to it, so "still staged" cannot be its end. */
  gone?: true
  /** So many times its values could not be read before its call, and when to try again. */
  unread?: number
  again?: number
  /** It ran for longer than any job of Zernio may, so it holds up its ad account no more. */
  late?: true
  end?: AdChangeState
}

/** `open`: the key was used, and no answer named the job. `taken`: the job runs. `lost`: nobody can say what came of the call. */
type Call = {
  key: string
  ids: string[]
  /** When the key was used first, and last. */
  at: number
  last: number
  tries: number
  /** No answer says that Zernio did not take the call. */
  mayBeTaken: boolean
  state: 'open' | 'taken' | 'lost' | 'ended'
  jobId?: string
  since?: number
}

type Batch = {
  id: string
  at: number
  chatId: string | null
  /** The person who confirmed. */
  by: string | null
  /** The Zernio that has the changes, in the words of the caller. */
  zernio: string | null
  /** False until the web app has written down who confirmed what. Nothing is sent before that. */
  started: boolean
  entries: Entry[]
  calls: Call[]
  /** When to look again; null when all that is left is to read how the changes end. */
  next: number | null
  /** Looks one after the other that brought nothing. */
  misses: number
}

/** Where the batches are kept, each one as a text. */
export type BatchStore = {
  /** Those of after `since`, oldest first. */
  adBatches: (since: number) => string[]
  keepAdBatch: (batch: { id: string; at: number; record: string }) => void
  dropAdBatches: (before: number) => void
}

/** Whether the person of a batch may still confirm these changes, with the Zernio connection of now. `later`: nobody could say. */
export type MayGo = (batch: Asked & { by: string | null }) => Promise<true | 'later' | { why: string }>
/** These changes of a batch, and the Zernio that has them (`zernio` of the click). */
type Asked = { chatId: string | null; ids: string[]; zernio: string | null }

type Prepared =
  /** Zernio's API v1 has no such call: the page confirms one after the other. */
  | { oneByOne: true }
  | {
      oneByOne: false
      batchId: string
      /** The changes as they were read, for the record of what the person confirmed. `waits`: it does not go with the first call. */
      accepted: { change: Json; waits: boolean }[]
      refused: { changeId: string; status: number; body: unknown }[]
    }

export type AdChangeBatches = {
  /** Compares the changes with what the person saw, and keeps those that are the same. It sends nothing. */
  prepare: (click: {
    changes: { changeId: string; seen: string }[]
    chatId?: string | null
    by?: string | null
    zernio?: string | null
  }) => Promise<Prepared>
  /** Sends a prepared batch. False when it is not there any more. Asked again, it changes nothing. */
  start: (batchId: string) => boolean
  /** Takes back those of these changes that Madison still holds: they stay staged. The answer has their ids. */
  stop: (asked: readonly BatchConfirm[]) => string[]
  /** How changes of batches stand. One that no batch has is left out. */
  results: (confirms: readonly BatchConfirm[]) => Promise<(AdChangeState & { changeId: string })[]>
  /** Whether this change is on its way: nobody may confirm or discard it a second time. */
  isOnItsWay: (changeId: string) => boolean
  /** One look at all that is due. Never throws. The caller calls it at the time that `wake` was given. */
  run: () => Promise<void>
  /** When the next look is due; null for none. */
  nextAt: () => number | null
}

export type BatchConfirm = { changeId: string; batchId?: string | null }

const SECOND = 1000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE
/** Zernio keeps a change for 30 days, and nobody asks for an older one. */
const KEPT_MS = 31 * DAY
/** The web app writes its record in seconds: a batch that did not start by then never does. */
const PREPARED_MS = 5 * MINUTE
/**
 * After a longer stop nothing goes out by itself any more: the person had time to decide again, in Zernio or in an older Madison that does not know
 * of this batch.
 */
const STOPPED_MOST_MS = 60 * MINUTE
/** Zernio knows a key for 24 hours. */
const KEY_MOST_MS = 23 * 60 * MINUTE
const LOOK_MS = 3 * SECOND
const LOOK_LONG_MS = 10 * SECOND
const HELD_MS = 20 * SECOND
/** When all is sent, how the changes end is read by itself, so that it is known when somebody looks: some at a time, for so long. */
const FOLLOW_MS = MINUTE
const FOLLOW_AT_ONCE = 10
const FOLLOW_MOST_MS = 2 * 60 * MINUTE
/** The page says for a day that a change waits (WAITS_AT_MOST in packages/core/madison/chat/confirmed-changes.ts). It goes back before that. */
const HELD_MOST_MS = 23 * 60 * MINUTE
const AGAIN_MS = 5 * SECOND
const AGAIN_MOST_MS = 5 * MINUTE
const TRIES = 10

const LOOK_AGAIN = 'Look at it, and confirm it again.'
const STILL_STAGED = `Zernio did not take it. ${LOOK_AGAIN}`
const GONE = 'It was not open any more, so Madison did not send it. Check it in Zernio.'
const NOT_STARTED = `Madison stopped before it was sent. ${LOOK_AGAIN}`
const NOT_CHECKED = `Madison could not check it, so it was not sent. ${LOOK_AGAIN}`
const TOO_LONG = `It waited too long for the ads before it, so it was not sent. ${LOOK_AGAIN}`
const AFTER_A_PROBLEM = `The changes before it had a problem, so it was not sent. ${LOOK_AGAIN}`

const ENDS: readonly string[] = ['done', 'failed', 'unknown', 'not_sent']
const isEnd = ({ state }: AdChangeState) => ENDS.includes(state)
const wait = (misses: number) => Math.min(AGAIN_MS * 2 ** misses, AGAIN_MOST_MS)

/** The words of a refusal without their first ones, which say again that it was not confirmed. */
const whyOf = ({ refusal }: { refusal: ZernioReply }): string => {
  const { error } = (isRecord(refusal.body) ? refusal.body : {}) as { error?: unknown }
  return typeof error === 'string' ? error.replace(/^Not confirmed\. /, '') : STILL_STAGED
}

export function adChangeBatches({
  store,
  client,
  mayGo = async () => true,
  wake,
  log,
  now = Date.now,
  size = CALL_SIZE,
  newId = () => crypto.randomUUID(),
  onTaken = () => {},
  isConfirming = () => false,
}: {
  store: BatchStore
  /** The client of now for these changes; null when there is no Zernio to ask, or another one than theirs. */
  client: (asked: Asked) => Promise<AdChangesClient | null>
  mayGo?: MayGo
  /** Sets the time of the next look. */
  wake: (at: number) => void
  log: (line: string) => void
  now?: () => number
  size?: typeof CALL_SIZE
  newId?: () => string
  /** Zernio confirmed this change. */
  onTaken?: (changeId: string) => void
  /** Whether a confirm of this change alone is on its way to Zernio now. */
  isConfirming?: (changeId: string) => boolean
}): AdChangeBatches {
  /** The one copy in this process, oldest first: every step changes it, and saves it at once. */
  let held: Map<string, Batch> | null = null
  const batches = (): Map<string, Batch> => {
    if (held) return held
    held = new Map()
    for (const record of store.adBatches(now() - KEPT_MS)) {
      const batch = JSON.parse(record) as Batch
      held.set(batch.id, batch)
    }
    return held
  }
  const clientOf = ({ chatId, entries, zernio }: Batch) => client({ chatId, ids: entries.map(({ id }) => id), zernio }).catch(() => null)
  const save = (batch: Batch) => store.keepAdBatch({ id: batch.id, at: batch.at, record: JSON.stringify(batch) })
  const heldIn = ({ entries }: Batch) => entries.filter(({ step, end }) => step === 'held' && !end)
  const callOf = ({ calls }: Batch) => calls.find(({ state }) => state === 'open' || state === 'taken') ?? null

  /** Nothing of the rest is sent: it is staged as before, with the reason when there is one to tell. */
  const giveBack = (entries: Entry[], reason?: string) => {
    for (const entry of entries) entry.end = { state: 'not_sent', ...(reason ? { reason } : {}) }
  }

  /** Whether an ad of a call before still has, or may have, its turn in this ad account. */
  const isRunning = ({ points, step, end, late }: Entry) => points > 0 && !end && (step === 'given' || (step === 'follow' && !late))
  const busyAccounts = () =>
    new Set(
      [...batches().values()]
        .filter(({ started }) => started)
        .flatMap(({ entries }) => entries.filter(isRunning).map((one) => one.account)),
    )

  /**
   * The next call: the held changes in their order, as many as go together. An ad account that is full, or still has ads of a call before, waits
   * with all its later changes, so that their order stays. The others go on.
   */
  const pick = (batch: Batch): Entry[] => {
    const blocked = busyAccounts()
    // An older click goes first in each of its ad accounts. For a new one also a click counts that starts in this moment.
    const isNew = !batches().has(batch.id)
    for (const other of batches().values()) {
      if (other === batch) break
      if (other.started || isNew) for (const { account } of heldIn(other)) blocked.add(account)
    }
    const points = new Map<string, number>()
    const picked: Entry[] = []
    for (const entry of heldIn(batch)) {
      if (picked.length >= size.changes) break
      if (blocked.has(entry.account)) continue
      if (entry.again && entry.again > now()) {
        blocked.add(entry.account)
        continue
      }
      const sum = (points.get(entry.account) ?? 0) + entry.points
      if (entry.points > 0 && sum > size.points && sum > entry.points) {
        blocked.add(entry.account)
        continue
      }
      points.set(entry.account, sum)
      picked.push(entry)
    }
    return picked
  }

  /** How a change stands; `read` is what Zernio just said of one that is followed. An end is kept, so that nobody asks for it again. */
  const stateOf = (batch: Batch, entry: Entry, read: AdChangeState | undefined): AdChangeState => {
    if (entry.end) return entry.end
    if (entry.step === 'held') return { state: 'waiting' }
    if (entry.step === 'given') return { state: 'in_progress' }
    if (!read) return { state: 'later' }
    const told = endOf(batch, entry, read)
    if (isEnd(told)) {
      entry.end = told
      save(batch)
    }
    return told
  }

  const isFollowed = ({ step, end }: Entry) => step === 'follow' && !end
  /** What Zernio says of the changes that are followed, by change. */
  const readAll = async (entries: Entry[], zernio: AdChangesClient | null): Promise<Map<string, AdChangeState>> => {
    const read = entries.filter(isFollowed)
    if (!zernio || read.length === 0) return new Map()
    const states = await zernio.results(read.map(({ id, jobId }) => ({ changeId: id, jobId })))
    return new Map(states.map(({ changeId, ...state }) => [changeId, state]))
  }

  /** What the record of a change says, by what came of its call. */
  const endOf = ({ calls }: Batch, { id, why, gone }: Entry, state: AdChangeState): AdChangeState => {
    const call = calls.find(({ ids }) => ids.includes(id))
    // Zernio has no such change now, and Madison sent nothing.
    if (state.state === 'unknown' && gone && !call) return { state: 'failed', reason: GONE }
    if (state.state !== 'not_sent') return state
    // Zernio may still have the call, and come to this change later.
    if (call?.state === 'lost' && now() < call.last + JOB_MOST_MS) return { state: 'in_progress' }
    return gone ? { state: 'failed', reason: GONE } : { state: 'not_sent', reason: why ?? STILL_STAGED }
  }

  const follow = (entry: Entry, over: Partial<Entry> = {}) =>
    Object.assign(entry, { step: 'follow', since: now() } satisfies Partial<Entry>, over)
  const entriesOf = (batch: Batch, { ids }: Call) => batch.entries.filter(({ id, step }) => step === 'given' && ids.includes(id))

  /** Nobody can say what came of this call, so each change is only read. The rest is not sent. */
  const lose = (batch: Batch, call: Call) => {
    call.state = 'lost'
    for (const entry of entriesOf(batch, call)) follow(entry)
    giveBack(heldIn(batch), AFTER_A_PROBLEM)
  }

  const settleRow = (entry: Entry, call: Call, row: ConfirmedRow | undefined, error: Json | null) => {
    if (row?.outcome === 'confirmed') {
      onTaken(entry.id)
      follow(entry, row.jobId ? { jobId: row.jobId } : {})
    } else if (row?.outcome === 'failed' && mayBeDone(row.error)) follow(entry, { end: { state: 'unknown' } })
    else if (row?.outcome === 'failed') follow(entry, { why: notTakenWords(row.error) })
    else if (row?.outcome === 'not_found')
      // After a second try the first one can have confirmed it.
      follow(entry, { end: call.tries > 1 ? { state: 'unknown' } : { state: 'failed', reason: GONE } })
    else if (row) follow(entry, { gone: true })
    else follow(entry, { why: notTakenWords(error ?? {}) })
  }

  const readCall = async (batch: Batch, call: Call, zernio: AdChangesClient | null): Promise<void> => {
    const state: CallState = (await zernio?.together?.stateOf(call.jobId!)) ?? { state: 'later' }
    const isLate = now() > call.since! + JOB_MOST_MS
    if (state.state === 'ended') {
      const rows = new Map(state.rows.map((row) => [row.id, row]))
      for (const entry of entriesOf(batch, call)) settleRow(entry, call, rows.get(entry.id), state.error)
      call.state = 'ended'
      // The next calls would meet the same problem.
      if (state.error) giveBack(heldIn(batch), AFTER_A_PROBLEM)
      batch.misses = 0
      batch.next = now()
    } else if (state.state === 'gone' || isLate) {
      lose(batch, call)
      batch.next = now()
    } else if (state.state === 'later') batch.next = now() + wait(batch.misses++)
    else {
      batch.misses = 0
      batch.next = now() + (now() - call.since! < MINUTE ? LOOK_MS : LOOK_LONG_MS)
    }
    save(batch)
  }

  /** Uses the key of the call, for the first time or again. The call is saved before. */
  const send = async (batch: Batch, call: Call, zernio: AdChangesClient): Promise<void> => {
    const { mayBeTaken } = call
    call.last = now()
    call.tries += 1
    // Until an answer says something else, also for the process after this one.
    call.mayBeTaken = true
    batch.next = now() + wait(call.tries)
    save(batch)
    const reply = await zernio.together!.confirm(call.ids, call.key).catch((error: unknown) => {
      log(`ad changes, batch ${batch.id}: no answer to a call of ${call.ids.length} (${(error as Error).name})`)
      return null
    })
    const body = isRecord(reply?.body) ? reply.body : {}
    log(`ad changes, batch ${batch.id}: a call of ${call.ids.length} -> ${reply?.status ?? 'no answer'}`)
    if (reply && reply.status < 400 && isJobId(body.id)) {
      Object.assign(call, { state: 'taken', jobId: body.id, since: now() } satisfies Partial<Call>)
      batch.misses = 0
      batch.next = now() + LOOK_MS
    } else if (reply?.status === 429) call.mayBeTaken = mayBeTaken
    else if (reply && reply.status >= 400 && reply.status < 500 && reply.status !== 408 && body.code !== 'idempotency_conflict') {
      if (mayBeTaken) lose(batch, call)
      else {
        // Refused as a whole: none of them was taken.
        call.state = 'ended'
        giveBack([...entriesOf(batch, call), ...heldIn(batch)], notTakenWords({ code: body.code, message: body.error }))
      }
      batch.next = now()
    }
    save(batch)
  }

  /** A call with no answer. It goes again with its key, and only for the values that the person saw. */
  const sendAgain = async (batch: Batch, call: Call, zernio: AdChangesClient | null): Promise<void> => {
    const giveUp = () => {
      if (call.mayBeTaken) lose(batch, call)
      else {
        call.state = 'ended'
        giveBack([...entriesOf(batch, call), ...heldIn(batch)], STILL_STAGED)
      }
      batch.next = now()
      save(batch)
    }
    if (call.tries >= TRIES || now() > call.at + KEY_MOST_MS) return giveUp()
    const later = () => {
      call.tries += 1
      batch.next = now() + wait(call.tries)
      save(batch)
    }
    const ask = () => mayGo({ chatId: batch.chatId, by: batch.by, zernio: batch.zernio, ids: call.ids })
    const go = await ask()
    if (go === 'later') return later()
    if (go !== true) return giveUp()
    if (!zernio?.together) return later()
    const compared = await zernio.compare(batch.entries.filter(({ id }) => call.ids.includes(id)).map(asked))
    if (compared.some((one) => 'not' in one && one.not === 'changed')) return giveUp()
    if (compared.some((one) => 'not' in one && one.not === 'unread')) return later()
    // The compare can take its time.
    const still = await ask()
    if (still === 'later') return later()
    if (still !== true) return giveUp()
    // One that is not staged any more was taken: by this call, or by somebody in Zernio. The same call says which.
    await send(batch, call, zernio)
  }

  const asked = ({ id, seen }: Entry) => ({ changeId: id, seen })

  /**
   * The changes of a call without those whose values Zernio did not give now. Such a change waits, and with it the later ones of its ad account, so
   * that their order stays. After some tries it alone is staged again.
   */
  const withoutUnread = (picked: Entry[], nots: ReadonlyMap<string, { not: string }>): Entry[] => {
    const waiting = new Set<string>()
    return picked.filter((entry) => {
      if (entry.end) return false
      if (nots.get(entry.id)?.not === 'unread') {
        entry.unread = (entry.unread ?? 0) + 1
        if (entry.unread >= TRIES) {
          giveBack([entry], NOT_CHECKED)
          return false
        }
        entry.again = now() + wait(entry.unread - 1)
        waiting.add(entry.account)
      } else {
        delete entry.unread
        delete entry.again
      }
      return !waiting.has(entry.account)
    })
  }

  /** Sends the next call of a batch, when there is one that can go. False when it has to wait. */
  const sendNext = async (batch: Batch, zernio: AdChangesClient | null): Promise<boolean> => {
    const picked = pick(batch)
    if (picked.length === 0) return false
    const again = (reason: string): true => {
      if (batch.misses + 1 >= TRIES) giveBack(heldIn(batch), reason)
      batch.next = now() + wait(batch.misses++)
      save(batch)
      return true
    }
    /** True when it may not go now, and what comes of the held ones is saved. */
    const isStopped = async (): Promise<boolean> => {
      const go = await mayGo({ chatId: batch.chatId, by: batch.by, zernio: batch.zernio, ids: picked.map(({ id }) => id) })
      if (go === true) return false
      if (go === 'later') return again(NOT_CHECKED)
      giveBack(heldIn(batch), go.why)
      batch.next = now()
      save(batch)
      return true
    }
    if (await isStopped()) return true
    if (!zernio?.together) return again(NOT_CHECKED)
    // Also right after the click: somebody can edit a change in Zernio at any moment.
    const compared: Compared[] = await zernio.compare(
      picked.map(asked),
      // One that was not read before does not hold up the other batches a second time.
      picked.some(({ unread }) => unread),
    )
    // The compare can take its time.
    if (await isStopped()) return true
    // From here to the save nothing waits: a stop comes before all of it, or after.
    const nots = new Map(compared.flatMap((one) => ('not' in one ? [[one.changeId, one] as const] : [])))
    const ready = withoutUnread(picked, nots)
    for (const entry of ready) {
      const no = nots.get(entry.id)
      if (!no || entry.end) continue
      if (no.not === 'gone') follow(entry, { gone: true })
      else giveBack([entry], whyOf(no))
    }
    const ids = ready.filter(({ step, end }) => step === 'held' && !end).map(({ id }) => id)
    batch.misses = 0
    batch.next = now()
    if (ids.length === 0) {
      save(batch)
      return true
    }
    const call: Call = { key: newId(), ids, at: now(), last: now(), tries: 0, mayBeTaken: false, state: 'open' }
    batch.calls.push(call)
    for (const entry of entriesNamed(batch, ids)) entry.step = 'given'
    await send(batch, call, zernio)
    return true
  }
  const entriesNamed = ({ entries }: Batch, ids: string[]) => entries.filter(({ id }) => ids.includes(id))

  /** Reads whether the ads that hold up an ad account have ended: the oldest one first, since they go one after the other. */
  const readRunning = async (): Promise<void> => {
    const waiting = new Set([...batches().values()].flatMap((batch) => heldIn(batch).map(({ account }) => account)))
    for (const account of waiting) {
      const running = [...batches().values()].flatMap((batch) =>
        batch.entries.filter((entry) => entry.account === account && isRunning(entry)).map((entry) => ({ batch, entry })),
      )
      for (const { batch, entry } of running) {
        if (entry.step !== 'follow') break
        const state = stateOf(batch, entry, (await readAll([entry], await clientOf(batch))).get(entry.id))
        if (isEnd(state)) continue
        if (now() < entry.since! + JOB_MOST_MS) break
        // The page shows what Zernio says of it, also when that is that it still runs.
        entry.late = true
        save(batch)
        log(`ad changes, batch ${batch.id}: change ${entry.id} did not end in time, and holds up its ad account no more`)
      }
    }
  }

  /** When each followed change, and each batch, was looked at here last. After a restart they all come again. */
  const looked = new Map<string, number>()
  /** Reads how some of the changes stand that are sent, those first that nobody looked at for the longest time. False when nothing is left to read. */
  const readSome = async (batch: Batch, zernio: AdChangesClient | null): Promise<boolean> => {
    looked.set(batch.id, now())
    const left = batch.entries.filter((entry) => isFollowed(entry) && now() < entry.since! + FOLLOW_MOST_MS)
    const some = left.toSorted((a, b) => (looked.get(a.id) ?? 0) - (looked.get(b.id) ?? 0)).slice(0, FOLLOW_AT_ONCE)
    const read = await readAll(some, zernio)
    for (const entry of some) {
      looked.set(entry.id, now())
      stateOf(batch, entry, read.get(entry.id))
    }
    if (left.some(isFollowed)) return true
    for (const { id } of [batch, ...batch.entries]) looked.delete(id)
    return false
  }

  const step = async (batch: Batch, zernio: AdChangesClient | null): Promise<void> => {
    if (!batch.started) {
      giveBack(heldIn(batch), NOT_STARTED)
      batch.next = null
      return save(batch)
    }
    const call = callOf(batch)
    if (now() > batch.next! + STOPPED_MOST_MS) {
      giveBack(heldIn(batch), NOT_STARTED)
      if (call?.state === 'open') lose(batch, call)
      batch.next = now()
      save(batch)
    }
    if (now() > batch.at + HELD_MOST_MS) giveBack(heldIn(batch), TOO_LONG)
    const open = callOf(batch)
    if (open?.state === 'taken') return readCall(batch, open, zernio)
    if (open) return sendAgain(batch, open, zernio)
    if (heldIn(batch).length > 0) {
      if (await sendNext(batch, zernio)) return
      // The changes of the calls before can end long before the last one goes.
      if (now() >= (looked.get(batch.id) ?? 0) + FOLLOW_MS) await readSome(batch, zernio)
      batch.next = now() + HELD_MS
    } else batch.next = (await readSome(batch, zernio)) ? now() + FOLLOW_MS : null
    save(batch)
  }

  const nextAt = (): number | null => {
    const times = [...batches().values()].flatMap(({ next }) => (next === null ? [] : [next]))
    return times.length > 0 ? Math.min(...times) : null
  }
  const arm = () => {
    const at = nextAt()
    if (at !== null) wake(at)
  }

  let running: Promise<void> | null = null
  const look = async (): Promise<void> => {
    // A few rounds, so that a call goes right after the one before it. The timer has the rest.
    for (let round = 0; round < 5; round += 1) {
      const due = [...batches().values()].filter(({ next }) => next !== null && next <= now())
      if (due.length === 0) return
      if (due.some((batch) => batch.started && heldIn(batch).length > 0)) await readRunning()
      for (const batch of due) {
        try {
          await step(batch, await clientOf(batch))
        } catch (error) {
          log(`ad changes, batch ${batch.id}: a step failed (${(error as Error).name})`)
          batch.next = now() + wait(batch.misses++)
        }
      }
    }
  }
  const run = (): Promise<void> =>
    (running ??= look()
      .catch((error: unknown) => log(`ad changes: the batches were not looked at (${(error as Error).name})`))
      .finally(() => {
        running = null
        arm()
      }))

  const isOnItsWay = (changeId: string) =>
    [...batches().values()].some(({ entries }) => entries.some(({ id, step, end }) => id === changeId && step !== 'follow' && !end))

  return {
    prepare: async ({ changes, chatId = null, by = null, zernio: from = null }) => {
      const zernio = await client({ chatId, ids: changes.map(({ changeId }) => changeId), zernio: from })
      if (zernio && !zernio.together) return { oneByOne: true }
      const refused: { changeId: string; status: number; body: unknown }[] = []
      const refuse = (changeId: string, { status, body }: ZernioReply) => refused.push({ changeId, status, body })
      const once = [...new Map(changes.map((change) => [change.changeId, change])).values()]
      const compared = zernio ? await zernio.compare(once) : []
      if (!zernio) for (const { changeId } of once) refuse(changeId, NO_ZERNIO)
      const seen = new Map(once.map((change) => [change.changeId, change.seen]))
      const accepted: Json[] = []
      // Nothing waits from here on: a second click finds the changes of this one.
      for (const one of compared) {
        if ('not' in one) refuse(one.changeId, one.refusal)
        else if (isOnItsWay(one.changeId) || isConfirming(one.changeId)) refuse(one.changeId, ON_ITS_WAY)
        else accepted.push(one.change)
      }
      const batch: Batch = {
        id: newId(),
        at: now(),
        chatId,
        by,
        zernio: from,
        started: false,
        entries: accepted.map((change) => {
          const id = String(change.id)
          return { id, seen: seen.get(id)!, account: accountOf(change), points: pointsOf(change), step: 'held' }
        }),
        calls: [],
        next: now() + PREPARED_MS,
        misses: 0,
      }
      const first = new Set(pick(batch).map(({ id }) => id))
      if (accepted.length > 0) {
        batches().set(batch.id, batch)
        save(batch)
        store.dropAdBatches(now() - KEPT_MS)
        for (const { id, at } of [...batches().values()]) if (at < now() - KEPT_MS) batches().delete(id)
        arm()
      }
      return {
        oneByOne: false,
        batchId: batch.id,
        accepted: accepted.map((change) => ({ change, waits: !first.has(String(change.id)) })),
        refused,
      }
    },
    start: (batchId) => {
      const batch = batches().get(batchId)
      if (!batch) return false
      if (batch.started) return true
      // It was given back meanwhile.
      if (batch.next === null) return false
      batch.started = true
      batch.next = now()
      save(batch)
      arm()
      return true
    },
    stop: (confirms) => {
      const stopped: string[] = []
      for (const { changeId, batchId } of confirms) {
        const batch = batchId ? batches().get(batchId) : undefined
        const entry = batch && heldIn(batch).find(({ id }) => id === changeId)
        if (!entry) continue
        giveBack([entry])
        stopped.push(changeId)
        save(batch)
      }
      return stopped
    },
    results: async (confirms) => {
      const known = confirms.flatMap(({ changeId, batchId }) => {
        const batch = batchId ? batches().get(batchId) : undefined
        const entry = batch?.entries.find(({ id }) => id === changeId)
        return batch && entry ? [{ batch, entry }] : []
      })
      const read = new Map<string, AdChangeState>()
      for (const batch of new Set(known.map((one) => one.batch))) {
        const entries = known.filter((one) => one.batch === batch).map(({ entry }) => entry)
        if (entries.some(isFollowed)) for (const [id, state] of await readAll(entries, await clientOf(batch))) read.set(id, state)
      }
      const states = known.map(({ batch, entry }) => ({ ...stateOf(batch, entry, read.get(entry.id)), changeId: entry.id }))
      arm()
      return states
    },
    isOnItsWay,
    run,
    nextAt,
  }
}

const NO_ZERNIO: ZernioReply = {
  status: 503,
  body: { error: 'Madison has no access to Zernio now. The owner can change that in Settings.', code: 'temporarily_unavailable' },
}
export const ON_ITS_WAY: ZernioReply = {
  status: 409,
  body: { error: 'This change was confirmed already. Look at the list again.', code: 'invalid_resource_state' },
}
