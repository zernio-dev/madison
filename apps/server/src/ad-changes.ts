// Staff decide on the ad changes Madison staged. The service holds the Zernio key, so it lists the staged
// changes and applies a staff member's decision; the agent itself can only stage (guard.ts, zernioDecision).

import {
  PLATFORM_ID_FIELD,
  type PlatformIds,
  type ReadBidding,
  type ReadPlatformIds,
  campaignsOfChange,
  fits,
  v1DiffOf,
  partFailureOf,
  wireChangeOf,
  versionOf,
  wireErrorOf,
} from './ad-changes-v2.ts'
// From zernio-guard.ts, not guard.ts: the cloud's Worker imports this file, and guard.ts reads the file system.
import { errorForLog, relayedReason, reportError } from '@madison/errors'
import { isZernioStagingCall } from './zernio-guard.ts'

/** Which Zernio API holds the changes Madison stages: the one her MCP server is on, since each keeps its own list. */
export type ZernioApiVersion = 'v1' | 'v2'

const ZERNIO_V1_CHANGES = 'https://zernio.com/api/v1/ads/changes'
const ZERNIO_V2 = 'https://api.zernio.com/v2'
const LIST_LIMIT = 50
const MAX_PAGES = 10

type Json = Record<string, unknown>

/** Zernio's answer passed on as it came: the app shows its error body (a 409 carries the object's current values). */
export type ZernioReply = { status: number; body: unknown }

/** Reads that a client kept: an object's ids on the ad network, by its path. They never change. */
export type KnownIds = Map<string, Promise<PlatformIds | null>>

/** Runs one confirm at a time. Null: another one took too long, and `work` did not run. */
export type ConfirmTurn = <T>(work: () => Promise<T>) => Promise<T | null>
const CONFIRM_WAIT_MS = 15_000

export function confirmTurns(waitMs = CONFIRM_WAIT_MS): ConfirmTurn {
  let running: Promise<unknown> | null = null
  return async (work) => {
    let late = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        late = true
        resolve()
      }, waitMs)
    })
    while (running && !late) await Promise.race([running.catch(() => {}), deadline])
    clearTimeout(timer)
    if (running) return null
    const mine = work()
    running = mine
    try {
      return await mine
    } finally {
      running = null
    }
  }
}

export type AdChangesClient = {
  /**
   * The staged changes with their before/after diff, newest first; with `only`, just those ids. `open`: every staged change of the team on the
   * pages that were read, so at least the newest 50.
   */
  listStaged: (only?: readonly string[]) => Promise<ZernioReply & { open?: string[] }>
  /** The campaigns that one staged change acts on or in, by the ad network's ids. Null when Zernio does not give them. */
  campaignsOf: (changeId: string) => Promise<string[] | null>
  /**
   * approve confirms the change on the ad network; reject discards it. An approve carries the `version` of the change that the person
   * saw (`seen`). It is compared with the one of now right before the confirm: a confirm of another change on the object moves the values that this
   * one starts from, and Zernio then takes it all the same. `change`: the change as it was read right before a confirm that was sent, for the
   * record of what the person confirmed. Absent when no confirm was sent.
   */
  decide: (changeId: string, decision: 'approve' | 'reject', seen?: string | null) => Promise<ZernioReply & { change?: Json }>
}

const isChangeId = (id: string): boolean => /^[0-9a-f]{24}$/.test(id)
const isJobId = (id: unknown): id is string => typeof id === 'string' && /^job_[A-Za-z0-9]+$/.test(id)

type StoredEvent = { type: string; payload: Record<string, unknown> }
type ContentBlock = { type?: unknown; id?: unknown; name?: unknown; input?: unknown }

/**
 * The id of the staged change in an answer. v1 wraps it (`{"change":{"id":…`); v2 answers the change itself
 * (`{"id":…,"object":"ad_change"`), in either key order. Patterns, not JSON.parse: a long answer is stored cut.
 */
const STAGED_CHANGE_IDS = [
  /"change"\s*:\s*\{\s*"id"\s*:\s*"([0-9a-f]{24})/,
  /"id"\s*:\s*"([0-9a-f]{24})"\s*,\s*"object"\s*:\s*"ad_change"/,
  /"object"\s*:\s*"ad_change"\s*,\s*"id"\s*:\s*"([0-9a-f]{24})/,
]

const STAGED_CHANGE_ID = /^[0-9a-f]{24}$/
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The id of the staged change in a whole answer, read as JSON: v2's change itself (`object: "ad_change"`), v1's
 * `change`, either one also as the string of a `result`. Null for JSON that names no staged change; undefined when the
 * answer is not JSON (a stored answer cut short). Values Madison sent (a name, a diff's after) are never read as the id.
 */
function parsedStagedChangeId(answer: string): string | null | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(answer)
  } catch {
    return undefined
  }
  // The MCP server may wrap the answer in a `result`, as a JSON string or as the object itself.
  if (isObject(parsed) && Object.keys(parsed).length === 1 && 'result' in parsed) {
    if (isObject(parsed.result)) parsed = parsed.result
    else if (typeof parsed.result === 'string') {
      try {
        parsed = JSON.parse(parsed.result)
      } catch {
        return null
      }
    }
  }
  if (!isObject(parsed)) return null
  const change = parsed.object === 'ad_change' ? parsed : isObject(parsed.change) ? parsed.change : null
  return change && typeof change.id === 'string' && STAGED_CHANGE_ID.test(change.id) ? change.id : null
}

/** The id of the staged change in a whole answer (the cloud's hook): JSON only, never a pattern. */
export function strictStagedChangeIdOf(answer: string): string | undefined {
  return parsedStagedChangeId(answer) ?? undefined
}

export function stagedChangeIdOf(answer: string): string | undefined {
  const parsed = parsedStagedChangeId(answer)
  if (parsed) return parsed
  // A stored answer cut short, or a shape not known here: the patterns. The MCP server may put Zernio's JSON in a string, so its quotes and line
  // breaks may be escaped. The first match in the text: Zernio writes a change's id before the values Madison sent.
  const text = answer.replaceAll('\\n', ' ').replaceAll('\\"', '"')
  const found = STAGED_CHANGE_IDS.map((pattern) => pattern.exec(text)).filter((match) => match !== null)
  return found.sort((a, b) => a.index - b.index)[0]?.[1]
}

/**
 * The ids of the ad changes one conversation staged, read from its own event log: a call of a stageable write (v1 or
 * v2, through a gateway or not), and the answer to that call naming the change. Nothing else is stored, so a
 * conversation from before this existed is covered too.
 */
export function stagedChangeIdsOf(events: StoredEvent[]): string[] {
  const stagingCalls = new Set<string>()
  const ids = new Set<string>()
  for (const { type, payload } of events) {
    if (type === 'assistant.message' && Array.isArray(payload.content)) {
      for (const block of payload.content as ContentBlock[]) {
        if (
          block.type === 'tool_use' &&
          typeof block.name === 'string' &&
          typeof block.id === 'string' &&
          isZernioStagingCall(block.name, block.input)
        )
          stagingCalls.add(block.id)
      }
    }
    if (type !== 'tool.result' || payload.isError === true || typeof payload.toolUseId !== 'string' || !stagingCalls.has(payload.toolUseId))
      continue
    const id = stagedChangeIdOf(typeof payload.content === 'string' ? payload.content : '')
    if (id) ids.add(id)
  }
  return [...ids]
}

type ZernioCall = (url: string, method: 'GET' | 'POST' | 'DELETE', options?: { body?: string; timeoutMs?: number }) => Promise<ZernioReply>
/** Time, for the wait on a job; tests give their own. */
type Clock = { now: () => number; sleep: (ms: number) => Promise<void> }
const realClock: Clock = { now: Date.now, sleep: (ms) => new Promise((done) => setTimeout(done, ms)) }

export function adChangesClient({
  apiKey,
  api = 'v2',
  fetchImpl = fetch,
  clock = realClock,
  known = new Map(),
  turn = confirmTurns(),
}: {
  apiKey: string | null
  api?: ZernioApiVersion
  fetchImpl?: typeof fetch
  clock?: Clock
  /** Kept by a caller that makes a client for each call. */
  known?: KnownIds
  turn?: ConfirmTurn
}): AdChangesClient {
  /** How many reads Zernio refused for Madison's own login. */
  let refusedReads = 0
  const call: ZernioCall = async (url, method, { body, timeoutMs = 120_000 } = {}) => {
    if (!apiKey) return { status: 503, body: { error: 'Madison has no access to Zernio now. An owner can change that in Settings.' } }
    const res = await fetchImpl(url, {
      method,
      headers: { authorization: `Bearer ${apiKey}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (method === 'GET' && (res.status === 401 || res.status === 403)) refusedReads += 1
    const text = await res.text()
    try {
      return { status: res.status, body: text ? JSON.parse(text) : null }
    } catch {
      const next = method === 'GET' ? 'Try again in a minute.' : 'Check the ad account before you try again.'
      const shown = `Zernio did not answer as expected. ${next}`
      const { text: error } = reportError({ where: `Zernio ad changes, answer ${res.status}`, error: text.slice(0, 500), text: shown })
      return { status: res.status, body: { error } }
    }
  }
  const { summaries, detail, campaigns, approve, reject } = api === 'v1' ? v1Changes(call) : v2Changes(call, clock, known)

  /** The change of now, when it has the values that the person saw. Else why it is not confirmed: they are other ones, or cannot be compared. */
  const asSeen = async (changeId: string, seen: string): Promise<{ change: Json } | { refusal: ZernioReply }> => {
    const refusal = (status: number, why: string) => ({ refusal: notConfirmed(status, why) })
    const refusedBefore = refusedReads
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), COMPARE_MS)))
    const now = await Promise.race([detail({ id: changeId }), late])
      .catch(() => 'late' as const)
      .finally(() => clearTimeout(timer))
    if (now === null) return refusal(409, 'This change is not open any more. Look at the list again.')
    if (now !== 'late' && !now.unread && seen === now.version) return { change: now }
    if ((now === 'late' || now.unread) && refusedReads > refusedBefore)
      return refusal(503, 'Zernio does not accept this Madison. Check Zernio in Settings.')
    if (now === 'late' || now.unread) return refusal(503, 'Zernio did not give its values now. Try again in a minute.')
    if (now.biddingUnread)
      return refusal(503, 'Its values changed, or Zernio did not give all of them. Look at the list and confirm it again.')
    return refusal(409, 'Its values changed. Look at the list and confirm it again.')
  }

  return {
    listStaged: async (only) => {
      if (only && only.length === 0) return { status: 200, body: { changes: [] } }
      const wanted = only && new Set(only)
      const found: Json[] = []
      const open: string[] = []
      let cursor: string | undefined
      // The list is the whole team's, newest first, so a conversation's older change can sit pages down.
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const list = await summaries(cursor)
        if ('status' in list) return list
        open.push(...list.rows.map((row) => String(row.id)))
        found.push(...(wanted ? list.rows.filter((row) => wanted.has(String(row.id))) : list.rows))
        cursor = list.cursor
        if (!wanted || !cursor || found.length === wanted.size) break
      }
      const changes = await Promise.all(found.map(detail))
      return { status: 200, body: { changes: changes.filter((change) => change !== null) }, open }
    },
    campaignsOf: async (changeId) => (isChangeId(changeId) ? campaigns(changeId) : null),
    decide: async (changeId, decision, seen) => {
      if (!isChangeId(changeId)) return { status: 400, body: { error: 'Invalid change id' } }
      if (decision === 'reject') return reject(changeId)
      if (!apiKey) return approve(changeId, 0)
      if (!seen) return notConfirmed(409, 'The page does not have its values. Reload the page, then confirm again.')
      // The wait for a job counts from here, so that the answer comes before the web app gives up.
      const deadline = clock.now() + APPROVE_MS
      const reply = await turn(async () => {
        const read = await asSeen(changeId, seen)
        return 'refusal' in read ? read.refusal : { ...(await approve(changeId, deadline)), change: read.change }
      })
      return reply ?? notConfirmed(503, 'Another confirm still runs in this workspace. Try again in a minute.')
    },
  }
}

type ChangesApi = {
  /** One page of the staged changes, or Zernio's refusal. */
  summaries: (cursor?: string) => Promise<{ rows: Json[]; cursor?: string } | ZernioReply>
  /** A listed change with its diff, as the web app reads it; null when it is staged no more. */
  detail: (summary: Json) => Promise<Json | null>
  /** The network's ids of the campaigns of a staged change; null when they are not known. */
  campaigns: (id: string) => Promise<string[] | null>
  approve: (id: string, deadline: number) => Promise<ZernioReply>
  reject: (id: string) => Promise<ZernioReply>
}

/** How long the read of the values before a confirm may take. */
const COMPARE_MS = 20_000

const notConfirmed = (status: number, why: string): ZernioReply => ({
  status,
  body: { error: `Not confirmed. ${why}`, code: status === 409 ? 'invalid_resource_state' : 'temporarily_unavailable' },
})

const cursorOf = (value: unknown) => (typeof value === 'string' ? value : undefined)
const cursorQuery = (cursor?: string) => (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '')

/** The way back to v1 (`MCP_ZERNIO_URL`, docs/internals/agent-api.md). */
function v1Changes(call: ZernioCall): ChangesApi {
  return {
    summaries: async (cursor) => {
      const list = await call(`${ZERNIO_V1_CHANGES}?limit=${LIST_LIMIT}${cursorQuery(cursor)}`, 'GET')
      const body = list.body as { changes?: Json[]; nextCursor?: unknown } | null
      return list.status === 200 && Array.isArray(body?.changes) ? { rows: body.changes, cursor: cursorOf(body.nextCursor) } : list
    },
    detail: async (summary) => {
      const read = await call(`${ZERNIO_V1_CHANGES}/${String(summary.id)}`, 'GET')
      const change = (read.body as { change?: Json } | null)?.change
      // Decided between the two reads.
      if (read.status === 404 || (change?.status !== undefined && change.status !== 'staged')) return null
      if (read.status !== 200 || !change || !Array.isArray(change.diff)) return { ...summary, diff: [], unread: true }
      const { diff: own, type, targetId, accountId, adAccountId, body, request } = change
      const diff = v1DiffOf(change)
      const version = versionOf([diff, type, targetId, accountId, adAccountId, own, body, request])
      // The list gives the summary; a read by the id alone takes it from the change.
      return { ...('type' in summary ? {} : change), ...summary, diff, version }
    },
    // v1 does not say it without more reads: no change is named in another chat.
    campaigns: async () => [],
    approve: async (id, deadline) => {
      const reply = await call(`${ZERNIO_V1_CHANGES}/${id}/confirm`, 'POST', {
        body: '{}',
        timeoutMs: Math.max(1, deadline - Date.now()),
      }).catch(() => NO_ANSWER)
      const receipt = reply.body as Json | null
      return reply.status < 400 && (reply.status !== 200 || !receipt || receipt.error) ? NOT_STATED : reply
    },
    reject: (id) => call(`${ZERNIO_V1_CHANGES}/${id}`, 'DELETE'),
  }
}

const NO_ANSWER: ZernioReply = {
  status: 504,
  body: { error: 'Zernio did not answer, so this change may be on the ad network. Check the ad account before you stage it again.' },
}

/**
 * The codes of a failed job whose write may be done all the same: Zernio stopped before it knew, or lost the connection in the middle. A
 * write that the ad network refused has a code of its own.
 */
const UNKNOWN_JOB_CODES: readonly unknown[] = ['outcome_unknown', 'job_abandoned', 'internal_error', 'temporarily_unavailable']

/** Zernio took the confirm and did not say how it ended: never told as done. */
const NOT_STATED: ZernioReply = {
  status: 504,
  body: { error: 'Zernio did not say if this change is done. Check the ad account before you stage it again.' },
}

/** How long an approve may take, the confirm and the wait for its job together: the web app gives up after 120 s. */
const APPROVE_MS = 100_000
const JOB_POLL_MS = 3_000
const JOB_READ_MS = 10_000

function v2Changes(call: ZernioCall, { now, sleep }: Clock, known: KnownIds): ChangesApi {
  const changes = `${ZERNIO_V2}/ads/changes`
  const refused = (reply: ZernioReply): ZernioReply => ({ status: reply.status, body: wireErrorOf(reply.body) })

  // An object's platform ids never change, and the panel reads the list again every 30 s.
  const readIds: ReadPlatformIds = (path, zernioId) => {
    const key = `${path}/${zernioId}`
    const cached = known.get(key)
    if (cached) return cached
    const read = call(`${ZERNIO_V2}/${key}`, 'GET')
      .then(({ status, body }) => {
        const row = (status === 200 ? body : null) as Json | null
        const id = row?.[PLATFORM_ID_FIELD[path]]
        const text = (value: unknown) => (typeof value === 'string' ? value : null)
        return row ? { id: text(id), adAccountId: text(row.platformAdAccountId), campaignId: text(row.platformCampaignId) } : null
      })
      .catch(() => null)
    known.set(key, read)
    void read.then((ids) => {
      if (!ids) known.delete(key)
    })
    return read
  }

  const readBidding: ReadBidding = (campaignId) =>
    call(`${ZERNIO_V2}/campaigns/${encodeURIComponent(campaignId)}/bidding`, 'GET')
      .then(({ status, body }) => (status === 200 ? (body as Json | null) : null))
      .catch(() => null)

  /** A write Zernio answered as done: refused when some of its items failed, since Zernio answers 200 for those too. */
  const done = (body: unknown, result: unknown): ZernioReply => {
    const failure = partFailureOf(result)
    return failure ? { status: 409, body: failure } : { status: 200, body }
  }

  /** The job of a confirmed change: done, failed, or still running at the deadline. */
  const outcomeOfJob = async (jobId: string, deadline: number): Promise<ZernioReply> => {
    while (now() < deadline) {
      // Zernio has the change by now, so a read that fails is tried again: it says nothing about the write.
      const reply = await call(`${ZERNIO_V2}/jobs/${jobId}`, 'GET', { timeoutMs: JOB_READ_MS }).catch(() => null)
      const job = (reply?.status === 200 ? reply.body : null) as { status?: unknown; errors?: unknown; result?: unknown } | null
      if (job?.status === 'succeeded') return done(job, job.result)
      if (job?.status === 'failed') {
        const errors = Array.isArray(job.errors) ? job.errors : []
        if (errors.some((error) => UNKNOWN_JOB_CODES.includes((error as Json | null)?.code)))
          return {
            status: 504,
            body: {
              error: 'Zernio does not know if this change is done. Check the ad account before you stage it again.',
              code: 'change_outcome_unknown',
              details: { jobId },
            },
          }
        const reasons = errors
          .map((error) => (error as Json | null)?.message)
          .map((said) => relayedReason({ where: `ad change, job ${jobId}`, said }))
          .filter((words) => words !== null)
        const shown = reasons.filter((_, at) => fits(reasons.slice(0, at + 1), 480))
        if (shown.length < reasons.length)
          console.error(
            `ad change, job ${jobId}, reasons that are too long to show: ${errorForLog(reasons.slice(shown.length).join('; '))}`,
          )
        return {
          status: 502,
          body: {
            error: `The ad network write failed: ${shown.join('; ') || (reasons.length > 0 ? 'the reason is too long to show here' : 'Zernio gave no plain reason')}. Check the ad account: part of it may be done.`,
            // What Zernio says that the write left on the ad network.
            details: { ...((errors[0] as Json | null)?.details as Json | undefined), jobId },
          },
        }
      }
      await sleep(JOB_POLL_MS)
    }
    return {
      status: 504,
      body: {
        error: 'Zernio accepted this change and is still writing it. Check the ad account in a few minutes before you stage it again.',
        details: { jobId },
      },
    }
  }

  return {
    summaries: async (cursor) => {
      const list = await call(`${changes}?status=staged&limit=${LIST_LIMIT}${cursorQuery(cursor)}`, 'GET')
      const body = list.body as { data?: Json[]; pagination?: { nextCursor?: unknown } } | null
      return list.status === 200 && Array.isArray(body?.data)
        ? { rows: body.data, cursor: cursorOf(body.pagination?.nextCursor) }
        : refused(list)
    },
    detail: async (summary) => {
      const { status, body } = await call(`${changes}/${String(summary.id)}`, 'GET')
      const change = body as Json | null
      if (status === 404 || (status === 200 && change?.status !== 'staged')) return null
      if (status === 200 && change) return wireChangeOf(change, { readIds, readBidding })
      // Never an empty diff here: the panel reads one as "nothing changes".
      const unread = {
        field: 'values not read',
        before: null,
        after: `Zernio did not answer (${status}). Reload before you publish.`,
        beforeAvailable: false,
      }
      return { ...(await wireChangeOf(summary, { readIds, readBidding })), diff: [unread], unread: true, version: undefined }
    },
    campaigns: async (id) => {
      const { status, body } = await call(`${changes}/${id}`, 'GET')
      return status === 200 && body ? campaignsOfChange(body as Json, readIds) : null
    },
    approve: async (id, deadline) => {
      let reply: ZernioReply
      try {
        // The operation takes no body.
        reply = await call(`${changes}/${id}/confirm`, 'POST', { timeoutMs: Math.max(1, deadline - now()) })
      } catch {
        return NO_ANSWER
      }
      if (reply.status >= 400) return refused(reply)
      const answer = reply.body as Json | null
      if (reply.status === 202 && isJobId(answer?.id)) return outcomeOfJob(answer.id, deadline)
      return answer?.status === 'confirmed' ? done(answer, answer.result) : NOT_STATED
    },
    reject: async (id) => {
      const reply = await call(`${changes}/${id}`, 'DELETE')
      return reply.status >= 400 ? refused(reply) : reply
    },
  }
}
