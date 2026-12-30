import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adChangeBatches, type MayGo } from '../src/ad-change-batches.ts'
import { resultMemory } from '../src/ad-change-results.ts'
import { adChangesClient, confirmTurns } from '../src/ad-changes.ts'
import { wireChangeOf } from '../src/ad-changes-v2.ts'
import { accountOf, pointsOf } from '../src/ad-create-points.ts'
import { Store } from '../src/store.ts'

type Json = Record<string, unknown>
const SECOND = 1_000
const MINUTE = 60 * SECOND
const [ONE, TWO] = ['act_1000001', 'act_1000002']
const PICTURE = { imageUrl: 'https://media.example.com/a.png' }
const VIDEO = { video: { url: 'https://media.example.com/a.mp4' } }

let made = 0
const ad = (body: Json = PICTURE, over: Json = {}): Json => {
  made += 1
  return {
    id: made.toString(16).padStart(24, '0'),
    operation: 'createAdAccountAd',
    status: 'staged',
    adAccountId: ONE,
    accountId: 'login',
    platform: 'facebook',
    target: { type: 'ad', id: null, name: null },
    creates: true,
    job: null,
    result: null,
    error: null,
    leftBehind: [],
    createdAt: '2026-01-01T10:00:00.000Z',
    input: { params: {}, query: {}, body: { name: `Ad ${made}`, ...body } },
    diff: null,
    ...over,
  }
}
const edit = (over: Json = {}): Json =>
  ad({}, { operation: 'updateCampaign', creates: false, input: { params: {}, query: {}, body: { budget: made } }, ...over })
const ads = (count: number, body: Json = PICTURE, over: Json = {}) => Array.from({ length: count }, () => ad(body, over))
const idOf = (change: Json) => String(change.id)
const seenOf = async (change: Json) =>
  (await wireChangeOf(change, { readIds: async () => null, readBidding: async () => null })).version as string

type Row = { id: string; outcome: string; jobId: string | null; error: Json | null }
type Call = { ids: string[]; key: string; token: string; at: number; jobId: string }

/**
 * A made-up Zernio with both levels of jobs. A call for several changes is one job, which confirms them when the test says so (`work`) or at once.
 * Each ad then has a job of its own; one ad account makes one ad at a time, for `makes` ms each.
 */
function madeUp({ makes = 30 * SECOND, isSlow = false }: { makes?: number; isSlow?: boolean } = {}) {
  let time = 1_767_000_000_000
  const changes = new Map<string, Json>()
  const calls: Call[] = []
  const keys = new Map<string, Call>()
  const batchJobs = new Map<string, Json>()
  const adJobs = new Map<string, { changeId: string; account: string; end: number; result: Json | null }>()
  const asked: string[] = []
  /** What the next answers to a call for several changes are; `lost`: Zernio takes it, and the answer does not come. */
  const next: ('lost' | 'nothing' | { status: number; body: Json })[] = []
  /** What Zernio answers for one change in place of its confirm. */
  const refuse = new Map<string, Partial<Row>>()
  /** Zernio does not give these changes now. */
  const unread = new Set<string>()
  let isOut = false

  const confirmOne = (id: string): Row => {
    const change = changes.get(id)
    if (!change) return { id, outcome: 'not_found', jobId: null, error: null }
    if (change.status !== 'staged') return { id, outcome: 'not_staged', jobId: null, error: null }
    const planned = refuse.get(id)
    if (planned) return { id, outcome: 'failed', jobId: null, error: null, ...planned }
    if (!change.creates) {
      changes.set(id, { ...change, status: 'confirmed', result: {} })
      return { id, outcome: 'confirmed', jobId: null, error: null }
    }
    const account = String(change.adAccountId)
    const last = Math.max(time, ...[...adJobs.values()].filter((job) => job.account === account).map(({ end }) => end))
    const jobId = `job_ad${id.replace(/^0+/, '')}`
    adJobs.set(jobId, { changeId: id, account, end: last + makes, result: null })
    changes.set(id, { ...change, status: 'confirmed', job: { id: jobId } })
    return { id, outcome: 'confirmed', jobId, error: null }
  }
  const work = (call: Call, over: Json = {}) =>
    batchJobs.set(call.jobId, {
      id: call.jobId,
      type: 'ad_change_confirmations',
      status: 'succeeded',
      result: { data: call.ids.map(confirmOne) },
      errors: [],
      ...over,
    })
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).slice('https://api.zernio.com/v2'.length)
    const headers = init?.headers as Record<string, string>
    asked.push(`${init?.method} ${path}`)
    if (isOut) throw new TypeError('fetch failed')
    if (path === '/ads/changes/confirmations') {
      const planned = next.shift()
      if (planned === 'nothing') throw new TypeError('fetch failed')
      if (planned && planned !== 'lost') return answer(planned.status, planned.body)
      const { ids } = JSON.parse(String(init?.body)) as { ids: string[] }
      const token = headers.authorization!
      const key = headers['idempotency-key']!
      assert.ok(key, 'a call has a key')
      assert.ok(ids.length <= 50 && new Set(ids).size === ids.length)
      let call = keys.get(`${token} ${key}`)
      if (!call) {
        call = { ids, key, token, at: time, jobId: `job_all${calls.length + 1}` }
        calls.push(call)
        keys.set(`${token} ${key}`, call)
        if (isSlow) batchJobs.set(call.jobId, { status: 'running' })
        else work(call)
      }
      assert.deepEqual(ids, call.ids, 'one key has one list')
      if (planned === 'lost') throw new TypeError('fetch failed')
      return answer(202, { id: call.jobId, type: 'ad_change_confirmations', status: 'queued' })
    }
    const [, kind, second, third] = path.split('/')
    if (kind === 'jobs') {
      const job = adJobs.get(second!)
      if (job) {
        const ended = job.result ?? (time >= job.end ? { status: 'succeeded', result: {} } : { status: 'running' })
        return answer(200, { id: second, type: 'ad_create', errors: [], result: null, ...ended })
      }
      const batchJob = batchJobs.get(second!)
      return batchJob ? answer(200, batchJob) : answer(404, { error: { code: 'resource_not_found', message: 'No such job' } })
    }
    const change = kind === 'ads' ? changes.get(third!) : undefined
    if (unread.has(third!)) return answer(500, { error: { code: 'internal_error', message: 'no' } })
    return change ? answer(200, change) : answer(404, { error: { code: 'resource_not_found', message: 'not found' } })
  }) as typeof fetch
  return {
    changes,
    calls,
    asked,
    next,
    refuse,
    adJobs,
    batchJobs,
    unread,
    work,
    fetchImpl,
    now: () => time,
    pass: (ms: number) => void (time += ms),
    goOut: (out: boolean) => void (isOut = out),
    stage: (staged: Json[]) => staged.forEach((change) => changes.set(idOf(change), change)),
    countOf: (id: string) => calls.filter(({ ids }) => ids.includes(id)).length,
    jobOf: (change: Json) => adJobs.get(`job_ad${idOf(change).replace(/^0+/, '')}`)!,
  }
}

type Zernio = ReturnType<typeof madeUp>

/** A Madison that sends for this Zernio. Another one with the same store is the one after a restart. */
function madison(
  zernio: Zernio,
  {
    store = new Store(':memory:'),
    token = 'sk_test',
    mayGo,
    size,
  }: { store?: Store; token?: string; mayGo?: MayGo; size?: { changes: number; points: number } } = {},
) {
  let isStopped = false
  const memory = resultMemory()
  const turn = confirmTurns()
  const client = adChangesClient({
    apiKey: token,
    fetchImpl: zernio.fetchImpl,
    clock: { now: zernio.now, sleep: async (ms) => zernio.pass(ms) },
    turn,
    memory,
  })
  const batches = adChangeBatches({
    store,
    client: async () => client,
    wake: () => {},
    log: () => {},
    now: zernio.now,
    ...(mayGo ? { mayGo } : {}),
    ...(size ? { size } : {}),
  })
  let batchId = ''
  const prepare = async (changes: Json[], over: { by?: string; chatId?: string } = {}) => {
    const asked = await Promise.all(changes.map(async (change) => ({ changeId: idOf(change), seen: await seenOf(change) })))
    const prepared = await batches.prepare({ changes: asked, ...over })
    assert.ok(!prepared.oneByOne)
    batchId = prepared.batchId
    return prepared
  }
  /** Runs all that is due until `until`, as the timer does. */
  const goOn = async (ms: number) => {
    const until = zernio.now() + ms
    for (;;) {
      const at = batches.nextAt()
      if (isStopped || at === null || at > until) break
      if (at > zernio.now()) zernio.pass(at - zernio.now())
      await batches.run()
    }
    if (zernio.now() < until) zernio.pass(until - zernio.now())
  }
  return {
    store,
    batches,
    prepare,
    goOn,
    batchId: () => batchId,
    confirm: async (changes: Json[], over?: { by?: string; chatId?: string }) => {
      const prepared = await prepare(changes, over)
      assert.equal(batches.start(prepared.batchId), true)
      await batches.run()
      return prepared
    },
    /** How the changes stand, asked until every one was read. */
    states: async (changes: Json[], id = batchId) => {
      let states: string[] = []
      for (let look = 0; look < 8; look += 1) {
        const results = await batches.results(changes.map((change) => ({ changeId: idOf(change), batchId: id })))
        states = results.map(({ state }) => state)
        if (!states.includes('later')) break
        zernio.pass(20 * SECOND)
      }
      return states
    },
    reasonOf: async (change: Json, id = batchId) => {
      const [result] = await batches.results([{ changeId: idOf(change), batchId: id }])
      return result && 'reason' in result ? result.reason : undefined
    },
  }
}
const count = (states: string[]) =>
  Object.fromEntries([...new Set(states)].map((state) => [state, states.filter((one) => one === state).length]))

test('one click is one call with all changes in their order, and each ad is done only when its own job is', async () => {
  const zernio = madeUp()
  const changes = [edit(), ...ads(3)]
  zernio.stage(changes)
  const app = madison(zernio)
  const prepared = await app.prepare(changes)
  assert.equal(zernio.calls.length, 0, 'nothing is sent before the start')
  assert.ok(prepared.accepted.every(({ waits }) => !waits))
  assert.equal(app.batches.start(prepared.batchId), true)
  assert.equal(app.batches.start(prepared.batchId), true, 'a second start changes nothing')
  await app.batches.run()
  assert.deepEqual(
    zernio.calls.map(({ ids }) => ids),
    [changes.map(idOf)],
  )
  assert.deepEqual(
    await app.states(changes),
    Array.from({ length: 4 }, () => 'in_progress'),
  )
  await app.goOn(3 * SECOND)
  assert.deepEqual(await app.states(changes), ['done', 'in_progress', 'in_progress', 'in_progress'])
  await app.goOn(32 * SECOND)
  assert.deepEqual(await app.states(changes), ['done', 'done', 'in_progress', 'in_progress'])
  await app.goOn(5 * MINUTE)
  assert.deepEqual(
    await app.states(changes),
    Array.from({ length: 4 }, () => 'done'),
  )
  assert.equal(app.batches.nextAt(), null, 'nothing is left to look at')
})

test('the points: a picture is 1, a video and all that is not known is 2, and what is no ad on Meta is 0', () => {
  const of = (over: Json, fields: string[]) =>
    pointsOf({ creates: true, platform: 'facebook', type: 'ad_create', diff: fields.map((field) => ({ field })), ...over })
  assert.equal(of({}, ['name', 'imageUrl']), 1)
  assert.equal(of({}, ['name', 'video.url', 'video.thumbnailUrl', 'imageUrl']), 2)
  assert.equal(of({}, ['creatives']), 2)
  assert.equal(of({}, ['name']), 2)
  assert.equal(of({ type: 'operation' }, ['objectStoryId']), 2)
  assert.equal(of({ type: 'campaign_create' }, ['name']), 0)
  assert.equal(of({ type: 'ad_set_create' }, ['name']), 0)
  assert.equal(of({ platform: 'google' }, ['imageUrl']), 0)
  assert.equal(of({ creates: false, type: 'campaign_update' }, ['budget']), 0)
  assert.equal(of({ creates: false, type: 'ad_update' }, ['creative.headline']), 2)
})

test('25 videos of one ad account: 10 in a call, and the next call goes only when those ads have ended', async () => {
  const zernio = madeUp({ makes: 60 * SECOND })
  const changes = ads(25, VIDEO)
  zernio.stage(changes)
  const app = madison(zernio)
  const { accepted } = await app.confirm(changes)
  assert.deepEqual(count(accepted.map(({ waits }) => String(waits))), { false: 10, true: 15 })
  // A job that runs is read again after some seconds only.
  await app.goOn(80 * SECOND)
  assert.deepEqual(count(await app.states(changes)), { done: 1, in_progress: 9, waiting: 15 })
  await app.goOn(60 * MINUTE)
  assert.deepEqual(
    zernio.calls.map(({ ids }) => ids.length),
    [10, 10, 5],
  )
  assert.deepEqual(
    zernio.calls.flatMap(({ ids }) => ids),
    changes.map(idOf),
  )
  // Ten ads of a minute each.
  for (const [at, call] of zernio.calls.entries()) if (at > 0) assert.ok(call.at - zernio.calls[at - 1]!.at >= 10 * MINUTE)
  assert.deepEqual(count(await app.states(changes)), { done: 25 })
})

test('a mix, with a small call: pictures, videos and edits keep their order in the ad account', async () => {
  const zernio = madeUp()
  const changes = [edit(), ad(PICTURE), ad(VIDEO), ad(PICTURE), edit(), ad(VIDEO), edit()]
  zernio.stage(changes)
  const app = madison(zernio, { size: { changes: 50, points: 3 } })
  await app.confirm(changes)
  await app.goOn(30 * MINUTE)
  const ids = changes.map(idOf)
  assert.deepEqual(
    zernio.calls.map((call) => call.ids),
    [ids.slice(0, 3), ids.slice(3)],
  )
  assert.deepEqual(count(await app.states(changes)), { done: 7 })
})

test('one ad that is larger than a call goes alone', async () => {
  const zernio = madeUp()
  const changes = ads(2, VIDEO)
  zernio.stage(changes)
  const app = madison(zernio, { size: { changes: 50, points: 1 } })
  await app.confirm(changes)
  await app.goOn(10 * MINUTE)
  assert.equal(zernio.calls.length, 2)
  assert.deepEqual(count(await app.states(changes)), { done: 2 })
})

test('two ad accounts in one click: the small one does not wait for the large one', async () => {
  const zernio = madeUp({ makes: 60 * SECOND })
  const large = ads(25, VIDEO)
  const small = ads(3, PICTURE, { adAccountId: TWO })
  zernio.stage([...large, ...small])
  const app = madison(zernio)
  await app.confirm([...large, ...small])
  assert.deepEqual(zernio.calls[0]!.ids, [...large.slice(0, 10), ...small].map(idOf))
  await app.goOn(4 * MINUTE)
  assert.deepEqual(count(await app.states(small)), { done: 3 })
  await app.goOn(60 * MINUTE)
  assert.deepEqual(count(await app.states(large)), { done: 25 })
})

test('120 edits: no more than 50 in a call, one call after the other', async () => {
  const zernio = madeUp({ isSlow: true })
  const changes = Array.from({ length: 120 }, () => edit())
  zernio.stage(changes)
  const app = madison(zernio)
  await app.confirm(changes)
  await app.goOn(5 * MINUTE)
  assert.equal(zernio.calls.length, 1, 'the job of the first call still runs')
  for (let at = 0; at < 3; at += 1) {
    zernio.work(zernio.calls[at]!)
    await app.goOn(MINUTE)
  }
  assert.deepEqual(
    zernio.calls.map(({ ids }) => ids.length),
    [50, 50, 20],
  )
})

test('a second click for the same ad account waits for the ads of the first one, and the same change is refused', async () => {
  const zernio = madeUp({ makes: 60 * SECOND })
  const [first, second] = [ads(10, VIDEO), ads(2, VIDEO)]
  zernio.stage([...first, ...second])
  const app = madison(zernio)
  await app.confirm(first)
  const { refused, accepted } = await app.confirm([first[0]!, ...second])
  assert.deepEqual(
    refused.map(({ changeId, status }) => [changeId, status]),
    [[idOf(first[0]!), 409]],
  )
  assert.deepEqual(
    accepted.map(({ waits }) => waits),
    [true, true],
  )
  assert.equal(zernio.calls.length, 1)
  await app.goOn(20 * MINUTE)
  assert.equal(zernio.calls.length, 2)
  assert.equal(zernio.countOf(idOf(first[0]!)), 1)
  assert.deepEqual(count(await app.states(second)), { done: 2 })
})

test('two clicks at the same moment send a change once', async () => {
  const zernio = madeUp()
  const changes = ads(3)
  zernio.stage(changes)
  const app = madison(zernio)
  const prepared = await Promise.all([app.prepare(changes), app.prepare(changes)])
  assert.deepEqual(prepared.map(({ accepted }) => accepted.length).toSorted(), [0, 3])
  for (const { batchId } of prepared) app.batches.start(batchId)
  await app.goOn(MINUTE)
  assert.equal(zernio.calls.length, 1)
})

test('a job that never ends does not hold the rest for ever, and is not told as done or failed', async () => {
  const zernio = madeUp({ makes: 10 * SECOND })
  const changes = ads(3, VIDEO)
  zernio.stage(changes)
  const app = madison(zernio, { size: { changes: 50, points: 2 } })
  await app.confirm(changes)
  zernio.jobOf(changes[0]!).result = { status: 'running' }
  await app.goOn(60 * MINUTE)
  assert.equal(zernio.calls.length, 1)
  await app.goOn(30 * MINUTE)
  assert.equal(zernio.calls.length, 3)
  assert.deepEqual(await app.states(changes), ['in_progress', 'done', 'done'])
  // Zernio ends a job that was lost.
  zernio.jobOf(changes[0]!).result = { status: 'failed', errors: [{ code: 'job_abandoned', message: 'It stopped' }] }
  await app.goOn(MINUTE)
  assert.deepEqual(await app.states(changes), ['unknown', 'done', 'done'])
})

test('a restart at each step: every change is sent once, and all of them go', async () => {
  const total = 9
  for (let stopAt = 0; stopAt < 40; stopAt += 1) {
    const zernio = madeUp({ makes: 10 * SECOND })
    const changes = ads(total, PICTURE)
    zernio.stage(changes)
    const store = new Store(':memory:')
    const size = { changes: 50, points: 3 }
    const before = madison(zernio, { store, size })
    const { batchId } = await before.prepare(changes)
    before.batches.start(batchId)
    // The process stops after so many looks.
    for (let look = 0; look < stopAt && before.batches.nextAt() !== null; look += 1) {
      zernio.pass(Math.max(0, before.batches.nextAt()! - zernio.now()))
      await before.batches.run()
    }
    const after = madison(zernio, { store, size })
    await after.goOn(30 * MINUTE)
    for (const change of changes) assert.equal(zernio.countOf(idOf(change)), 1, `stopped at ${stopAt}`)
    assert.deepEqual(count(await after.states(changes, batchId)), { done: total }, `stopped at ${stopAt}`)
  }
})

test('the process stops after the call was saved and before its answer: the same key again, and no second job', async () => {
  for (const isTaken of [true, false]) {
    const zernio = madeUp({ isSlow: true })
    const changes = ads(3)
    zernio.stage(changes)
    const store = new Store(':memory:')
    const before = madison(zernio, { store })
    zernio.next.push(isTaken ? 'lost' : 'nothing')
    const { batchId } = await before.confirm(changes)
    assert.deepEqual(count(await before.states(changes)), { in_progress: 3 })
    const after = madison(zernio, { store })
    await after.goOn(MINUTE)
    assert.equal(zernio.calls.length, 1)
    assert.equal(zernio.asked.filter((path) => path === 'POST /ads/changes/confirmations').length, 2)
    zernio.work(zernio.calls[0]!)
    await after.goOn(5 * MINUTE)
    assert.deepEqual(count(await after.states(changes, batchId)), { done: 3 })
  }
})

test('no answer came, and the login has a new token: the second job makes no ad again', async () => {
  const zernio = madeUp()
  const changes = ads(3)
  zernio.stage(changes)
  const store = new Store(':memory:')
  zernio.next.push('lost')
  const { batchId } = await madison(zernio, { store }).confirm(changes)
  assert.equal(zernio.adJobs.size, 3)
  const after = madison(zernio, { store, token: 'sk_new' })
  await after.goOn(5 * MINUTE)
  assert.equal(zernio.calls.length, 2)
  assert.notEqual(zernio.calls[0]!.token, zernio.calls[1]!.token)
  assert.equal(zernio.adJobs.size, 3, 'each ad has one job')
  assert.deepEqual(count(await after.states(changes, batchId)), { done: 3 })
})

test('no answer came, and a change has other values now: nothing is sent again, and each change is read', async () => {
  const zernio = madeUp()
  const changes = ads(2)
  zernio.stage(changes)
  zernio.next.push('nothing')
  const app = madison(zernio)
  await app.confirm(changes)
  zernio.stage([{ ...changes[1]!, input: { params: {}, query: {}, body: { name: 'Another name', ...PICTURE } } }])
  await app.goOn(10 * MINUTE)
  assert.equal(zernio.calls.length, 0)
  // Zernio can still have the call.
  assert.deepEqual(await app.states(changes), ['in_progress', 'in_progress'])
  await app.goOn(70 * MINUTE)
  assert.deepEqual(await app.states(changes), ['not_sent', 'not_sent'])
  assert.match((await app.reasonOf(changes[0]!))!, /confirm it again/)
})

test('Zernio is out: the call is tried some times, and then nothing is told that nobody knows', async () => {
  const zernio = madeUp()
  const changes = ads(2)
  zernio.stage(changes)
  const app = madison(zernio)
  const { batchId } = await app.prepare(changes)
  zernio.next.push('nothing')
  app.batches.start(batchId)
  await app.batches.run()
  zernio.goOut(true)
  await app.goOn(6 * 60 * MINUTE)
  assert.ok(zernio.asked.filter((path) => path.startsWith('POST')).length <= 10)
  assert.equal(app.batches.nextAt(), null)
  const states = (await app.batches.results(changes.map((change) => ({ changeId: idOf(change), batchId })))).map(({ state }) => state)
  assert.deepEqual(states, ['later', 'later'], 'never failed, and never done')
  zernio.goOut(false)
  await app.goOn(30 * MINUTE)
  assert.deepEqual(await app.states(changes), ['not_sent', 'not_sent'])
})

test('Zernio is out before the first call: nothing is sent, and all of it is staged again with the reason', async () => {
  const zernio = madeUp()
  const changes = ads(2)
  zernio.stage(changes)
  const app = madison(zernio)
  const { batchId } = await app.prepare(changes)
  zernio.goOut(true)
  app.batches.start(batchId)
  await app.goOn(2 * 60 * MINUTE)
  assert.ok(!zernio.asked.some((path) => path.startsWith('POST')))
  assert.deepEqual(await app.states(changes), ['not_sent', 'not_sent'])
  assert.match((await app.reasonOf(changes[0]!))!, /^Madison could not check it, so it was not sent/)
})

test('Zernio has too many requests: the same call goes later', async () => {
  const zernio = madeUp()
  const changes = ads(2)
  zernio.stage(changes)
  zernio.next.push({ status: 429, body: { error: { code: 'rate_limited', message: 'Too many requests' } } })
  const app = madison(zernio)
  await app.confirm(changes)
  await app.goOn(5 * MINUTE)
  assert.equal(zernio.calls.length, 1)
  assert.deepEqual(count(await app.states(changes)), { done: 2 })
})

test('a call that Zernio refuses: all of it is staged as before, with the reason, and the rest is not sent', async () => {
  const zernio = madeUp()
  const changes = ads(4)
  zernio.stage(changes)
  zernio.next.push({ status: 401, body: { error: { code: 'invalid_credentials', message: 'The API key is not valid' } } })
  const app = madison(zernio, { size: { changes: 50, points: 2 } })
  await app.confirm(changes)
  await app.goOn(5 * MINUTE)
  assert.equal(zernio.calls.length, 0)
  assert.deepEqual(count(await app.states(changes)), { not_sent: 4 })
  assert.match((await app.reasonOf(changes[3]!))!, /Check Zernio in Settings/)
  assert.equal(app.batches.isOnItsWay(idOf(changes[0]!)), false, 'a person can confirm it again')
})

test('what came of each change in the job of the call', async () => {
  const zernio = madeUp()
  const [moved, unsure, part, late, elsewhere, gone, fine] = ads(7) as [Json, Json, Json, Json, Json, Json, Json]
  const all = [moved, unsure, part, late, elsewhere, gone, fine]
  zernio.stage(all)
  zernio.refuse.set(idOf(moved), { error: { code: 'change_target_changed', message: 'raw words for a program {"a":1}' } })
  zernio.refuse.set(idOf(unsure), { error: { code: 'change_outcome_unknown', message: 'x' } })
  zernio.refuse.set(idOf(part), { error: { code: 'platform_api_error', message: 'The picture is too small.' } })
  zernio.refuse.set(idOf(late), { error: { code: 'temporarily_unavailable', message: 'x' } })
  const app = madison(zernio)
  const { batchId } = await app.prepare(all)
  // Between the click and the call.
  zernio.stage([{ ...elsewhere, status: 'rejected' }])
  zernio.changes.delete(idOf(gone))
  app.batches.start(batchId)
  await app.batches.run()
  zernio.stage([{ ...part, status: 'failed', error: { code: 'platform_api_error', message: 'The picture is too small.' } }])
  await app.goOn(5 * MINUTE)
  assert.deepEqual(await app.states(all), ['not_sent', 'unknown', 'failed', 'not_sent', 'failed', 'failed', 'done'])
  assert.equal(await app.reasonOf(moved), 'Its values changed on the ad network. Look at it, and confirm it again.')
  assert.equal(await app.reasonOf(part), 'The picture is too small. Check the ad account.')
  assert.equal(await app.reasonOf(elsewhere), 'It was not open any more, so Madison did not send it. Check it in Zernio.')
})

test('an ad whose own job failed is never made again, and says why', async () => {
  const zernio = madeUp()
  const changes = ads(3)
  zernio.stage(changes)
  const app = madison(zernio)
  await app.confirm(changes)
  zernio.jobOf(changes[0]!).result = {
    status: 'failed',
    errors: [{ code: 'outcome_unknown', message: 'It may have created what it was asked to.' }],
  }
  zernio.jobOf(changes[1]!).result = {
    status: 'failed',
    errors: [{ code: 'rate_limited', message: 'Another ad write to Meta ad account act_1 runs', details: { createdObjects: [] } }],
  }
  await app.goOn(2 * 60 * MINUTE)
  assert.deepEqual(await app.states(changes), ['unknown', 'failed', 'done'])
  assert.match((await app.reasonOf(changes[1]!))!, /Nothing was created/)
  assert.equal(zernio.calls.length, 1)
  assert.equal(zernio.adJobs.size, 3)
})

test('the job of a call fails half-way: what it did counts, the others are read, and no other call goes', async () => {
  const zernio = madeUp({ isSlow: true })
  const changes = ads(4)
  zernio.stage(changes)
  const app = madison(zernio, { size: { changes: 50, points: 3 } })
  await app.confirm(changes)
  const [call] = zernio.calls
  const whole = zernio.work({ ...call!, ids: call!.ids.slice(0, 1) }).get(call!.jobId)!
  zernio.work(
    { ...call!, ids: [] },
    {
      status: 'failed',
      result: null,
      errors: [{ code: 'internal_error', message: 'x', details: { confirmations: (whole.result as { data: Row[] }).data } }],
    },
  )
  await app.goOn(10 * MINUTE)
  assert.deepEqual(await app.states(changes), ['done', 'not_sent', 'not_sent', 'not_sent'])
  assert.equal(zernio.calls.length, 1)
})

test('Zernio has the job of a call no more, or it never ends: each change says itself how it stands', async () => {
  for (const isGone of [true, false]) {
    const zernio = madeUp()
    const changes = ads(2)
    zernio.stage(changes)
    const app = madison(zernio)
    await app.confirm(changes)
    if (isGone) zernio.batchJobs.clear()
    else zernio.batchJobs.set(zernio.calls[0]!.jobId, { status: 'running' })
    await app.goOn(80 * MINUTE)
    assert.deepEqual(await app.states(changes), ['done', 'done'])
  }
})

test('Stop takes back what Madison still holds: staged as before with no reason, and what Zernio has goes on', async () => {
  const zernio = madeUp()
  const changes = ads(6)
  zernio.stage(changes)
  const app = madison(zernio, { size: { changes: 50, points: 2 } })
  const { batchId } = await app.confirm(changes)
  const confirms = changes.map((change) => ({ changeId: idOf(change), batchId }))
  assert.deepEqual(app.batches.stop(confirms), changes.slice(2).map(idOf))
  assert.deepEqual(app.batches.stop(confirms), [])
  await app.goOn(20 * MINUTE)
  assert.equal(zernio.calls.length, 1)
  assert.deepEqual(await app.states(changes), ['done', 'done', 'not_sent', 'not_sent', 'not_sent', 'not_sent'])
  assert.equal(await app.reasonOf(changes[2]!), undefined)
  // They can be confirmed again.
  await app.confirm(changes.slice(2, 4))
  assert.equal(zernio.calls.length, 2)
})

test('a Stop while the next call is made ready: the stopped change is not in it', async () => {
  const zernio = madeUp({ makes: SECOND })
  const changes = ads(4)
  zernio.stage(changes)
  const store = new Store(':memory:')
  let stop = () => {}
  const app = madison(zernio, {
    store,
    size: { changes: 50, points: 2 },
    mayGo: async ({ ids }) => {
      if (ids.includes(idOf(changes[2]!))) stop()
      return true
    },
  })
  const { batchId } = await app.prepare(changes)
  stop = () => void app.batches.stop([{ changeId: idOf(changes[2]!), batchId }])
  app.batches.start(batchId)
  await app.goOn(10 * MINUTE)
  assert.deepEqual(
    zernio.calls.map(({ ids }) => ids),
    [changes.slice(0, 2).map(idOf), [idOf(changes[3]!)]],
  )
})

test('before each later call: the person may not confirm any more, so the rest is staged again and nothing is sent', async () => {
  const zernio = madeUp()
  const changes = ads(4)
  zernio.stage(changes)
  let isOwner = true
  const asked: unknown[] = []
  const mayGo: MayGo = async (batch) => {
    asked.push([batch.by, batch.chatId, batch.ids.length])
    return isOwner || { why: 'The person who confirmed it may not confirm any more.' }
  }
  const app = madison(zernio, { mayGo, size: { changes: 50, points: 2 } })
  await app.confirm(changes, { by: 'user_1', chatId: 'chat_1' })
  isOwner = false
  await app.goOn(20 * MINUTE)
  assert.equal(zernio.calls.length, 1)
  assert.deepEqual(asked, [
    // Before and after the values of the first call were read, then before the second one.
    ['user_1', 'chat_1', 2],
    ['user_1', 'chat_1', 2],
    ['user_1', 'chat_1', 2],
  ])
  assert.deepEqual(await app.states(changes), ['done', 'done', 'not_sent', 'not_sent'])
  assert.equal(await app.reasonOf(changes[3]!), 'The person who confirmed it may not confirm any more.')
})

test('the person loses the right while the values are compared: the call does not go', async () => {
  const zernio = madeUp()
  const changes = ads(2)
  zernio.stage(changes)
  // Only the first time that it is asked, before the values are read again.
  let asks = 0
  const app = madison(zernio, { mayGo: async () => (asks += 1) === 1 || { why: 'Not any more.' } })
  const { batchId } = await app.prepare(changes)
  assert.equal(app.batches.start(batchId), true)
  await app.batches.run()
  assert.equal(asks, 2)
  assert.equal(zernio.calls.length, 0)
  assert.deepEqual(await app.states(changes), ['not_sent', 'not_sent'])
})

test('a change that somebody edits right after the click is not sent', async () => {
  const zernio = madeUp()
  const changes = ads(2)
  zernio.stage(changes)
  const app = madison(zernio)
  const { batchId } = await app.prepare(changes)
  zernio.stage([{ ...changes[0]!, input: { params: {}, query: {}, body: { name: 'Another name', ...PICTURE } } }])
  app.batches.start(batchId)
  await app.batches.run()
  assert.deepEqual(
    zernio.calls.map(({ ids }) => ids),
    [[idOf(changes[1]!)]],
  )
  assert.equal(await app.reasonOf(changes[0]!), 'Its values changed. Look at the list and confirm it again.')
})

test('an ad account whose id on the network was not read one time is still one ad account', async () => {
  const [wire] = ads(1, VIDEO, { adAccountId: 'a'.repeat(24) })
  const read = async (id: string | null) =>
    accountOf(
      await wireChangeOf(wire!, {
        readIds: async () => (id === null ? null : { id, adAccountId: null, campaignId: null }),
        readBidding: async () => null,
      }),
    )
  assert.equal(await read('act_123'), await read(null))
})

test('120 edits with nobody at the page: how each one ended is read by itself, and known at the first look hours later', async () => {
  const zernio = madeUp()
  const changes = Array.from({ length: 120 }, () => edit())
  zernio.stage(changes)
  const app = madison(zernio)
  await app.confirm(changes)
  await app.goOn(60 * MINUTE)
  const asked = zernio.asked.length
  const results = await app.batches.results(changes.map((change) => ({ changeId: idOf(change), batchId: app.batchId() })))
  assert.deepEqual(count(results.map(({ state }) => state)), { done: 120 })
  assert.equal(zernio.asked.length, asked, 'the look asks Zernio nothing')
  assert.equal(app.batches.nextAt(), null)
})

test('one change that cannot be read: it waits with the later ones of its ad account, then comes back alone', async () => {
  const zernio = madeUp()
  const [ones, twos] = [ads(6), ads(6, PICTURE, { adAccountId: TWO })]
  const changes = ones.flatMap((change, at) => [change, twos[at]!])
  zernio.stage(changes)
  const app = madison(zernio, { size: { changes: 50, points: 2 } })
  await app.confirm(changes)
  const bad = ones[3]!
  zernio.unread.add(idOf(bad))
  await app.goOn(10 * MINUTE)
  assert.deepEqual(count(await app.states(twos)), { done: 6 }, 'the other ad account does not wait')
  assert.deepEqual(await app.states(ones), ['done', 'done', 'done', 'waiting', 'waiting', 'waiting'])
  await app.goOn(60 * MINUTE)
  assert.deepEqual(await app.states(ones), ['done', 'done', 'done', 'not_sent', 'done', 'done'])
  assert.equal(await app.reasonOf(bad), 'Madison could not check it, so it was not sent. Look at it, and confirm it again.')
  for (const change of changes) assert.equal(zernio.countOf(idOf(change)), change === bad ? 0 : 1)
})

test('a change that can be read again after a while goes, before the later ones of its ad account', async () => {
  const zernio = madeUp()
  const changes = ads(4)
  zernio.stage(changes)
  const app = madison(zernio, { size: { changes: 50, points: 2 } })
  await app.confirm(changes)
  zernio.unread.add(idOf(changes[2]!))
  await app.goOn(5 * MINUTE)
  assert.equal(zernio.calls.length, 1)
  zernio.unread.clear()
  await app.goOn(10 * MINUTE)
  assert.deepEqual(
    zernio.calls.map(({ ids }) => ids),
    [changes.slice(0, 2).map(idOf), changes.slice(2).map(idOf)],
  )
})

test('edits that went first are read while videos of the same click wait for hours', async () => {
  const zernio = madeUp({ makes: 175 * SECOND })
  const [videos, edits] = [ads(60, VIDEO), Array.from({ length: 30 }, () => edit({ adAccountId: TWO }))]
  const changes = [...edits, ...videos]
  zernio.stage(changes)
  const app = madison(zernio)
  await app.confirm(changes)
  await app.goOn(20 * MINUTE)
  assert.ok((await app.states(videos)).includes('waiting'))
  const asked = zernio.asked.length
  assert.deepEqual(count(await app.states(edits)), { done: 30 })
  assert.equal(zernio.asked.length, asked, 'they were read before anybody looked')
  await app.goOn(6 * 60 * MINUTE)
  assert.deepEqual(count(await app.states(changes)), { done: 90 })
  assert.equal(app.batches.nextAt(), null)
})

test('nothing waits for longer than the page can say that it waits', async () => {
  const zernio = madeUp({ makes: 10 * 60 * MINUTE })
  const changes = ads(250, VIDEO)
  zernio.stage(changes)
  const app = madison(zernio)
  await app.confirm(changes)
  await app.goOn(23 * 60 * MINUTE + MINUTE)
  const states = await app.states(changes)
  assert.ok(!states.includes('waiting'))
  assert.ok(states.includes('not_sent'))
  assert.match((await app.reasonOf(changes.at(-1)!))!, /^It waited too long/)
})

test('two clicks in the same moment for one ad account: the second one is told as waiting', async () => {
  const zernio = madeUp()
  const [first, second] = [ads(2), ads(2)]
  zernio.stage([...first, ...second])
  const app = madison(zernio)
  await app.prepare(first)
  const { accepted } = await app.prepare(second)
  assert.deepEqual(
    accepted.map(({ waits }) => waits),
    [true, true],
  )
})

test('nobody can say if the person may confirm: nothing is sent, and it is asked again', async () => {
  const zernio = madeUp()
  const changes = ads(1)
  zernio.stage(changes)
  let isKnown = false
  const app = madison(zernio, { mayGo: async () => isKnown || 'later' })
  await app.confirm(changes)
  await app.goOn(MINUTE)
  assert.equal(zernio.calls.length, 0)
  assert.deepEqual(await app.states(changes), ['waiting'])
  isKnown = true
  await app.goOn(5 * MINUTE)
  assert.equal(zernio.calls.length, 1)
})

test('a later call has only changes with the values that the person saw', async () => {
  const zernio = madeUp()
  const changes = ads(4)
  zernio.stage(changes)
  const app = madison(zernio, { size: { changes: 50, points: 2 } })
  await app.confirm(changes)
  zernio.stage([{ ...changes[2]!, input: { params: {}, query: {}, body: { name: 'Another name', ...PICTURE } } }])
  await app.goOn(20 * MINUTE)
  assert.deepEqual(zernio.calls[1]!.ids, [idOf(changes[3]!)])
  assert.deepEqual(await app.states(changes), ['done', 'done', 'not_sent', 'done'])
  assert.equal(await app.reasonOf(changes[2]!), 'Its values changed. Look at the list and confirm it again.')
})

test('a change with other values is refused at the click, and the others go', async () => {
  const zernio = madeUp()
  const changes = ads(3)
  zernio.stage(changes)
  const app = madison(zernio)
  const asked = await Promise.all(changes.map(async (change) => ({ changeId: idOf(change), seen: await seenOf(change) })))
  asked[1]!.seen = 'other'
  const prepared = await app.batches.prepare({ changes: asked })
  assert.ok(!prepared.oneByOne)
  assert.deepEqual(
    prepared.refused.map(({ changeId, status }) => [changeId, status]),
    [[idOf(changes[1]!), 409]],
  )
  assert.equal(prepared.accepted.length, 2)
})

test('a batch that never started is given back, also after a restart', async () => {
  const zernio = madeUp()
  const changes = ads(2)
  zernio.stage(changes)
  const store = new Store(':memory:')
  const { batchId } = await madison(zernio, { store }).prepare(changes)
  const app = madison(zernio, { store })
  assert.equal(app.batches.isOnItsWay(idOf(changes[0]!)), true)
  await app.goOn(10 * MINUTE)
  assert.equal(app.batches.start(batchId), false)
  assert.deepEqual(await app.states(changes, batchId), ['not_sent', 'not_sent'])
  assert.equal(zernio.calls.length, 0)
})

test('after a long stop nothing goes out by itself any more', async () => {
  for (const isOpen of [true, false]) {
    const zernio = madeUp()
    const changes = ads(4)
    zernio.stage(changes)
    const store = new Store(':memory:')
    const size = { changes: 50, points: 2 }
    if (isOpen) zernio.next.push('nothing')
    const { batchId } = await madison(zernio, { store, size }).confirm(changes)
    const sent = zernio.calls.length
    zernio.pass(5 * 60 * MINUTE)
    const app = madison(zernio, { store, size })
    await app.goOn(3 * 60 * MINUTE)
    assert.equal(zernio.calls.length, sent)
    assert.deepEqual(
      await app.states(changes, batchId),
      isOpen ? ['not_sent', 'not_sent', 'not_sent', 'not_sent'] : ['done', 'done', 'not_sent', 'not_sent'],
    )
  }
})

test('API v1 has no such call: the page confirms one after the other', async () => {
  const client = adChangesClient({ apiKey: 'sk_test', api: 'v1', fetchImpl: (async () => assert.fail('nothing is asked')) as never })
  const batches = adChangeBatches({ store: new Store(':memory:'), client: async () => client, wake: () => {}, log: () => {} })
  assert.deepEqual(await batches.prepare({ changes: [{ changeId: 'a'.repeat(24), seen: 'v' }] }), { oneByOne: true })
})
