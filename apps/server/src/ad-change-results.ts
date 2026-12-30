// What came of a confirmed ad change. A long write is a job at Zernio, which ends minutes after the confirm: the web app asks here how it
// stands, and keeps the answer once it has ended.

import { errorForLog, relayedReason } from '@madison/errors'
import { fits, partFailureOf } from './ad-changes-v2.ts'

type Json = Record<string, unknown>
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const fieldsOf = (value: unknown): Json => (isRecord(value) ? value : {})

/**
 * `failed`: with the reason and what to do, in words for a person. `unknown`: it ended, and nobody can say how. `not_sent`: the confirm did
 * not take, so nothing was written; with the reason when there is one to tell. `waiting`: Madison still holds it (ad-change-batches.ts).
 * `later`: Zernio was not asked now, or did not answer.
 */
export type AdChangeState =
  | { state: 'done' }
  | { state: 'failed'; reason: string }
  | { state: 'unknown' }
  | { state: 'not_sent'; reason?: string }
  | { state: 'waiting' }
  | { state: 'in_progress'; jobId?: string }
  | { state: 'later' }

export const isJobId = (id: unknown): id is string => typeof id === 'string' && /^job_[A-Za-z0-9]+$/.test(id)

/**
 * The codes of a failed write that may be done all the same: Zernio stopped before it knew, or lost the connection in the middle. A write
 * that the ad network refused has a code of its own.
 */
const UNKNOWN_CODES: readonly unknown[] = [
  'outcome_unknown',
  'change_outcome_unknown',
  'job_abandoned',
  'internal_error',
  'temporarily_unavailable',
]

const CHECK = 'Check the ad account.'
const NOTHING_LEFT = ['Nothing was created.', 'No ad was created.']
const AGAIN = 'Ask Madison to make it again.'
const SECURITY_CHECK = 'meta_security_check_required'
/** The jobs that undo a create which failed, and say for each object that they had made whether it is deleted. */
const JOBS_THAT_UNDO: readonly unknown[] = ['ad_create', 'ad_boost', 'ad_messaging', 'ad_video_upload']

/**
 * What a failed job left on the ad network. Only a whole list says that nothing is there: an earlier attempt of the same job can have made objects.
 * After an error of the ad network itself the last write can be there too, and no list has it.
 */
function leftByJob(job: Json, errors: Json[]): string {
  const { createdObjects, unconfirmedWrite } = fieldsOf(errors[0]?.details)
  if (!JOBS_THAT_UNDO.includes(job.type) || !Array.isArray(createdObjects) || unconfirmedWrite) return CHECK
  const objects = createdObjects.map(fieldsOf)
  const cleanups = objects.map(({ cleanup }) => cleanup)
  if (cleanups.includes('left_behind')) return `A part of it is in the ad account. ${CHECK}`
  if (cleanups.some((cleanup) => cleanup !== 'deleted' && cleanup !== 'kept')) return CHECK
  const kept = objects.filter(({ cleanup }) => cleanup === 'kept')
  if (errors.some(({ code }) => code === 'platform_api_error')) return CHECK
  if (kept.length === 0) return NOTHING_LEFT[0]!
  // An image of the ad account is kept: other ads can use the same one. Anything else that is kept can be a campaign or an ad.
  return kept.every(({ type }) => type === 'image') ? NOTHING_LEFT[1]! : CHECK
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)

/**
 * Our words for the limits on the writes to an ad account. Zernio's text of these speaks to a program, or is about a hold of the ad network, so it
 * is never shown. Its own limits have one code, and only the start of the text tells them apart. `again`: false where a part of the change can be there,
 * so that nobody makes it twice.
 */
export function limitWords({ code, message }: Json, again = true): string | null {
  if (code === SECURITY_CHECK)
    return `Facebook asks the person who connected this account for a security check. Do it on facebook.com${again ? ', then ask Madison to make the change again' : ''}.`
  if (code !== 'rate_limited') return null
  const said = typeof message === 'string' ? message : ''
  if (said.startsWith('Another ad write to Meta ad account')) return 'Another ad was still being created in this ad account.'
  if (said.startsWith('Too many ad writes to Meta ad account')) return 'Too many ads were created in this ad account in a short time.'
  return 'There were too many requests in a short time.'
}

/** Why a write failed, for a person: our words for a limit, else Zernio's when they are a plain sentence. */
function reasonOf(errors: Json[], where: string, again: boolean): string {
  const said = errors
    .map((error) => limitWords(error, again) ?? relayedReason({ where, said: error.message }))
    .filter((words) => words !== null)
  const reasons = [...new Set(said)]
  const shown = reasons.filter((_, at) => fits(reasons.slice(0, at + 1), 480))
  if (shown.length < reasons.length)
    console.error(`${where}, reasons that are too long to show: ${errorForLog(reasons.slice(shown.length).join('; '))}`)
  if (shown.length > 0) return sentence(shown.join('; '))
  return reasons.length > 0 ? 'The reason is too long to show here.' : 'Zernio gave no plain reason.'
}

/** How a job stands. `later` for a status that is not known here. */
export function stateOfJob(job: Json, jobId: string): AdChangeState {
  if (job.status === 'queued' || job.status === 'running') return { state: 'in_progress', jobId }
  if (job.status === 'succeeded') return doneOr(job.result)
  if (job.status !== 'failed') return { state: 'later' }
  const errors = Array.isArray(job.errors) ? job.errors.filter(isRecord) : []
  if (errors.some(({ code }) => UNKNOWN_CODES.includes(code))) return { state: 'unknown' }
  const left = leftByJob(job, errors)
  const isGone = NOTHING_LEFT.includes(left)
  const reason = `${reasonOf(errors, `ad change, job ${jobId}`, isGone)} ${left}`
  // The words of the security check say it already.
  return { state: 'failed', reason: isGone && !errors.some(({ code }) => code === SECURITY_CHECK) ? `${reason} ${AGAIN}` : reason }
}

/** How the job of one call for several changes stands (`ad_change_confirmations`). `gone`: Zernio does not have it any more. */
export type CallState =
  | { state: 'running' | 'later' | 'gone' }
  /** `rows`: what came of each change, as far as the job got. `error`: why the job itself failed. */
  | { state: 'ended'; rows: ConfirmedRow[]; error: Json | null }
export type ConfirmedRow = { id: string; outcome: 'confirmed' | 'failed' | 'not_staged' | 'not_found'; jobId: string | null; error: Json }

const OUTCOMES: readonly unknown[] = ['confirmed', 'failed', 'not_staged', 'not_found']
const rowsOf = (value: unknown): ConfirmedRow[] =>
  (Array.isArray(value) ? value : [])
    .filter(isRecord)
    .filter(({ id, outcome }) => typeof id === 'string' && OUTCOMES.includes(outcome))
    .map(({ id, outcome, jobId, error }) => ({
      id: id as string,
      outcome: outcome as ConfirmedRow['outcome'],
      jobId: isJobId(jobId) ? jobId : null,
      error: fieldsOf(error),
    }))

export function stateOfCall(job: Json | null | undefined): CallState {
  if (job === null) return { state: 'gone' }
  if (job?.status === 'queued' || job?.status === 'running') return { state: 'running' }
  if (job?.status === 'succeeded') return { state: 'ended', rows: rowsOf(fieldsOf(job.result).data), error: null }
  if (job?.status !== 'failed') return { state: 'later' }
  const error = fieldsOf(Array.isArray(job.errors) ? job.errors[0] : null)
  return { state: 'ended', rows: rowsOf(fieldsOf(error.details).confirmations), error }
}

/** Whether a write that ended with this code can be done all the same. One that Zernio had no time for is still staged, so its own record says it. */
export const mayBeDone = ({ code }: Json): boolean => code === 'outcome_unknown' || code === 'change_outcome_unknown'

/** Why Zernio did not take a change that is still staged, and what to do. */
export function notTakenWords(error: Json): string {
  const { code, message } = error
  if (code === 'change_target_changed') return 'Its values changed on the ad network. Look at it, and confirm it again.'
  if (code === 'invalid_resource_state') return 'It changed before Zernio took it. Look at it, and confirm it again.'
  if (code === 'change_approval_pending') return 'It needs an approval in Zernio first.'
  if (code === 'invalid_credentials' || code === 'reconnect_required')
    return 'Zernio does not accept this Madison, or the account must be connected again. Check Zernio in Settings.'
  if (code === undefined || UNKNOWN_CODES.includes(code)) return 'Zernio did not take it. Confirm it again.'
  return sentence(
    limitWords(error, false) ??
      relayedReason({ where: 'ad change, not taken', said: message }) ??
      'Zernio did not take it. Confirm it again',
  )
}

/** Zernio calls a write on a list done also when some of its items failed. */
function doneOr(result: unknown): AdChangeState {
  const failure = partFailureOf(result)
  return failure ? { state: 'failed', reason: failure.error } : { state: 'done' }
}

/** How a change stands by its own record; with the id of its job when that has the answer. */
function stateOfChange(change: Json): AdChangeState {
  const { status, creates, leftBehind } = change
  if (status === 'confirming') return { state: 'in_progress' }
  if (status === 'confirmed') {
    const { id } = fieldsOf(change.job)
    return isJobId(id) ? { state: 'in_progress', jobId: id } : doneOr(change.result)
  }
  if (status === 'failed') {
    const error = fieldsOf(change.error)
    if (UNKNOWN_CODES.includes(error.code)) return { state: 'unknown' }
    const isLeft = Array.isArray(leftBehind) && leftBehind.length > 0
    const reason = reasonOf([error], `ad change ${String(change.id)}`, creates !== true && !isLeft)
    if (isLeft) return { state: 'failed', reason: `${reason} A part of it is in the ad account. ${CHECK}` }
    return { state: 'failed', reason: creates === true ? `${reason} ${CHECK}` : reason }
  }
  // A discard, the end of its time, or a change that still waits for a person: nothing was written.
  return ['staged', 'pending_approval', 'rejected', 'expired'].includes(String(status)) ? { state: 'not_sent' } : { state: 'later' }
}

/** A confirm that has not ended, as far as the caller knows. */
export type OpenConfirm = { changeId: string; jobId?: string | null }
/** One more reading of Zernio: the change or the job itself, null when there is none any more, and undefined for no clear answer. */
type ReadRecord = (id: string) => Promise<Json | null | undefined>

/** At most so many reads of results in a minute, for all pages and people together: a small Zernio plan has 60 requests a minute for everything. */
const READS_A_MINUTE = 20
const MINUTE_MS = 60_000
/** A write that still runs is read again after this, and after its first minute less often. */
const RUNNING_AGAIN_MS = 5_000
const RUNNING_LONG_AGAIN_MS = 15_000
/** After each read with no answer the wait doubles, up to this. */
const MISSED_AGAIN_MS = 10_000
const MISSED_MOST_MS = 30 * MINUTE_MS
/** The most for a write whose job is known: it ends within the hour, and a person waits for it. */
const JOB_MISSED_MOST_MS = 5 * MINUTE_MS
const KEPT_MAX = 500

type Kept = {
  state: AdChangeState
  asked: number
  next: number
  since: number
  misses: number
  jobId?: string
  reading?: Promise<AdChangeState>
}

/** What was read of the results, and when. Kept by a caller that makes a client for each call. */
export type ResultMemory = {
  kept: Map<string, Kept>
  reads: number[]
}
export const resultMemory = (): ResultMemory => ({ kept: new Map(), reads: [] })

/** The reads with no answer and when each may be tried again, as text for a caller that sleeps between two calls; null when there are none. */
export function savedWaits({ kept, reads }: ResultMemory): string | null {
  const missed = [...kept].flatMap(([changeId, { misses, next }]) => (misses > 0 ? [[changeId, misses, next]] : []))
  // The limit counts the reads of a minute only.
  const counted = reads.filter((at) => at > reads.at(-1)! - MINUTE_MS)
  return missed.length > 0 ? JSON.stringify({ missed, reads: counted }) : null
}

/** Puts `savedWaits` back in an empty memory. */
export function restoreWaits({ kept, reads }: ResultMemory, saved: string | null): void {
  if (!saved) return
  const { missed, reads: before } = JSON.parse(saved) as { missed: [string, number, number][]; reads: number[] }
  for (const [changeId, misses, next] of missed) kept.set(changeId, { state: { state: 'later' }, asked: 0, next, since: next, misses })
  reads.push(...before)
}

/** Asks Zernio how confirms stand, each one seldom enough. An answer that ended is asked for once. */
export function resultReader({
  memory,
  now,
  readChange,
  readJob,
}: {
  memory: ResultMemory
  now: () => number
  readChange: ReadRecord
  readJob: ReadRecord
}) {
  const { kept, reads } = memory
  const count = () => reads.push(now())
  const isFull = () => {
    while (reads.length > 0 && reads[0]! <= now() - MINUTE_MS) reads.shift()
    return reads.length >= READS_A_MINUTE
  }

  const read = async (changeId: string, jobId: string | undefined, entry: Kept): Promise<AdChangeState> => {
    let job = jobId
    if (!job) {
      count()
      const change = await readChange(changeId)
      if (change === null) return { state: 'unknown' }
      if (change === undefined) return { state: 'later' }
      const state = stateOfChange(change)
      if (state.state !== 'in_progress' || !state.jobId) return state
      job = state.jobId
    }
    count()
    const found = await readJob(job)
    // Zernio keeps a job for some days only.
    if (found === null) return { state: 'unknown' }
    const state: AdChangeState = found ? stateOfJob(found, job) : { state: 'later' }
    // The next read needs no look at the change.
    entry.jobId = job
    return state
  }

  return async ({ changeId, jobId }: OpenConfirm): Promise<AdChangeState> => {
    const before = kept.get(changeId)
    if (before?.reading) return before.reading
    if (before && (now() < before.next || isFull())) return before.state
    if (!before && isFull()) return { state: 'later' }
    if (!before && kept.size >= KEPT_MAX) kept.delete(kept.keys().next().value!)
    const entry: Kept = before ?? { state: { state: 'later' }, asked: 0, next: 0, since: now(), misses: 0 }
    kept.set(changeId, entry)
    if (isJobId(jobId)) entry.jobId = jobId
    entry.reading = read(changeId, entry.jobId, entry).catch(() => ({ state: 'later' }) as const)
    const state = await entry.reading
    delete entry.reading
    const isMiss = state.state === 'later'
    entry.asked = now()
    entry.misses = isMiss ? entry.misses + 1 : 0
    // Without an answer the last thing that is known stays.
    if (!isMiss || entry.state.state !== 'in_progress') entry.state = state
    entry.next = isMiss
      ? now() + Math.min(MISSED_AGAIN_MS * 2 ** (entry.misses - 1), entry.jobId ? JOB_MISSED_MOST_MS : MISSED_MOST_MS)
      : state.state === 'in_progress'
        ? now() + (now() - entry.since < MINUTE_MS ? RUNNING_AGAIN_MS : RUNNING_LONG_AGAIN_MS)
        : // A change that is still staged can be confirmed again, and then this is not its end.
          state.state === 'not_sent'
          ? now() + RUNNING_AGAIN_MS
          : Infinity
    return entry.state
  }
}
