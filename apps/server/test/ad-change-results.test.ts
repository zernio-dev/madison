import assert from 'node:assert/strict'
import { test } from 'node:test'
import { restoreWaits, resultMemory, resultReader, savedWaits } from '../src/ad-change-results.ts'
import { adChangesClient, confirmTurns } from '../src/ad-changes.ts'
import { wireChangeOf } from '../src/ad-changes-v2.ts'

type Json = Record<string, unknown>
type Answer = { status: number; body?: unknown } | null
const idOf = (letter: string) => letter.repeat(24)
const [A, B] = [idOf('a'), idOf('b')]
const ACCOUNT = 'act_1000001'
const MINUTE = 60_000

const create = (id: string, over: Json = {}): Json => ({
  id,
  operation: 'createAd',
  status: 'staged',
  adAccountId: ACCOUNT,
  accountId: 'login',
  platform: 'facebook',
  target: { type: 'ad', id: null, name: null },
  creates: true,
  job: null,
  result: null,
  error: null,
  leftBehind: [],
  createdAt: '2026-01-01T10:00:00.000Z',
  input: { params: {}, query: {}, body: { name: `Ad ${id[0]}` } },
  diff: null,
  ...over,
})
const seenOf = async (change: Json) =>
  (await wireChangeOf(change, { readIds: async () => null, readBidding: async () => null })).version as string

/**
 * A made-up Zernio that takes each confirm as a job. A job runs until the test ends it, or for `runs` of its clock. `refuse`: what a path
 * answers in place of its record; null is no answer at all.
 */
function madeUp({ runs = Infinity }: { runs?: number } = {}) {
  let time = 1_700_000_000_000
  let answersAfter = 0
  const changes = new Map<string, Json>()
  const jobs = new Map<string, { startedAt: number; end: Json | null }>()
  const refuse = new Map<string, Answer>()
  const calls: string[] = []
  const answer = ({ status, body }: { status: number; body?: unknown }) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status })
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).slice('https://api.zernio.com/v2'.length)
    const key = `${init?.method} ${path}`
    calls.push(key)
    time += answersAfter
    if (refuse.has(key)) {
      const planned = refuse.get(key)
      if (!planned) throw new TypeError('fetch failed')
      return answer(planned)
    }
    const [, kind, , changeId = ''] = path.split('/')
    if (kind === 'jobs') {
      const jobId = path.split('/')[2]!
      const job = jobs.get(jobId)
      if (!job) return answer({ status: 404, body: { error: { code: 'endpoint_not_found', message: 'Job not found' } } })
      const ended = job.end ?? (time - job.startedAt >= runs ? { status: 'succeeded', result: {} } : { status: 'running' })
      return answer({ status: 200, body: { id: jobId, type: 'ad_create', errors: [], result: null, ...ended } })
    }
    const change = changes.get(changeId)
    if (!change) return answer({ status: 404, body: { error: { code: 'resource_not_found', message: 'not found' } } })
    if (!path.endsWith('/confirm')) return answer({ status: 200, body: change })
    const jobId = `job_${changeId[0]}`
    jobs.set(jobId, { startedAt: time, end: null })
    changes.set(changeId, { ...change, status: 'confirmed', job: { id: jobId } })
    return answer({ status: 202, body: { id: jobId, status: 'queued', type: 'ad_create' } })
  }) as typeof fetch
  /** One service; another one from the same Zernio is the service after a restart. */
  const service = () =>
    adChangesClient({
      apiKey: 'sk_test',
      fetchImpl,
      clock: { now: () => time, sleep: async (ms) => void (time += ms) },
      turn: confirmTurns(),
      memory: resultMemory(),
    })
  return {
    calls,
    changes,
    jobs,
    refuse,
    service,
    now: () => time,
    slow: (ms: number) => void (answersAfter = ms),
    pass: (ms: number) => void (time += ms),
    end: (jobId: string, end: Json) => void (jobs.get(jobId)!.end = end),
    stage: (...staged: Json[]) => staged.forEach((change) => changes.set(String(change.id), change)),
    count: (start: string) => calls.filter((call) => call.startsWith(start)).length,
  }
}
const confirm = async (client: ReturnType<ReturnType<typeof madeUp>['service']>, change: Json) =>
  client.decide(String(change.id), 'approve', await seenOf(change))
const codeOf = (reply: { body: unknown }) => (reply.body as { code?: string }).code
const BUSY = { code: 'rate_limited', message: 'Another ad write to Meta ad account act_1 is still in progress: creates run one at a time.' }

test('a long job: the confirm answers soon that it is in progress, and the end is read later', async () => {
  const zernio = madeUp({ runs: 10 * MINUTE })
  zernio.stage(create(A))
  const client = zernio.service()
  const before = zernio.now()
  const reply = await confirm(client, create(A))
  assert.equal(reply.status, 504)
  assert.equal(codeOf(reply), 'change_in_progress')
  assert.deepEqual((reply.body as Json).details, { jobId: 'job_a' })
  assert.ok(zernio.now() - before <= 15_000)

  const one = { changeId: A, jobId: 'job_a' }
  zernio.pass(100_000)
  assert.deepEqual(await client.results([one]), [{ changeId: A, state: 'in_progress', jobId: 'job_a' }])
  zernio.pass(7 * MINUTE)
  assert.equal((await client.results([one]))[0]?.state, 'in_progress')
  zernio.pass(2 * MINUTE)
  assert.deepEqual(await client.results([one]), [{ changeId: A, state: 'done' }])
  const reads = zernio.calls.length
  zernio.pass(5 * MINUTE)
  assert.deepEqual(await client.results([one]), [{ changeId: A, state: 'done' }])
  assert.equal(zernio.calls.length, reads, 'an answer that ended is asked for once')
})

test('after a restart, and from an old record with no job, the change names its job', async () => {
  const zernio = madeUp()
  zernio.stage(create(A))
  await confirm(zernio.service(), create(A))
  const restarted = zernio.service()
  assert.deepEqual(await restarted.results([{ changeId: A }]), [{ changeId: A, state: 'in_progress', jobId: 'job_a' }])
  zernio.pass(MINUTE)
  zernio.end('job_a', { status: 'failed', errors: [{ code: 'invalid_field_value', message: 'The image is too small' }] })
  const read = zernio.count('GET /ads/changes')
  assert.deepEqual(await restarted.results([{ changeId: A }]), [
    { changeId: A, state: 'failed', reason: 'The image is too small. Check the ad account.' },
  ])
  assert.equal(zernio.count('GET /ads/changes'), read, 'the job is known by now')
})

test('a failed job says why in our words, and that nothing was created only when its clean-up says so', async () => {
  const zernio = madeUp()
  zernio.stage(create(A))
  await confirm(zernio.service(), create(A))
  const reasonOf = async (error: Json, type = 'ad_create') => {
    zernio.end('job_a', { type, status: 'failed', errors: [error] })
    const [result] = await zernio.service().results([{ changeId: A, jobId: 'job_a' }])
    assert.equal(result?.state, 'failed')
    return (result as { reason: string }).reason
  }
  const made = (...cleanups: string[]) => ({
    details: { stage: 'ad', createdObjects: cleanups.map((cleanup) => ({ type: cleanup === 'kept' ? 'image' : 'ad', id: '1', cleanup })) },
  })
  const another = 'Another ad was still being created in this ad account.'
  assert.equal(await reasonOf({ ...BUSY, ...made() }), `${another} Nothing was created. Ask Madison to make it again.`)
  assert.equal(await reasonOf({ ...BUSY, ...made('deleted', 'deleted') }), `${another} Nothing was created. Ask Madison to make it again.`)
  assert.equal(await reasonOf({ ...BUSY, ...made('deleted', 'kept') }), `${another} No ad was created. Ask Madison to make it again.`)
  assert.equal(
    await reasonOf({ ...BUSY, ...made('left_behind', 'deleted') }),
    `${another} A part of it is in the ad account. Check the ad account.`,
  )
  const keptAd = { details: { createdObjects: [{ type: 'ad', id: '1', cleanup: 'kept' }] } }
  assert.equal(await reasonOf({ ...BUSY, ...keptAd }), `${another} Check the ad account.`, 'the ad can be there')
  assert.equal(
    await reasonOf({ code: 'meta_security_check_required', message: 'Meta holds it (code 31).', ...made() }),
    'Facebook asks the person who connected this account for a security check. Do it on facebook.com, then ask Madison to make the change again. Nothing was created.',
  )
  // After an error of the ad network the last write can be there, and no list has it.
  const refused = { code: 'platform_api_error', message: 'The ad network had an error.' }
  for (const cleanups of [[], ['deleted'], ['kept']])
    assert.equal(await reasonOf({ ...refused, ...made(...cleanups) }), `${refused.message} Check the ad account.`)
  assert.equal(
    await reasonOf({ ...refused, ...made('left_behind') }),
    `${refused.message} A part of it is in the ad account. Check the ad account.`,
  )
  // Where a part can be there, nothing says to make it again.
  const held = { code: 'meta_security_check_required', message: 'Meta holds it (code 31).' }
  const check = 'Facebook asks the person who connected this account for a security check. Do it on facebook.com.'
  assert.equal(await reasonOf({ ...held, ...made('left_behind') }), `${check} A part of it is in the ad account. Check the ad account.`)
  assert.equal(await reasonOf(held), `${check} Check the ad account.`)
  const unconfirmed = { details: { ...made().details, unconfirmedWrite: { type: 'ad' } } }
  assert.equal(await reasonOf({ ...BUSY, ...unconfirmed }), `${another} Check the ad account.`)
  assert.equal(await reasonOf({ ...BUSY, ...made('deleted', 'something new') }), `${another} Check the ad account.`)
  assert.equal(await reasonOf(BUSY), `${another} Check the ad account.`, 'the refusal alone proves nothing')
  assert.equal(await reasonOf({ ...BUSY, ...made() }, 'ad_duplicate'), `${another} Check the ad account.`)
  assert.equal(
    await reasonOf({ code: 'rate_limited', message: 'Too many ad writes to Meta ad account act_1: at most 30.', ...made() }),
    'Too many ads were created in this ad account in a short time. Nothing was created. Ask Madison to make it again.',
  )
  assert.equal(
    await reasonOf({ code: 'rate_limited', message: 'Meta refused it with a security hold (code 31).', ...made() }),
    'There were too many requests in a short time. Nothing was created. Ask Madison to make it again.',
  )
  assert.equal(
    await reasonOf({ code: 'invalid_field_value', message: BUSY.message, ...made() }),
    `${BUSY.message} Nothing was created. Ask Madison to make it again.`,
    'the start of the text counts only with its code',
  )
  assert.equal(
    await reasonOf({ code: 'x', message: '{"raw":1}', ...made() }),
    'Zernio gave no plain reason. Nothing was created. Ask Madison to make it again.',
  )
})

test('a job that Zernio does not know the end of, or that is gone, is unknown and not asked for again', async () => {
  for (const code of ['outcome_unknown', 'job_abandoned', 'internal_error', 'temporarily_unavailable']) {
    const zernio = madeUp()
    zernio.stage(create(A))
    await confirm(zernio.service(), create(A))
    zernio.end('job_a', { status: 'failed', errors: [{ code, message: 'It may be done' }] })
    assert.deepEqual(await zernio.service().results([{ changeId: A }]), [{ changeId: A, state: 'unknown' }], code)
  }
  const zernio = madeUp()
  const client = zernio.service()
  zernio.stage(create(B, { status: 'confirmed', job: { id: 'job_gone' } }))
  const both = [{ changeId: A }, { changeId: B }]
  assert.deepEqual(await client.results(both), [
    { changeId: A, state: 'unknown' },
    { changeId: B, state: 'unknown' },
  ])
  const reads = zernio.calls.length
  zernio.pass(24 * 60 * MINUTE)
  await client.results(both)
  assert.equal(zernio.calls.length, reads)
})

test('a change without a job says itself how it ended', async () => {
  const stateOf = async (over: Json) => {
    const zernio = madeUp()
    zernio.stage(create(A, over))
    return (await zernio.service().results([{ changeId: A }]))[0]
  }
  const is = (state: string, reason?: string) => ({ changeId: A, state, ...(reason ? { reason } : {}) })
  assert.deepEqual(await stateOf({ status: 'confirmed' }), is('done'))
  assert.deepEqual(await stateOf({ status: 'confirming' }), is('in_progress'))
  for (const status of ['staged', 'pending_approval', 'rejected', 'expired'])
    assert.deepEqual(await stateOf({ status }), is('not_sent'), status)
  const error = { code: 'invalid_field_value', message: 'The budget is too low.' }
  assert.deepEqual(await stateOf({ status: 'failed', error }), is('failed', 'The budget is too low. Check the ad account.'))
  assert.deepEqual(await stateOf({ status: 'failed', error, creates: false }), is('failed', 'The budget is too low.'))
  assert.deepEqual(
    await stateOf({ status: 'failed', error, leftBehind: [{ type: 'campaign', id: '1' }] }),
    is('failed', 'The budget is too low. A part of it is in the ad account. Check the ad account.'),
  )
  // Where a part can be there, nothing says to make it again.
  const held = { status: 'failed', error: { code: 'meta_security_check_required', message: 'Meta holds it (code 31).' } }
  const check = 'Facebook asks the person who connected this account for a security check. Do it on facebook.com'
  const leftBehind = [{ type: 'campaign', id: '1' }]
  assert.deepEqual(await stateOf(held), is('failed', `${check}. Check the ad account.`))
  assert.deepEqual(
    await stateOf({ ...held, creates: false, leftBehind }),
    is('failed', `${check}. A part of it is in the ad account. Check the ad account.`),
  )
  assert.deepEqual(await stateOf({ ...held, creates: false }), is('failed', `${check}, then ask Madison to make the change again.`))
  assert.deepEqual(await stateOf({ status: 'failed', error: { code: 'internal_error', message: 'x' } }), is('unknown'))
  assert.deepEqual(await stateOf({ status: 'something new' }), is('later'))
  const result = {
    data: [
      { id: 'r1', status: 'failed' },
      { id: 'r2', status: 'applied' },
    ],
  }
  assert.match(String(((await stateOf({ status: 'confirmed', result })) as unknown as { reason: string }).reason), /^1 of 2 items failed/)
})

test('without an answer the wait grows, and what was known stays', async () => {
  const zernio = madeUp()
  zernio.stage(create(A))
  const client = zernio.service()
  await confirm(client, create(A))
  const one = [{ changeId: A, jobId: 'job_a' }]
  assert.equal((await client.results(one))[0]?.state, 'in_progress')
  zernio.refuse.set('GET /jobs/job_a', null)
  const before = zernio.count('GET /jobs')
  for (let at = 0; at < 720; at += 1) {
    zernio.pass(5_000)
    assert.equal((await client.results(one))[0]?.state, 'in_progress')
  }
  const asked = zernio.count('GET /jobs') - before
  assert.ok(asked >= 14 && asked <= 18, `${asked} reads in an hour`)
  zernio.refuse.clear()
  zernio.end('job_a', { status: 'succeeded' })
  zernio.pass(30 * MINUTE)
  assert.equal((await client.results(one))[0]?.state, 'done')
})

test('a create that is refused at once is not to be made again: a part of it can be there', async () => {
  for (const creates of [true, false]) {
    const zernio = madeUp()
    const change = { ...create(A), creates }
    zernio.stage(change)
    const body = { error: { code: 'meta_security_check_required', message: 'Meta holds it (code 31).' } }
    zernio.refuse.set(`POST /ads/changes/${A}/confirm`, { status: 409, body })
    const { error } = (await confirm(zernio.service(), change)).body as { error: string }
    assert.match(error, /^Facebook asks the person who connected this account for a security check\. Do it on facebook\.com/)
    assert.equal(/ask Madison to make the change again\.$/.test(error), !creates, error)
  }
})

test('a confirm whose time is over is not sent, and goes the next time', async () => {
  const zernio = madeUp()
  zernio.stage(create(B))
  const client = zernio.service()
  // The read of the values alone takes too long.
  zernio.slow(80_000)
  const since = zernio.now()
  assert.deepEqual(await confirm(client, create(B)), {
    status: 503,
    body: {
      error: 'Not confirmed. Zernio was too slow, so nothing was sent. Try again in a minute.',
      code: 'temporarily_unavailable',
    },
  })
  assert.ok(zernio.now() - since < 100_000, `${zernio.now() - since} ms`)
  assert.equal(zernio.count('POST'), 0)
  zernio.slow(0)
  assert.equal(codeOf(await confirm(client, create(B))), 'change_in_progress')
  assert.equal(zernio.count('POST'), 1)
})

test('a caller that sleeps between two calls keeps the waits, so it does not ask more often', async () => {
  let time = 1_700_000_000_000
  let reads = 0
  let saved: string | null = null
  /** One call of a caller that forgot everything but the saved text. */
  const look = async (isBack = false) => {
    const memory = resultMemory()
    restoreWaits(memory, saved)
    const read = resultReader({
      memory,
      now: () => time,
      readChange: async () => undefined,
      readJob: async () => {
        reads += 1
        return isBack ? { status: 'succeeded' } : undefined
      },
    })
    const result = await read({ changeId: A, jobId: 'job_a' })
    saved = savedWaits(memory)
    return result.state
  }
  for (let second = 0; second < 600; second += 5) {
    assert.equal(await look(), 'later')
    time += 5_000
  }
  assert.ok(reads <= 7, `${reads} reads in ten minutes`)
  time += 60 * MINUTE
  assert.equal(await look(true), 'done')
  assert.equal(saved, null)
  // The text has only the reads that the limit still counts.
  const memory = resultMemory()
  memory.kept.set(A, { state: { state: 'later' }, asked: time, next: time, since: time, misses: 1 })
  memory.reads.push(time - 2 * MINUTE, time - 30_000, time)
  assert.deepEqual(JSON.parse(savedWaits(memory)!).reads, [time - 30_000, time])
})

test('all pages together ask at most 20 times in a minute', async () => {
  const zernio = madeUp()
  const ids = Array.from({ length: 50 }, (_, at) => at.toString(16).padStart(24, '0'))
  zernio.stage(...ids.map((id) => create(id, { status: 'confirmed', job: { id: `job_${id.slice(-3)}` } })))
  for (const id of ids) zernio.jobs.set(`job_${id.slice(-3)}`, { startedAt: zernio.now(), end: null })
  const client = zernio.service()
  const all = ids.map((changeId, at) => (at < 5 ? { changeId, jobId: `job_${changeId.slice(-3)}` } : { changeId }))
  let most = 0
  for (let minute = 0; minute < 10; minute += 1) {
    const before = zernio.calls.length
    // Three pages, every five seconds.
    for (let turn = 0; turn < 12; turn += 1) {
      await Promise.all([client.results(all), client.results(all), client.results(all)])
      zernio.pass(5_000)
    }
    most = Math.max(most, zernio.calls.length - before)
  }
  assert.ok(most <= 25, `${most} reads in a minute`)
  assert.ok(most >= 15, 'the limit is used')
})

test('in a long list the one that was not read for the longest time is read first', async () => {
  const zernio = madeUp()
  const ids = Array.from({ length: 50 }, (_, at) => at.toString(16).padStart(24, '0'))
  const jobOf = (id: string) => `job_${id.slice(-3)}`
  for (const id of ids) zernio.jobs.set(jobOf(id), { startedAt: zernio.now(), end: null })
  const client = zernio.service()
  const all = ids.map((changeId) => ({ changeId, jobId: jobOf(changeId) }))
  for (let turn = 0; turn < 48; turn += 1) {
    const states = await client.results(all)
    assert.deepEqual(
      states.map(({ changeId }) => changeId),
      ids,
      'the answer has the order of the question',
    )
    zernio.pass(5_000)
  }
  for (const id of ids) assert.ok(zernio.count(`GET /jobs/${jobOf(id)}`) >= 1, `${id} was read`)
})

test('a second create of the same ad account is sent at once: Zernio makes one after the other', async () => {
  const zernio = madeUp({ runs: 10 * MINUTE })
  zernio.stage(create(A), create(B))
  const client = zernio.service()
  assert.equal(codeOf(await confirm(client, create(A))), 'change_in_progress')
  assert.equal(codeOf(await confirm(client, create(B))), 'change_in_progress')
  assert.equal(zernio.count('POST'), 2)
})

test('a second confirm of a change that did not take the first time has its own end', async () => {
  const zernio = madeUp()
  zernio.stage(create(A))
  const client = zernio.service()
  zernio.refuse.set(`POST /ads/changes/${A}/confirm`, { status: 503, body: { error: { code: 'temporarily_unavailable', message: 'No' } } })
  await confirm(client, create(A))
  assert.deepEqual(await client.results([{ changeId: A }]), [{ changeId: A, state: 'not_sent' }])
  zernio.refuse.clear()
  assert.equal(codeOf(await confirm(client, create(A))), 'change_in_progress')
  const [now] = await client.results([{ changeId: A, jobId: 'job_a' }])
  assert.equal(now?.state, 'in_progress')
})

test('a direct refusal for a busy ad account has our words too', async () => {
  const zernio = madeUp()
  zernio.stage(create(A))
  zernio.refuse.set(`POST /ads/changes/${A}/confirm`, { status: 429, body: { error: BUSY } })
  const reply = await confirm(zernio.service(), create(A))
  assert.equal(reply.status, 429)
  assert.equal((reply.body as Json).error, 'Another ad was still being created in this ad account.')
  assert.equal(reply.changeStatus, 'staged')
})
