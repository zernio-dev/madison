import assert from 'node:assert/strict'
import { FAKE_SECRETS, leaksIn } from '@madison/errors/leaks'
import { test } from 'node:test'
import { adChangesClient, stagedChangeIdOf, stagedChangeIdsOf, strictStagedChangeIdOf } from '../src/ad-changes.ts'
import { versionOf, wireChangeOf } from '../src/ad-changes-v2.ts'
import { ZERNIO_GATEWAY, ZERNIO_V2_GATEWAY } from '../src/guard.ts'
import { createApp, type Deps } from '../src/app.ts'
import { Store } from '../src/store.ts'

const TOKEN = 't'.repeat(32)
const ID = 'a'.repeat(24)
const OTHER = 'b'.repeat(24)
const DIFF = [{ field: 'budget.amount', before: 5, after: 6, beforeAvailable: true }]
/** The version of a v1 change with these lines, and no type, ids or request. */
const seenOf = (diff: unknown) => versionOf([diff, undefined, undefined, undefined, undefined, diff, undefined, undefined])
const READ = { status: 200, body: { change: { id: ID, status: 'staged', diff: DIFF } } }

type Call = { url: string; method: string; authorization: string | null }

/** The client on v1, the way back. v2 is in ad-changes-v2.test.ts. */
function zernio(replies: Record<string, { status: number; body?: unknown }>) {
  const calls: Call[] = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    calls.push({ url, method, authorization: new Headers(init?.headers).get('authorization') })
    const reply = replies[`${method} ${url.replace('https://zernio.com/api/v1/ads/changes', '')}`] ?? {
      status: 404,
      body: { error: 'not found' },
    }
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  }) as typeof fetch
  return { calls, client: adChangesClient({ apiKey: 'sk_test', api: 'v1', fetchImpl }) }
}

test('listStaged returns every staged change with its diff, read with the service key', async () => {
  const { client, calls } = zernio({
    'GET ?limit=50': {
      status: 200,
      body: {
        changes: [
          { id: ID, type: 'campaign_update' },
          { id: OTHER, type: 'ad_status' },
        ],
        nextCursor: null,
      },
    },
    [`GET /${ID}`]: { status: 200, body: { change: { id: ID, status: 'staged', diff: DIFF } } },
    [`GET /${OTHER}`]: { status: 404, body: { error: 'gone' } },
  })

  const reply = await client.listStaged()

  assert.equal(reply.status, 200)
  assert.deepEqual(reply.body, {
    changes: [
      { id: ID, type: 'campaign_update', diff: DIFF, version: seenOf(DIFF) },
      // Decided between the two reads.
    ],
  })
  assert.deepEqual(reply.open, [ID, OTHER])
  assert.ok(calls.every((call) => call.authorization === 'Bearer sk_test'))
})

test('listStaged follows the pages of the list until it holds every change it was asked for, and reads only their diffs', async () => {
  const { client, calls } = zernio({
    'GET ?limit=50': { status: 200, body: { changes: [{ id: OTHER, type: 'ad_status' }], nextCursor: 'c1' } },
    'GET ?limit=50&cursor=c1': { status: 200, body: { changes: [{ id: ID, type: 'campaign_update' }], nextCursor: 'c2' } },
    [`GET /${ID}`]: { status: 200, body: { change: { id: ID, status: 'staged', diff: DIFF } } },
  })

  const reply = await client.listStaged([ID])

  assert.deepEqual(reply.body, { changes: [{ id: ID, type: 'campaign_update', diff: DIFF, version: seenOf(DIFF) }] })
  assert.equal(calls.length, 3)
})

test('a v1 change has the values of its request next to the lines of Zernio, and its version is of both', async () => {
  const read = async (change: Record<string, unknown>) => {
    const { client } = zernio({
      'GET ?limit=50': { status: 200, body: { changes: [{ id: ID }], nextCursor: null } },
      [`GET /${ID}`]: { status: 200, body: { change: { id: ID, status: 'staged', diff: DIFF, ...change } } },
    })
    const { body } = await client.listStaged()
    return (body as { changes: { diff: { field: string; after: unknown }[]; version: string }[] }).changes[0]!
  }
  const typed = { type: 'campaign_update', targetId: OTHER }
  const seen = await read({ ...typed, body: { budget: { amount: 6, type: 'daily' }, name: 'Spring' } })
  assert.deepEqual(
    seen.diff.map(({ field, after }) => [field, after]),
    [
      ['budget.amount', 6],
      ['budget.type', 'daily'],
      ['name', 'Spring'],
    ],
  )
  const flags = { stage: true, validateOnly: false, platform: 'meta', name: 'Spring' }
  const named = await read({ ...typed, platform: 'meta', body: flags })
  assert.deepEqual(
    named.diff.map(({ field }) => field),
    ['budget.amount', 'name'],
    'the line of Zernio, and only what changes of the request',
  )
  assert.notEqual(seen.version, (await read({ ...typed, body: { budget: { amount: 6, type: 'daily' }, name: 'Autumn' } })).version)

  const asRequest = await read({
    type: 'operation',
    targetId: OTHER,
    body: {},
    request: { params: { keywordId: '77' }, query: { force: 'yes' } },
  })
  assert.deepEqual(
    asRequest.diff.slice(1).map(({ field, after }) => [field, after]),
    [
      ['force', 'yes'],
      ['keywordId', '77'],
    ],
  )
})

test('listStaged passes a refused list on as it came', async () => {
  const { client } = zernio({ 'GET ?limit=50': { status: 403, body: { error: 'Ads add-on required' } } })
  assert.deepEqual(await client.listStaged(), { status: 403, body: { error: 'Ads add-on required' } })
})

test('decide confirms on approve and discards on reject', async () => {
  const { client, calls } = zernio({
    [`GET /${ID}`]: READ,
    [`POST /${ID}/confirm`]: { status: 200, body: { updated: 1 } },
    [`DELETE /${ID}`]: { status: 204 },
  })

  // The answer has the change as it was read right before the confirm.
  const { change, ...confirmed } = await client.decide(ID, 'approve', seenOf(DIFF))
  assert.deepEqual(confirmed, { status: 200, body: { updated: 1 } })
  assert.equal(change?.id, ID)
  assert.deepEqual(change?.diff, DIFF)
  assert.deepEqual(await client.decide(ID, 'reject'), { status: 204, body: null })
  assert.deepEqual(
    calls.map(({ method, url }) => `${method} ${url}`),
    [
      `GET https://zernio.com/api/v1/ads/changes/${ID}`,
      `POST https://zernio.com/api/v1/ads/changes/${ID}/confirm`,
      `DELETE https://zernio.com/api/v1/ads/changes/${ID}`,
    ],
  )
})

test('a confirm with an answer that is no receipt is not told as done', async () => {
  for (const reply of [
    { status: 200, body: null },
    { status: 200, body: { error: 'x' } },
    { status: 202, body: {} },
  ]) {
    const { client } = zernio({ [`GET /${ID}`]: READ, [`POST /${ID}/confirm`]: reply })
    assert.equal((await client.decide(ID, 'approve', seenOf(DIFF))).status, 504, JSON.stringify(reply))
  }
})

test('a receipt with an empty error is a receipt', async () => {
  const { client } = zernio({ [`GET /${ID}`]: READ, [`POST /${ID}/confirm`]: { status: 200, body: { updated: 1, error: null } } })
  assert.equal((await client.decide(ID, 'approve', seenOf(DIFF))).status, 200)
})

test('a confirm that Zernio did not answer keeps the change with the answer', async () => {
  const fetchImpl = (async (url: string) => {
    if (url.endsWith('/confirm')) throw new Error('socket closed')
    return Response.json(READ.body)
  }) as typeof fetch
  const { status, change } = await adChangesClient({ apiKey: 'k', api: 'v1', fetchImpl }).decide(ID, 'approve', seenOf(DIFF))
  assert.equal(status, 504)
  assert.equal(change?.id, ID)
})

test('decide passes the body of a refused confirm on, and refuses a malformed id without calling Zernio', async () => {
  const changed = { code: 'change_target_changed', details: { current: { budget: { amount: 9 } } } }
  const { client, calls } = zernio({ [`GET /${ID}`]: READ, [`POST /${ID}/confirm`]: { status: 409, body: changed } })

  const { change: _change, ...refused } = await client.decide(ID, 'approve', seenOf(DIFF))
  assert.deepEqual(refused, { status: 409, body: changed, changeStatus: 'staged' })
  assert.equal((await client.decide('../confirm', 'approve')).status, 400)
  assert.deepEqual(
    calls.map(({ method }) => method),
    ['GET', 'POST', 'GET'],
  )
  // Other values than the person saw: nothing is confirmed.
  const other = await client.decide(ID, 'approve', seenOf([{ ...DIFF[0], before: 4 }]))
  assert.equal(other.status, 409)
  assert.equal('change' in other, false, 'no confirm was sent')
  assert.equal(calls.filter(({ method }) => method === 'POST').length, 1)
})

test('an answer of Zernio that is not JSON is plain words with an error id', async () => {
  const page = `<html>${FAKE_SECRETS.host}</html>`
  const fetchImpl = (async (url: string) =>
    url.endsWith('/confirm') ? new Response(page, { status: 502 }) : Response.json({ id: ID, status: 'staged', input: {} })) as typeof fetch
  const { version } = await wireChangeOf({ input: {} }, { readIds: async () => null, readBidding: async () => null })
  const { body } = await adChangesClient({ apiKey: 'k', fetchImpl }).decide('65f0000000000000000000c1', 'approve', version as string)
  const { error } = body as { error: string }
  assert.match(error, /^Zernio did not answer as expected\. Check the ad account before you try again\. \(Error ID: /)
  assert.deepEqual(leaksIn(error), [])
})

test('a login that Zernio refuses: the confirm says where to look, and sends nothing', async () => {
  for (const [status, says] of [
    [401, /^Not confirmed\. Zernio does not accept this Madison\. Check Zernio in Settings\.$/],
    [403, /^Not confirmed\. Zernio does not accept this Madison\. Check Zernio in Settings\.$/],
    [500, /^Not confirmed\. Zernio did not give its values now\. Try again in a minute\.$/],
  ] as const) {
    for (const api of ['v1', 'v2'] as const) {
      const methods: string[] = []
      const fetchImpl = (async (_url: string, init?: RequestInit) => {
        methods.push(init?.method ?? 'GET')
        return Response.json({ error: 'no' }, { status })
      }) as typeof fetch
      const id = api === 'v1' ? ID : '65f0000000000000000000c1'
      const reply = await adChangesClient({ apiKey: 'k', api, fetchImpl }).decide(id, 'approve', seenOf(DIFF))
      assert.equal(reply.status, 503)
      assert.match((reply.body as { error: string }).error, says, `${api} ${status}`)
      assert.ok(methods.every((method) => method === 'GET'))
    }
  }
})

test('without a key nothing is called', async () => {
  const client = adChangesClient({
    apiKey: null,
    fetchImpl: (async () => {
      throw new Error('called')
    }) as typeof fetch,
  })
  assert.equal((await client.listStaged()).status, 503)
  assert.equal((await client.decide(ID, 'approve', seenOf(DIFF))).status, 503)
})

test("the ad change routes need the bearer and pass the decision and Zernio's answer through", async () => {
  const decided: string[] = []
  const lines: string[] = []
  const app = createApp({
    store: new Store(':memory:'),
    cfg: { token: TOKEN, agentCwd: '/tmp', zernioApiKey: null },
    version: 't',
    log: (line: string) => lines.push(line),
    adChanges: {
      compare: async (asked: { changeId: string; seen: string }[]) => asked.map(({ changeId }) => ({ changeId, change: { id: changeId } })),
      together: {
        confirm: async (ids: string[]) => {
          decided.push(`together ${ids.join(' ')}`)
          return { status: 202, body: { id: 'job_all' } }
        },
        stateOf: async () => ({ state: 'running' }),
      },
      listStaged: async () => ({ status: 200, body: { changes: [{ id: ID, diff: DIFF }] } }),
      decide: async (changeId: string, decision: 'approve' | 'reject', seen?: string) => {
        decided.push([decision, changeId, seen].join(' '))
        if (decision === 'reject') return { status: 204, body: null }
        const sent = seen === 'v2' ? { change: { id: changeId }, changeStatus: 'staged' } : {}
        return { status: 409, body: { code: 'change_target_changed' }, ...sent }
      },
      results: async (confirms: { changeId: string }[]) => confirms.map(({ changeId }) => ({ changeId, state: 'done' })),
    },
  } as unknown as Deps)
  const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }
  const decide = (decision: string, seen = 'v1', more: object = {}) =>
    app.request(`/ad-changes/${ID}`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ decision, userEmail: 'ana@example.com', ...(decision === 'approve' ? { seen } : {}), ...more }),
    })

  assert.equal((await app.request('/ad-changes')).status, 401)
  assert.equal((await app.request(`/ad-changes/${ID}`, { method: 'POST', body: '{}' })).status, 401)

  const list = await app.request('/ad-changes', { headers: auth })
  assert.deepEqual(await list.json(), { changes: [{ id: ID, diff: DIFF }] })

  const refused = await decide('approve')
  assert.equal(refused.status, 409)
  assert.deepEqual(await refused.json(), { code: 'change_target_changed' })

  const rejected = await decide('reject')
  assert.equal(rejected.status, 200)
  assert.deepEqual(await rejected.json(), { ok: true })

  assert.deepEqual(await (await decide('approve', 'v2')).json(), {
    code: 'change_target_changed',
    confirmed: { id: ID },
    changeStatus: 'staged',
  })
  assert.equal((await decide('publish')).status, 400)
  assert.deepEqual(decided, [`approve ${ID} v1`, `reject ${ID} `, `approve ${ID} v2`])

  const results = (body: object, headers: Record<string, string> = auth) =>
    app.request('/ad-change-results', { method: 'POST', headers, body: JSON.stringify(body) })
  assert.equal((await results({ confirms: [] }, {})).status, 401)
  assert.deepEqual(await (await results({ confirms: [{ changeId: ID, jobId: 'job_1' }, { changeId: OTHER }] })).json(), {
    results: [
      { changeId: ID, state: 'done' },
      { changeId: OTHER, state: 'done' },
    ],
  })
  assert.equal((await results({ confirms: [{ changeId: '../x' }] })).status, 400)
  assert.ok(lines.some((line) => line.includes('approve by ana@example.com -> 409')))

  // Two confirmed together: nothing is sent before the start, and then nobody decides them a second time.
  const post = (path: string, body: object, headers: Record<string, string> = auth) =>
    app.request(path, { method: 'POST', headers, body: JSON.stringify(body) })
  const changes = [ID, OTHER].map((changeId) => ({ changeId, seen: 'v1' }))
  assert.equal((await post('/ad-change-batches', { changes }, {})).status, 401)
  assert.equal((await post('/ad-change-batches', { changes: [] })).status, 400)
  assert.equal((await post('/ad-change-batches', { changes: [{ changeId: ID }] })).status, 400, 'without what the person saw')
  const { batchId, ...prepared } = (await (await post('/ad-change-batches', { changes, userEmail: 'ana@example.com' })).json()) as {
    batchId: string
  }
  assert.deepEqual(prepared, {
    oneByOne: false,
    accepted: [
      { change: { id: ID }, waits: false },
      { change: { id: OTHER }, waits: false },
    ],
    refused: [],
  })
  assert.equal(decided.length, 3)
  assert.equal((await post('/ad-change-batches/nothing/start', {})).status, 404)
  assert.deepEqual(await (await post(`/ad-change-batches/${batchId}/start`, {})).json(), { started: true })
  await new Promise((done) => setTimeout(done, 50))
  assert.equal(decided.at(-1), `together ${ID} ${OTHER}`)
  for (const decision of ['approve', 'reject']) {
    const second = await decide(decision)
    assert.equal(second.status, 409)
    assert.equal(((await second.json()) as { error: { code: string } }).error.code, 'conflict')
  }
  assert.equal(decided.length, 4)
  assert.deepEqual(await (await results({ confirms: [{ changeId: ID, batchId }, { changeId: OTHER }] })).json(), {
    results: [
      { state: 'in_progress', changeId: ID },
      { changeId: OTHER, state: 'done' },
    ],
  })
  assert.deepEqual(await (await post('/ad-change-batches/stop', { confirms: [{ changeId: ID, batchId }] })).json(), { stopped: [] })
})

const SESSION = 'c'.repeat(24)
const use = (id: string, name: string, tool = ZERNIO_GATEWAY) => ({
  type: 'assistant.message',
  payload: {
    messageId: 'm',
    content: [
      { type: 'text', text: 'ok' },
      { type: 'tool_use', id, name: tool, input: { name, arguments: { stage: true } } },
    ],
  },
})
const result = (toolUseId: string, content: string, isError = false) => ({ type: 'tool.result', payload: { toolUseId, content, isError } })
// The gateway's answer as the service stores it: Zernio's JSON inside a JSON string.
const staged = (id: string) =>
  `{"result":"{\\"change\\":{\\"id\\":\\"${id}\\",\\"type\\":\\"campaign_update\\",\\"status\\":\\"staged\\"}}"}`
const idsOf = (events: { type: string; payload: Record<string, unknown> }[]) => stagedChangeIdsOf(events)

test('stagedChangeIdsOf reads the changes a conversation staged from its gateway calls and their answers', () => {
  assert.deepEqual(
    idsOf([
      use('t1', 'ad_campaigns_update_ad_campaign'),
      result('t1', staged(ID)),
      use('t2', 'ad_campaigns_update_ad_status'),
      result('t2', `{"change":{"id":"${OTHER}","status":"staged"}}`),
      use('t1b', 'ad_campaigns_update_ad_campaign'),
      result('t1b', staged(ID)),
    ]),
    [ID, OTHER],
  )
})

test('stagedChangeIdsOf leaves out reads, refused calls, other tools and answers of calls it did not see', () => {
  const stray = 'd'.repeat(24)
  assert.deepEqual(
    idsOf([
      use('t1', 'ad_changes_get_ad_change'),
      result('t1', staged(stray)),
      use('t2', 'ad_campaigns_update_ad_campaign'),
      result('t2', 'PreToolUse:mcp__zernio__call_tool hook error: Every ad change is staged', true),
      use('t3', 'ad_campaigns_update_ad_campaign', 'mcp__other__call_tool'),
      result('t3', staged(stray)),
      result('t4', staged(stray)),
      use('t5', 'ad_campaigns_update_ad_campaign'),
      result('t5', '{"error":"Budget is below the minimum"}'),
    ]),
    [],
  )
})

test('stagedChangeIdsOf reads v2 calls: the change itself is the answer, through the gateway or a direct tool', () => {
  const call = (id: string, name: string, input: unknown) => ({
    type: 'assistant.message',
    payload: { messageId: 'm', content: [{ type: 'tool_use', id, name, input }] },
  })
  const ids = ['1', '2', '3', '4', '5', '6'].map((n) => n.repeat(24))
  const change = (id: string) => ({
    id,
    object: 'ad_change',
    operation: 'updateCampaign',
    status: 'staged',
    target: { type: 'campaign', id: 'f'.repeat(24), name: 'Search' },
  })
  const stray = 'e'.repeat(24)
  assert.deepEqual(
    idsOf([
      call('t1', ZERNIO_V2_GATEWAY, { operation_id: 'updateCampaign', arguments: { stage: true } }),
      result('t1', JSON.stringify(change(ids[0]!))),
      call('t2', ZERNIO_V2_GATEWAY, { operation_id: 'delete_campaign', arguments: { stage: true } }),
      result('t2', JSON.stringify({ result: JSON.stringify(change(ids[1]!), null, 2) })),
      call('t3', 'mcp__zernio__update_campaign', { stage: true }),
      result('t3', JSON.stringify({ object: 'ad_change', id: ids[2] })),
      // A long answer is stored cut: no valid JSON.
      call('t4', ZERNIO_V2_GATEWAY, { operation_id: 'createAdAccountAd', arguments: { stage: true } }),
      result('t4', JSON.stringify(change(ids[3]!)).slice(0, 90)),
      // A failed change staged again is a new change, v2 and v1.
      call('t8', ZERNIO_V2_GATEWAY, { operation_id: 'restageAdChange', arguments: { changeId: stray } }),
      result('t8', JSON.stringify(change(ids[4]!))),
      call('t9', ZERNIO_GATEWAY, { name: 'ad_changes_restage_ad_change', arguments: { change_id: stray } }),
      result('t9', JSON.stringify({ change: { id: ids[5], status: 'staged' } })),
      // A job, a read and a discard name no newly staged change.
      call('t5', ZERNIO_V2_GATEWAY, { operation_id: 'updateCampaign', arguments: { stage: true } }),
      result('t5', JSON.stringify({ job: { id: stray, status: 'queued' } })),
      call('t6', ZERNIO_V2_GATEWAY, { operation_id: 'getAdChange', arguments: { changeId: stray } }),
      result('t6', JSON.stringify(change(stray))),
      call('t7', 'mcp__other__update_campaign', { stage: true }),
      result('t7', JSON.stringify(change(stray))),
    ]),
    ids,
  )
})

test('listStaged with ids keeps only those, and asks Zernio nothing when there are none', async () => {
  const { client, calls } = zernio({
    'GET ?limit=50': { status: 200, body: { changes: [{ id: ID }, { id: OTHER }] } },
    [`GET /${OTHER}`]: { status: 200, body: { change: { id: OTHER, diff: DIFF } } },
  })

  const { status, body, open } = await client.listStaged([OTHER, 'e'.repeat(24)])
  assert.deepEqual({ status, body }, { status: 200, body: { changes: [{ id: OTHER, diff: DIFF, version: seenOf(DIFF) }] } })
  assert.deepEqual(open, [ID, OTHER], 'the other open changes of the team, by id only')
  assert.equal(calls.length, 2)
  assert.deepEqual(await client.listStaged([]), { status: 200, body: { changes: [] } })
  assert.equal(calls.length, 2)
})

test('GET /sessions/:id/ad-changes lists only what that conversation staged', async () => {
  const asked: (readonly string[] | undefined)[] = []
  const events = [use('t1', 'ad_campaigns_update_ad_campaign'), result('t1', staged(ID))].map((event, index) => ({
    ...event,
    seq: index + 1,
  }))
  const app = createApp({
    cfg: { token: TOKEN, agentCwd: '/tmp', zernioApiKey: null },
    version: 't',
    log: () => {},
    store: {
      getSession: (id: string) => (id === SESSION ? { id: SESSION, status: 'idle' } : null),
      eventsAfter: (_id: string, after: number) => events.filter((event) => event.seq > after),
      stagedChanges: () => [],
    },
    adChanges: {
      listStaged: async (only?: readonly string[]) => {
        asked.push(only)
        return { status: 200, body: { changes: [{ id: ID, diff: DIFF }] } }
      },
      decide: async () => ({ status: 200, body: null }),
    },
  } as unknown as Deps)
  const auth = { authorization: `Bearer ${TOKEN}` }

  assert.equal((await app.request(`/sessions/${SESSION}/ad-changes`)).status, 401)
  assert.equal((await app.request(`/sessions/${'f'.repeat(24)}/ad-changes`, { headers: auth })).status, 404)
  const res = await app.request(`/sessions/${SESSION}/ad-changes`, { headers: auth })
  assert.deepEqual(await res.json(), { changes: [{ id: ID, diff: DIFF }] })
  assert.deepEqual(asked, [[ID]])
})

test("a value Madison sent, echoed in the staged change and shaped as another change's id, is never read as the id", () => {
  const own = 'a'.repeat(24)
  const planted = 'b'.repeat(24)
  const answer = JSON.stringify({ id: own, object: 'ad_change', diff: [{ field: 'name', after: `"change":{"id":"${planted}"` }] })
  assert.equal(stagedChangeIdOf(answer), own)
  assert.equal(strictStagedChangeIdOf(answer), own)
  // A stored answer cut short: the first id in the text, which Zernio writes before the values.
  assert.equal(stagedChangeIdOf(answer.slice(0, -5)), own)
  // The cloud's hook reads whole answers only: a cut one names nothing.
  assert.equal(strictStagedChangeIdOf(answer.slice(0, -5)), undefined)
  assert.equal(strictStagedChangeIdOf(JSON.stringify({ name: `"change":{"id":"${planted}"` })), undefined)
})
