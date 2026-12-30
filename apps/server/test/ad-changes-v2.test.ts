import { relayedWords } from '@madison/errors'
import { fakeProviderError } from '@madison/errors/leaks'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adChangesClient, confirmTurns } from '../src/ad-changes.ts'
import { wireChangeOf } from '../src/ad-changes-v2.ts'
import { zernioApiOf } from '../src/config.ts'
import { loadMcpServers, MCP_SERVERS_FILE } from '../src/mcp.ts'

const ID = 'a'.repeat(24)
const OTHER = 'b'.repeat(24)
const CAMPAIGN = 'c'.repeat(24)
const AD_SET = 'd'.repeat(24)
const ACCOUNT = 'e'.repeat(24)
type Json = Record<string, unknown>
/** `throws` is a call that gets no answer, after `takesMs`. */
type Reply = { status: number; body?: unknown; throws?: boolean; takesMs?: number }

/** Replies by `METHOD path` under api.zernio.com/v2; a list answers its items one call after the other. */
function zernio(replies: Record<string, Reply | Reply[]>) {
  const calls: string[] = []
  const bodies: unknown[] = []
  let time = 0
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    assert.ok(url.startsWith('https://api.zernio.com/v2/'), url)
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer sk_test')
    const key = `${init?.method} ${url.slice('https://api.zernio.com/v2'.length)}`
    calls.push(key)
    if (init?.body !== undefined) bodies.push(init.body)
    const planned = replies[key]
    const reply = (Array.isArray(planned) ? planned.shift() : planned) ?? {
      status: 404,
      body: { error: { code: 'resource_not_found', message: 'not found' } },
    }
    time += reply.takesMs ?? 0
    if (reply.throws) throw new TypeError('fetch failed')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  }) as typeof fetch
  return {
    calls,
    bodies,
    client: adChangesClient({
      apiKey: 'sk_test',
      fetchImpl,
      clock: {
        now: () => time,
        sleep: async (ms) => {
          time += ms
        },
      },
    }),
  }
}

const change = (over: Json): Json => ({
  id: ID,
  object: 'ad_change',
  operation: 'updateCampaign',
  status: 'staged',
  adAccountId: ACCOUNT,
  accountId: OTHER,
  profileId: OTHER,
  platform: 'google',
  target: { type: 'campaign', id: CAMPAIGN, name: 'Search' },
  creates: false,
  job: null,
  result: null,
  error: null,
  createdBy: OTHER,
  confirmedBy: null,
  createdAt: '2026-12-14T10:00:00.000Z',
  expiresAt: '2026-12-21T10:00:00.000Z',
  claimedAt: null,
  finishedAt: null,
  input: { params: { campaignId: CAMPAIGN }, query: {}, body: {} },
  preview: null,
  diff: null,
  ...over,
})
const OBJECTS = {
  [`GET /campaigns/${CAMPAIGN}`]: { status: 200, body: { id: CAMPAIGN, platformCampaignId: '111', platformAdAccountId: '1234567890' } },
  [`GET /ad-sets/${AD_SET}`]: { status: 200, body: { id: AD_SET, platformAdSetId: '222', platformAdAccountId: '1234567890' } },
  [`GET /ad-accounts/${ACCOUNT}`]: { status: 200, body: { id: ACCOUNT, platformAdAccountId: '1234567890' } },
}
/** The read of the change right before its confirm; it sets nothing, so the person saw no values. */
const READ = { [`GET /ads/changes/${ID}`]: { status: 200, body: change({}) } }
/** What the list gives the page of this change, and the page sends back with the approve. */
const seenOf = async (of: Json) => (await wireChangeOf(of, { readIds: async () => null, readBidding: async () => null })).version as string
const SEEN = await seenOf(change({}))
const page = (rows: Json[], nextCursor: string | null = null) => ({
  status: 200,
  body: { data: rows, pagination: { nextCursor, hasMore: nextCursor !== null } },
})
async function shown(over: Json, objects: Record<string, Reply> = OBJECTS): Promise<Json> {
  const { client } = zernio({
    'GET /ads/changes?status=staged&limit=50': page([{ id: ID }]),
    [`GET /ads/changes/${ID}`]: { status: 200, body: change(over) },
    ...objects,
  })
  const { status, body } = await client.listStaged([ID])
  assert.equal(status, 200)
  return (body as { changes: Json[] }).changes[0]!
}
const entry = (field: string, after: unknown) => ({ field, before: null, after, beforeAvailable: false })

test("a v2 campaign edit reads as a v1 one: its type, the network ids, and Zernio's diff", async () => {
  const diff = [{ field: 'budget.amount', before: 20, after: 30, beforeAvailable: true }]
  const { version, ...row } = await shown({
    input: { params: { campaignId: CAMPAIGN }, query: {}, body: { budget: { amount: 30, type: 'daily' } } },
    preview: { before: {}, after: { budget: { amount: 30, type: 'daily' } } },
    diff,
  })
  assert.match(String(version), /^[0-9a-f]{64}$/)
  assert.deepEqual(row, {
    id: ID,
    type: 'campaign_update',
    platform: 'google',
    accountId: OTHER,
    adAccountId: '1234567890',
    zernioAdAccountId: ACCOUNT,
    targetId: '111',
    targetName: 'Search',
    status: 'staged',
    expiresAt: '2026-12-21T10:00:00.000Z',
    creates: false,
    createdBy: OTHER,
    createdAt: '2026-12-14T10:00:00.000Z',
    campaignIds: ['111'],
    diff: [...diff, entry('budget.type', 'daily')],
  })
})

test('a value the v2 diff leaves out is shown: staff never publish what they did not see', async () => {
  const body = { name: 'New', networkSettings: { targetSearchNetwork: true, targetPartnerSearchNetwork: false }, finalUrlSuffix: 'a=1' }
  const diff = [{ field: 'name', before: 'Old', after: 'New', beforeAvailable: true }]
  const row = await shown({
    input: { params: { campaignId: CAMPAIGN }, query: {}, body },
    preview: { before: { name: 'Old' }, after: { name: 'New' } },
    diff,
  })
  assert.deepEqual(row.diff, [
    ...diff,
    entry('networkSettings.targetSearchNetwork', true),
    entry('networkSettings.targetPartnerSearchNetwork', false),
    entry('finalUrlSuffix', 'a=1'),
  ])
})

test('a value Zernio calls unchanged is shown: its stored copy is the last sync, and the write sends the value', async () => {
  // Someone set the budget to 30 on the network; Zernio still holds 50, and the write puts 50 back.
  const stored = { name: 'Old', status: 'active', budget: { amount: 50, type: 'daily' }, locations: ['ES'] }
  const of = async (body: Json, diff: Json[]) =>
    shown({
      input: { params: { campaignId: CAMPAIGN }, query: {}, body },
      preview: { before: stored, after: { ...stored, ...body } },
      diff,
    })
  const renamed = { field: 'name', before: 'Old', after: 'New', beforeAvailable: true }
  assert.deepEqual((await of({ name: 'New', budget: { amount: 50, type: 'daily' } }, [renamed])).diff, [
    renamed,
    entry('budget.amount', 50),
    entry('budget.type', 'daily'),
  ])
  const raised = { field: 'budget.amount', before: 50, after: 60, beforeAvailable: true }
  assert.deepEqual(
    (await of({ budget: { amount: 60, type: 'daily' }, locations: ['ES'] }, [raised])).diff,
    [raised, entry('budget.type', 'daily'), entry('locations', ['ES'])],
    'one line per value, and none for what the write does not send',
  )
  const resumed = await of({ status: 'active' }, [])
  assert.deepEqual([resumed.type, resumed.diff], ['campaign_status', [entry('status', 'active')]])
})

test('a new Google bid strategy shows what it removes, from the strategy synced from Google', async () => {
  const of = async (body: Json, bidding: Reply | null, over: Json = {}, read?: Json) => {
    // What Zernio reads from Google at the staging: the same as its daily copy, when nothing changed since.
    const { bidStrategy = null, bidAmount = null, roasAverageFloor = null } = ((bidding?.body as Json)?.bidSpec ?? {}) as Json
    const stored = { name: 'Search', ...(read ?? { bidStrategy, bidAmount, roasAverageFloor }) } as Json
    const diff = Object.entries(body)
      .filter(([key, value]) => key in stored && value !== stored[key])
      .map(([field, after]) => ({ field, before: stored[field], after, beforeAvailable: true }))
    const objects = { ...OBJECTS, ...(bidding ? { [`GET /campaigns/${CAMPAIGN}/bidding`]: bidding } : {}) }
    return (
      await shown(
        {
          input: { params: { campaignId: CAMPAIGN }, query: {}, body },
          preview: { before: stored, after: { ...stored, ...body } },
          diff,
          ...over,
        },
        objects,
      )
    ).diff
  }
  const inUse = (bidSpec: Json | null, biddingStrategyType = 'TARGET_ROAS') => ({
    status: 200,
    body: { campaignId: CAMPAIGN, channel: 'SEARCH', biddingStrategyType, bidSpec, portfolio: null },
  })
  const moves = (field: string, before: unknown, after: unknown) => ({ field, before, after, beforeAvailable: true })
  const roas = inUse({ bidStrategy: 'LOWEST_COST_WITH_MIN_ROAS', roasAverageFloor: 1.2 })
  assert.deepEqual(await of({ bidStrategy: 'LOWEST_COST_WITHOUT_CAP' }, roas), [
    moves('bidStrategy', 'LOWEST_COST_WITH_MIN_ROAS', 'LOWEST_COST_WITHOUT_CAP'),
    moves('roasAverageFloor', 1.2, null),
  ])
  assert.deepEqual(
    await of({ bidStrategy: 'LOWEST_COST_WITH_MIN_ROAS' }, roas),
    [entry('bidStrategy', 'LOWEST_COST_WITH_MIN_ROAS'), moves('roasAverageFloor', 1.2, null)],
    'the same strategy sent without its target removes the target',
  )
  assert.deepEqual(await of({ bidStrategy: 'LOWEST_COST_WITH_MIN_ROAS', roasAverageFloor: 1.5, name: 'New' }, roas), [
    moves('name', 'Search', 'New'),
    entry('bidStrategy', 'LOWEST_COST_WITH_MIN_ROAS'),
    moves('roasAverageFloor', 1.2, 1.5),
  ])
  assert.deepEqual(
    await of({ bidStrategy: 'COST_CAP', bidAmount: 9 }, inUse({ portfolioBidStrategyId: '77' })),
    [moves('bidStrategy', null, 'COST_CAP'), moves('bidAmount', null, 9), moves('portfolioBidStrategyId', '77', null)],
    'a portfolio it leaves',
  )
  assert.deepEqual(await of({ manualCpc: { maxCpc: 2 } }, roas), [
    entry('manualCpc.maxCpc', 2),
    moves('bidStrategy', 'LOWEST_COST_WITH_MIN_ROAS', null),
    moves('roasAverageFloor', 1.2, null),
  ])
  assert.deepEqual(await of({ bidStrategy: 'LOWEST_COST_WITHOUT_CAP' }, inUse(null, 'TARGET_IMPRESSION_SHARE')), [
    entry('bidStrategy', 'LOWEST_COST_WITHOUT_CAP'),
    moves('strategy in use', 'TARGET_IMPRESSION_SHARE', 'Replaced by this change, with its target'),
  ])
  for (const unread of [
    null,
    { status: 503, body: { error: { code: 'temporarily_unavailable', message: 'x' } } },
    { status: 200, throws: true },
  ]) {
    const lines = (await of({ bidStrategy: 'LOWEST_COST_WITHOUT_CAP' }, unread)) as { field: string; after: string }[]
    assert.deepEqual(
      lines.map(({ field }) => field),
      ['bidStrategy', 'strategy in use'],
    )
    assert.match(lines[1]!.after, /^The bid strategy in use was not read\./)
  }
  // Google did not answer, and the last values that Zernio wrote are wrong in both ways: an old cap, no target. The copy shows, with a warning.
  const old = (await of(
    { bidStrategy: 'LOWEST_COST_WITHOUT_CAP' },
    roas,
    {},
    { bidStrategy: null, bidAmount: 9, roasAverageFloor: null },
  )) as Json[]
  assert.deepEqual(old.slice(0, 2), [
    moves('bidStrategy', 'LOWEST_COST_WITH_MIN_ROAS', 'LOWEST_COST_WITHOUT_CAP'),
    moves('roasAverageFloor', 1.2, null),
  ])
  assert.match(String(old[2]!.after), /is not certain/)
  assert.deepEqual(await of({ name: 'New' }, roas), [moves('name', 'Search', 'New')], 'an edit with no strategy removes nothing')
  assert.deepEqual(
    await of({ bidStrategy: 'COST_CAP' }, null, { platform: 'facebook' }),
    [moves('bidStrategy', null, 'COST_CAP')],
    'only for Google, as on v1',
  )
})

test('a bulk status change names every campaign it writes, also those Zernio holds in that status', async () => {
  const body = {
    status: 'active',
    campaigns: [
      { platform: 'google', platformCampaignId: '111' },
      { platform: 'google', platformCampaignId: '222' },
    ],
  }
  const after = { campaigns: { 'google:111': { status: 'active' }, 'google:222': { status: 'active' } } }
  const of = async (before: Json, diff: Json[]) =>
    (
      await shown({
        operation: 'createCampaignStatusChange',
        target: { type: 'campaign', id: null, name: null },
        input: { params: {}, query: {}, body },
        preview: { before: { campaigns: before }, after },
        diff,
      })
    ).diff
  const one = { field: 'campaigns.google:111.status', before: 'paused', after: 'active', beforeAvailable: true }
  assert.deepEqual(await of({ 'google:111': { status: 'paused' }, 'google:222': { status: 'active' } }, [one]), [
    one,
    entry('status', 'active'),
    entry('campaigns.google:222.status', 'active'),
  ])
  assert.deepEqual(await of(after.campaigns, []), [
    entry('status', 'active'),
    entry('campaigns.google:111.status', 'active'),
    entry('campaigns.google:222.status', 'active'),
  ])
})

test('a bulk status change names each campaign of the request, also those that the preview does not have', async () => {
  const google = (platformCampaignId: string, more: Json = {}) => ({ platform: 'google', platformCampaignId, ...more })
  const one = { field: 'campaigns.google:111.status', before: 'paused', after: 'active', beforeAvailable: true }
  const of = async (campaigns: unknown, after: Json, diff: Json[] = [one]) =>
    (
      await shown({
        operation: 'createCampaignStatusChange',
        target: { type: 'campaign', id: null, name: null },
        input: { params: {}, query: {}, body: { status: 'active', campaigns } },
        preview: { before: { campaigns: { 'google:111': { status: 'paused' } } }, after },
        diff,
      })
    ).diff
  const first = { 'google:111': { status: 'active' } }
  assert.deepEqual(await of([google('111'), google('222'), { platform: 'facebook', platformCampaignId: '111' }], { campaigns: first }), [
    one,
    entry('status', 'active'),
    entry('campaigns', [google('222'), { platform: 'facebook', platformCampaignId: '111' }]),
  ])
  assert.deepEqual(
    await of([google('111'), google('222')], {}),
    [one, entry('status', 'active'), entry('campaigns', [google('111'), google('222')])],
    'one line of Zernio does not stand for the whole list',
  )
  assert.deepEqual(
    await of([google('111', { budget: { amount: 9 } }), '333', google('constructor')], { campaigns: first }),
    [one, entry('status', 'active'), entry('campaigns.google:111.budget.amount', 9), entry('campaigns', ['333', google('constructor')])],
    'the other values of an object, and an entry with no id',
  )
})

test('a line of Zernio stands for a value of the request only when it has that value', async () => {
  const of = async (body: unknown, diff: Json[]) =>
    (
      await shown({
        input: { params: { campaignId: CAMPAIGN }, query: {}, body },
        preview: { before: { targetingIds: { locations: { ES: '2724', PT: '2620' } } }, after: {} },
        diff,
      })
    ).diff
  const line = (field: string, before: unknown, after: unknown) => ({ field, before, after, beforeAvailable: true })
  const budget = line('budget', null, { amount: 30, type: 'daily' })
  assert.deepEqual(await of({ budget: { type: 'daily', amount: 30 } }, [budget]), [budget])
  assert.deepEqual(await of({ budget: { amount: 30, type: 'daily', shared: true } }, [budget]), [budget, entry('budget.shared', true)])
  assert.deepEqual(await of({ budget: { amount: 90 } }, [budget]), [budget, entry('budget.amount', 90)])
  const named = line('name', 'Old', 'New')
  assert.deepEqual(await of({ name: 'Other' }, [named]), [named, entry('body.name', 'Other')])
  // Zernio writes a place that the campaign has already by its label, and a list that is emptied as [].
  const places = line('targeting.locations', ['ES', 'PT'], ['ES', 'FR'])
  const audiences = line('targeting.audienceInclude', ['1'], [])
  assert.deepEqual(await of({ targeting: { locations: ['2724', 'FR'], audienceInclude: null } }, [places, audiences]), [places, audiences])
  assert.deepEqual(await of({ targeting: { locations: ['2724', 'FR', 'IT'] } }, [places]), [
    places,
    entry('body.targeting.locations', ['IT']),
  ])
  assert.deepEqual(await of({ targeting: { locations: ['es', 'FR'] } }, [places]), [places])
  // A label of another place, and a line that has another place than the request.
  assert.deepEqual(await of({ targeting: { locations: ['2250', 'FR'] } }, [places]), [places, entry('body.targeting.locations', ['2250'])])
  const implied = line('targeting.countries', ['PT'], ['FR'])
  assert.deepEqual(await of({ targeting: { countries: ['IT'], locations: { countries: ['FR'] } } }, [implied]), [
    implied,
    entry('body.targeting.countries', ['IT']),
    entry('targeting.locations.countries', ['FR']),
  ])
  // The forms that Zernio gives a value.
  const forms = [
    line('targeting.interests', [], [{ id: '600' }]),
    line('targeting.audienceInclude', [], ['123']),
    line('targeting.advantageAudience', 0, 1),
  ]
  assert.deepEqual(await of({ targeting: { interests: ['600'], audienceInclude: [123], advantageAudience: true } }, forms), forms)
  assert.deepEqual(await of({ targeting: { interests: ['601'], audienceInclude: [12], advantageAudience: false } }, forms), [
    ...forms,
    entry('body.targeting.interests', ['601']),
    entry('body.targeting.audienceInclude', [12]),
    entry('body.targeting.advantageAudience', false),
  ])
  // Two names that read the same.
  assert.deepEqual(await of({ geo: { places: ['ES', 'FR'], x: 1 }, 'geo.places': ['ES'], 'geo.x': null }, []), [
    entry('geo.places', ['ES', 'FR']),
    entry('geo.x', 1),
    entry('body.geo.places', ['ES']),
    entry('body.geo.x', null),
  ])
  assert.deepEqual(await of(['a', 'b'], []), [entry('body', ['a', 'b'])], 'a body that is no object')
  // Zernio's line has the list that the write leaves: in its order, with what was there before, or without what the write takes away.
  const included = line('audienceInclude', [], ['100', '900'])
  const linked = { ...line('campaignIds', ['1'], ['1', '2']), added: ['2'], removed: [] }
  const unlinked = { ...line('campaignIds', ['1', '2'], ['1']), added: [], removed: ['2'] }
  assert.deepEqual(await of({ audienceInclude: ['900', '100'] }, [included]), [included])
  assert.deepEqual(await of({ campaignIds: ['2'] }, [linked]), [linked])
  assert.deepEqual(await of({ campaignIds: ['2'] }, [unlinked]), [unlinked])
  assert.deepEqual(await of({ campaignIds: ['2', '3'] }, [unlinked]), [unlinked, entry('body.campaignIds', ['3'])])
  assert.deepEqual(await of({ campaignIds: ['urn:li:sponsoredCampaign:2'] }, [unlinked]), [unlinked])
})

test('the values of the path and the query are in the list, and a name in two of them keeps both', async () => {
  const typed = await shown({
    input: { params: { campaignId: CAMPAIGN }, query: { stage: 'true', connectionId: OTHER, scope: 'all' }, body: { name: 'New' } },
  })
  assert.deepEqual(
    typed.diff,
    [entry('name', 'New'), entry('connectionId', OTHER), entry('scope', 'all')],
    'a write at a level of the account',
  )
  const elsewhere = await shown({ input: { params: { campaignId: AD_SET }, query: {}, body: { name: 'New' } } })
  assert.deepEqual(elsewhere.diff, [entry('name', 'New'), entry('campaignId', AD_SET)], 'a path that names another object than the target')
  const older = await shown(
    { input: { params: { campaignId: AD_SET }, query: {}, body: { status: 'paused' } } },
    { ...OBJECTS, [`GET /campaigns/${AD_SET}`]: OBJECTS[`GET /campaigns/${CAMPAIGN}`]! },
  )
  assert.deepEqual([older.type, older.diff], ['campaign_status', [entry('status', 'paused')]], 'an older id of the target is the target')
  const both = await shown({
    operation: 'createCampaignCopy',
    input: {
      params: { campaignId: CAMPAIGN },
      query: { name: 'B', status: 'paused' },
      body: { campaignId: '999', name: 'A', status: 'paused' },
    },
  })
  assert.deepEqual(both.diff, [
    entry('body.campaignId', '999'),
    entry('name', 'A'),
    entry('status', 'paused'),
    entry('query.name', 'B'),
    entry('campaignId', '111'),
  ])
  assert.equal((both.request as Json).path, '{campaignId}')
})

test('an account of the request is in the list when it is not the account of the change', async () => {
  const of = async (body: Json) =>
    (await shown({ operation: 'createCustomGoal', target: null, input: { params: {}, query: {}, body: { ...body, name: 'G' } } })).diff
  assert.deepEqual(await of({ adAccountId: ACCOUNT, accountId: OTHER }), [entry('name', 'G')])
  assert.deepEqual(await of({ adAccountId: AD_SET, accountId: CAMPAIGN, connectionId: OTHER }), [
    entry('adAccountId', AD_SET),
    entry('accountId', CAMPAIGN),
    entry('connectionId', OTHER),
    entry('name', 'G'),
  ])
})

test('a status alone is a status change; with another value it is an edit', async () => {
  const of = async (operation: string, body: Json) =>
    (await shown({ operation, input: { params: {}, query: {}, body }, target: null })).type
  assert.equal(await of('updateCampaign', { status: 'paused' }), 'campaign_status')
  assert.equal(await of('updateAdSet', { status: 'paused' }), 'ad_set_status')
  assert.equal(await of('updateAd', { status: 'paused' }), 'ad_status')
  assert.equal(await of('updateCampaign', { status: 'paused', name: 'x' }), 'campaign_update')
  assert.equal(await of('updateCampaignTargeting', { languages: ['en'] }), 'campaign_targeting')
})

test('a create with no diff shows the values it sends, and names its parent by the network id', async () => {
  const row = await shown({
    operation: 'createAdSet',
    creates: true,
    target: { type: 'ad_set', id: null, name: 'Group' },
    input: { params: {}, query: { stage: 'true' }, body: { name: 'Group', campaignId: CAMPAIGN, budgetAmount: 10 } },
  })
  assert.equal(row.type, 'ad_set_create')
  assert.equal(row.creates, true)
  assert.equal(row.targetId, null)
  assert.equal(row.adAccountId, '1234567890')
  assert.deepEqual(row.diff, [entry('name', 'Group'), entry('campaignId', '111'), entry('budgetAmount', 10)])
})

test('a delete and a keyword write keep the names the web app knows them by', async () => {
  const removed = await shown({
    operation: 'deleteAdSet',
    target: { type: 'ad_set', id: AD_SET, name: 'Group' },
    input: { params: { adSetId: AD_SET }, query: {} },
  })
  assert.deepEqual(
    [removed.type, removed.request, removed.targetId, removed.diff],
    ['operation', { operation: 'deleteAdSet', method: 'DELETE', path: '{adSetId}' }, '222', [entry('adSetId', '222')]],
  )
  assert.deepEqual((await shown({ operation: 'deleteCampaign', input: { params: { campaignId: CAMPAIGN }, query: {} } })).request, {
    operation: 'deleteAdCampaign',
    method: 'DELETE',
    path: '{campaignId}',
  })
  const keywords = await shown({
    operation: 'createAdAccountKeywords',
    target: { type: 'keyword', id: null, name: null },
    input: { params: { adAccountId: ACCOUNT }, query: {}, body: { adSetId: '222', keywords: [{ text: 'a' }], negative: true } },
  })
  assert.equal((keywords.request as Json).operation, 'addAdKeywords')
  assert.deepEqual(keywords.diff, [entry('adSetId', '222'), entry('keywords', [{ text: 'a' }]), entry('negative', true)])
  const list = async (body: Json) =>
    (
      (await shown({ operation: 'updateCampaignNegativeKeywords', input: { params: { campaignId: CAMPAIGN }, query: {}, body } }))
        .request as Json
    ).operation
  assert.equal(await list({ add: ['x'] }), 'editCampaignNegativeKeywords')
  assert.equal(await list({ keywords: ['x'] }), 'replaceCampaignNegativeKeywords')
})

test("with the ids unreadable the change is still shown, by Zernio's own ids", async () => {
  const row = await shown({}, {})
  assert.equal(row.targetId, CAMPAIGN)
  assert.equal(row.adAccountId, ACCOUNT)
})

test('the v2 list asks for staged changes, follows its pages, and drops one that is decided between the reads', async () => {
  const { client, calls } = zernio({
    'GET /ads/changes?status=staged&limit=50': page([{ id: 'f'.repeat(24) }], 'c1'),
    'GET /ads/changes?status=staged&limit=50&cursor=c1': page([{ id: ID }, { id: OTHER }], 'c2'),
    [`GET /ads/changes/${ID}`]: { status: 200, body: change({}) },
    [`GET /ads/changes/${OTHER}`]: { status: 200, body: change({ id: OTHER, status: 'confirmed' }) },
    ...OBJECTS,
  })
  const { body } = await client.listStaged([ID, OTHER])
  assert.deepEqual(
    (body as { changes: Json[] }).changes.map(({ id }) => id),
    [ID],
  )
  await client.listStaged([ID])
  assert.equal(calls.filter((call) => call.includes('/campaigns/')).length, 1, 'the ids of an object are read once')
})

test('the v2 list ends on a page with a null cursor, none, or no pagination', async () => {
  const LIST = 'GET /ads/changes?status=staged&limit=50'
  for (const last of [{ pagination: { nextCursor: null, hasMore: false } }, { pagination: { hasMore: false } }, { pagination: null }, {}]) {
    const { client, calls } = zernio({
      [LIST]: page([{ id: OTHER }], 'p2'),
      [`${LIST}&cursor=p2`]: { status: 200, body: { data: [{ id: ID }], ...last } },
      [`GET /ads/changes/${OTHER}`]: { status: 200, body: change({ id: OTHER }) },
      [`GET /ads/changes/${ID}`]: { status: 200, body: change({}) },
      ...OBJECTS,
    })
    // The third id is staged no more, so the list is read to its end.
    const { status, body } = await client.listStaged([ID, OTHER, 'f'.repeat(24)])
    assert.equal(status, 200)
    assert.deepEqual(
      (body as { changes: Json[] }).changes.map(({ id }) => id),
      [OTHER, ID],
    )
    assert.equal(calls.filter((call) => call.startsWith(LIST)).length, 2)
  }
})

test('a change whose values cannot be read says so: an empty diff would read as "nothing changes"', async () => {
  const { client } = zernio({
    'GET /ads/changes?status=staged&limit=50': page([change({})]),
    [`GET /ads/changes/${ID}`]: { status: 503, body: {} },
    ...OBJECTS,
  })
  const { body } = await client.listStaged()
  const [row] = (body as { changes: Json[] }).changes
  assert.equal(row!.targetId, '111')
  assert.match(JSON.stringify(row!.diff), /did not answer \(503\)/)
  assert.equal(row!.unread, true)
})

test('a v2 refusal reaches the web app in the flat form it reads', async () => {
  const error = {
    code: 'change_target_changed',
    type: 'conflict',
    message: 'The object changed',
    param: 'changeId',
    details: { current: 1 },
  }
  const flat = { error: 'The object changed', code: 'change_target_changed', details: { current: 1 } }
  const { client } = zernio({
    'GET /ads/changes?status=staged&limit=50': { status: 403, body: { error } },
    ...READ,
    [`POST /ads/changes/${ID}/confirm`]: { status: 409, body: { error } },
    [`DELETE /ads/changes/${ID}`]: { status: 409, body: { error } },
  })
  assert.deepEqual(await client.listStaged(), { status: 403, body: flat })
  const { change: read, ...refused } = await client.decide(ID, 'approve', SEEN)
  assert.deepEqual(refused, { status: 409, body: flat, changeStatus: 'staged' }, 'the change waits for a person as before')
  assert.equal(read?.version, SEEN)
  assert.deepEqual(await client.decide(ID, 'reject'), { status: 409, body: flat })
})

test('approve confirms with no body, reject discards, a malformed id calls nothing', async () => {
  const { client, calls, bodies } = zernio({
    ...READ,
    [`POST /ads/changes/${ID}/confirm`]: { status: 200, body: change({ status: 'confirmed' }) },
    [`DELETE /ads/changes/${ID}`]: { status: 204 },
  })
  assert.equal((await client.decide(ID, 'approve', SEEN)).status, 200)
  assert.deepEqual(await client.decide(ID, 'reject'), { status: 204, body: null })
  assert.equal((await client.decide('a/b', 'approve')).status, 400)
  assert.deepEqual(calls, [
    `GET /ads/changes/${ID}`,
    `GET /campaigns/${CAMPAIGN}`,
    `GET /ad-accounts/${ACCOUNT}`,
    `GET /campaigns/${CAMPAIGN}`,
    `POST /ads/changes/${ID}/confirm`,
    `DELETE /ads/changes/${ID}`,
  ])
  assert.deepEqual(bodies, [])
})

test('a confirm is done only when Zernio says so', async () => {
  const answers: Array<[Reply, number]> = [
    [{ status: 200, body: change({ status: 'confirmed' }) }, 200],
    [{ status: 200, body: change({ status: 'confirming' }) }, 504],
    [{ status: 200, body: change({ status: 'failed' }) }, 504],
    [{ status: 200, body: {} }, 504],
    [{ status: 202, body: { status: 'queued' } }, 504],
  ]
  for (const [reply, status] of answers) {
    const { client } = zernio({ ...READ, [`POST /ads/changes/${ID}/confirm`]: reply })
    const answer = await client.decide(ID, 'approve', SEEN)
    assert.equal(answer.status, status, JSON.stringify(reply))
    if (status === 504) assert.match(JSON.stringify(answer.body), /did not say if this change is done/)
  }
})

test('a confirm that starts a job answers with how the job ended', async () => {
  const confirm = (jobs: Reply[]) =>
    zernio({
      ...READ,
      [`POST /ads/changes/${ID}/confirm`]: { status: 202, body: { id: 'job_1', status: 'queued', type: 'ad_create' } },
      'GET /jobs/job_1': jobs,
    }).client.decide(ID, 'approve', SEEN)
  const job = (status: string, errors: Json[] = []) => ({ status: 200, body: { id: 'job_1', status, errors } })

  assert.equal((await confirm([job('running'), { status: 503 }, job('succeeded')])).status, 200)
  const failed = await confirm([job('failed', [{ code: 'x', message: 'Image too small' }])])
  assert.equal(failed.status, 502)
  assert.equal((failed.body as { error: string }).error, 'Image too small. Check the ad account.')
  const createdObjects = [{ type: 'campaign', id: '1', cleanup: 'left_behind' }]
  const halfway = await confirm([job('failed', [{ code: 'x', message: 'No', details: { createdObjects } }])])
  assert.deepEqual((halfway.body as { details: Json }).details, { createdObjects, jobId: 'job_1' })
  // Zernio stopped the job before it knew: the write may be done.
  for (const code of ['outcome_unknown', 'job_abandoned', 'internal_error', 'temporarily_unavailable']) {
    const unknown = await confirm([job('failed', [{ code, message: 'It may have created what it was asked to' }])])
    assert.equal(unknown.status, 504)
    assert.equal((unknown.body as { code: string }).code, 'change_outcome_unknown')
  }
  const slow = await confirm(Array.from({ length: 60 }, () => job('running')))
  assert.equal(slow.status, 504)
  assert.match(JSON.stringify(slow.body), /still writing it/)
  assert.equal((slow.body as { code: string }).code, 'change_in_progress')
})

test('an approve never hides a write Zernio may have made: a lost answer is retried, then told as it is', async () => {
  const accepted = { status: 202, body: { id: 'job_1', status: 'queued' } }
  const lost = { status: 0, throws: true }
  const decide = (replies: Record<string, Reply | Reply[]>) => zernio(replies).client.decide(ID, 'approve', SEEN)

  assert.equal(
    (
      await decide({
        ...READ,
        [`POST /ads/changes/${ID}/confirm`]: accepted,
        'GET /jobs/job_1': [lost, { status: 200, body: { status: 'succeeded' } }],
      })
    ).status,
    200,
  )
  const unanswered = await decide({ ...READ, [`POST /ads/changes/${ID}/confirm`]: lost })
  assert.equal(unanswered.status, 504)
  assert.equal(unanswered.change?.version, SEEN)
  assert.match(JSON.stringify(unanswered.body), /may be on the ad network/)

  // A job that Zernio took is waited for a short time only, also when its reads get no answer.
  const slow = zernio({
    ...READ,
    [`POST /ads/changes/${ID}/confirm`]: { ...accepted, takesMs: 80_000 },
    'GET /jobs/job_1': Array.from({ length: 60 }, () => ({ ...lost, takesMs: 10_000 })),
  })
  assert.equal((await slow.client.decide(ID, 'approve', SEEN)).status, 504)
  assert.equal(slow.calls.filter((call) => call.startsWith('GET /jobs')).length, 1)
})

test('a write on a list whose items failed is not told as published', async () => {
  const bulk = {
    totals: { updated: 1, skipped: 0, failed: 1 },
    results: [
      { platformCampaignId: '111', platform: 'facebook', updated: 1, skipped: 0 },
      { platformCampaignId: '222', platform: 'facebook', updated: 0, skipped: 0, errorCode: 'rate_limited' },
    ],
  }
  const job = await zernio({
    ...READ,
    [`POST /ads/changes/${ID}/confirm`]: { status: 202, body: { id: 'job_1', status: 'queued' } },
    'GET /jobs/job_1': { status: 200, body: { status: 'succeeded', result: bulk } },
  }).client.decide(ID, 'approve', SEEN)
  assert.equal(job.status, 409)
  assert.equal((job.body as Json).code, 'change_partly_applied')
  assert.match(String((job.body as Json).error), /^1 of 2 items failed on the ad network: 222 \(rate_limited\)\./)

  const confirmed = async (result: unknown) =>
    zernio({ ...READ, [`POST /ads/changes/${ID}/confirm`]: { status: 200, body: change({ status: 'confirmed', result }) } }).client.decide(
      ID,
      'approve',
      SEEN,
    )
  const recommendations = await confirmed({
    data: [
      { id: 'r1', status: 'failed', error: 'Expired' },
      { id: 'r2', status: 'applied' },
    ],
  })
  assert.equal(recommendations.status, 409)
  assert.match(String((recommendations.body as Json).error), /^1 of 2 items failed on the ad network: r1 \(Expired\)/)
  assert.equal((await confirmed({ platform: 'google', succeeded: ['1'], failed: [{ campaignId: '2', reason: 'Removed' }] })).status, 409)
  assert.match(String((recommendations.body as Json).error), /The others did not fail/)
  const all = await confirmed({ data: [{ resourceName: 'r1', status: 'failed' }] })
  const raw = await confirmed({ data: [{ id: 'r1', status: 'failed', error: fakeProviderError(), errorCode: 'removed' }] })
  assert.match(String((raw.body as Json).error), /: r1 \(removed\)\./, 'a reason that is no plain sentence gives way to its code')
  const long = await confirmed({ data: [{ id: 'r1', status: 'failed', error: `The bid is ${'very '.repeat(90)}low.` }, { id: 'r2' }] })
  assert.match(
    (long.body as { error: string }).error,
    /^1 of 2 items failed on the ad network: r1\. /,
    'the name stays without a long reason',
  )
  const resourceName = (at: number) => `customers/1234567890/recommendations/${'Q2F'.repeat(30)}${at}`
  const many = await confirmed({
    data: [1, 2, 3, 4, 5].map((at) => ({ resourceName: resourceName(at), status: 'failed', error: 'The recommendation has expired.' })),
  })
  const { error } = many.body as { error: string }
  assert.equal(relayedWords(error), error, 'the web app shows the whole sentence')
  assert.match(error, /^5 of 5 items failed on the ad network: customers.+, …\. Stage a new change for the items that failed\.$/)
  assert.equal((all.body as Json).error, '1 of 1 items failed on the ad network: r1. Stage a new change for the items that failed.')
  assert.equal((await confirmed({ data: [{ id: 'r2', status: 'applied' }] })).status, 200)
  assert.equal((await confirmed({ id: CAMPAIGN, status: 'failed' })).status, 200, 'the status of the object itself is not an item')
})

test('one setting moves the MCP server and the Ads tab together: v2 by default, v1 with MCP_ZERNIO_URL', () => {
  const load = (env: NodeJS.ProcessEnv) => loadMcpServers(MCP_SERVERS_FILE, { MCP_ZERNIO_API_KEY: 'k', ...env })
  const urlOf = (env: NodeJS.ProcessEnv) => (load(env).servers.zernio as { url: string }).url
  assert.equal(urlOf({}), 'https://mcp.zernio.com/v2/mcp')
  assert.equal(zernioApiOf(load({})), 'v2')
  const back = { MCP_ZERNIO_URL: 'https://mcp.zernio.com/mcp' }
  assert.equal(urlOf(back), 'https://mcp.zernio.com/mcp')
  assert.equal(zernioApiOf(load(back)), 'v1')
})

// ---- The values that the person saw are compared right before the confirm

const BUDGET = { field: 'budget.amount', before: 40, after: 60, beforeAvailable: true }
const budgetChange = (before: number, id = ID) =>
  change({
    id,
    input: { params: { campaignId: CAMPAIGN }, query: {}, body: { budget: { amount: 60 } } },
    diff: [{ ...BUDGET, before }],
  })
const CONFIRM = `POST /ads/changes/${ID}/confirm`
const AT_40 = await seenOf(budgetChange(40))

test('an approve goes on only with the values that the person saw', async () => {
  const at = (before: number) => ({
    ...OBJECTS,
    [`GET /ads/changes/${ID}`]: { status: 200, body: budgetChange(before) },
    [CONFIRM]: { status: 200, body: change({ status: 'confirmed' }) },
  })
  const same = zernio(at(40))
  assert.equal((await same.client.decide(ID, 'approve', AT_40)).status, 200)
  assert.ok(same.calls.includes(CONFIRM))

  // Another chat's change went live meanwhile: Zernio moved the value that this one starts from, and would take it.
  const moved = zernio(at(50))
  const refused = await moved.client.decide(ID, 'approve', AT_40)
  assert.deepEqual(refused, {
    status: 409,
    body: { error: 'Not confirmed. Its values changed. Look at the list and confirm it again.', code: 'invalid_resource_state' },
  })
  // An old page sends no values.
  const old = await moved.client.decide(ID, 'approve')
  assert.equal(old.status, 409)
  assert.match(JSON.stringify(old.body), /Reload the page/)
  assert.ok(!moved.calls.includes(CONFIRM), 'nothing was confirmed')
})

test('an approve whose values cannot be compared confirms nothing', async () => {
  const lost = { status: 0, throws: true }
  for (const [read, status] of [
    [{ status: 404 }, 409],
    [{ status: 200, body: { ...budgetChange(40), status: 'confirmed' } }, 409],
    [{ status: 429 }, 503],
    [lost, 503],
  ] as const) {
    const { client, calls } = zernio({
      ...OBJECTS,
      [`GET /ads/changes/${ID}`]: read,
      [CONFIRM]: { status: 200, body: change({ status: 'confirmed' }) },
    })
    assert.equal((await client.decide(ID, 'approve', AT_40)).status, status)
    assert.ok(!calls.includes(CONFIRM))
  }
})

test('two confirms at the same moment: the second one compares after the first one is done', async () => {
  // As Zernio does it: the confirm of one change moves the values that the other one starts from.
  let budget = 40
  const calls: string[] = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).slice('https://api.zernio.com/v2'.length)
    calls.push(`${init?.method} ${path}`)
    const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
    if (path.endsWith('/confirm')) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      budget = 60
      return answer(change({ status: 'confirmed' }))
    }
    if (path.startsWith('/ads/changes/')) return answer(budgetChange(budget, path.split('/')[3]))
    return answer((OBJECTS as Record<string, { body: unknown }>)[`GET ${path}`]?.body ?? {})
  }) as typeof fetch
  // Two clients, as the cloud makes them: they share the turn.
  const turn = confirmTurns()
  const client = () => adChangesClient({ apiKey: 'sk_test', fetchImpl, turn })
  const [first, second] = await Promise.all([client().decide(ID, 'approve', AT_40), client().decide(OTHER, 'approve', AT_40)])
  assert.deepEqual([first.status, second.status], [200, 409])
  assert.equal(calls.filter((call) => call.startsWith('POST')).length, 1)
})

test('what refuses a confirm right before it goes out is the answer, and nothing is sent', async () => {
  const { client, calls } = zernio({ ...OBJECTS, [`GET /ads/changes/${ID}`]: { status: 200, body: budgetChange(40) } })
  const refusal = { status: 403, body: { error: 'Not any more.' } }
  assert.deepEqual(await client.decide(ID, 'approve', AT_40, async () => refusal), refusal)
  assert.equal(calls.filter((call) => JSON.stringify(call).includes('/confirm')).length, 0)
})

test('a confirm that waits too long for another one is refused, and the next one goes on when that ends', async () => {
  const turn = confirmTurns(10)
  let end!: () => void
  const first = turn(() => new Promise<string>((resolve) => (end = () => resolve('first'))))
  assert.equal(await turn(async () => 'second'), null)
  end()
  assert.equal(await first, 'first')
  assert.equal(await turn(async () => 'third'), 'third')
  await assert.rejects(turn(async () => Promise.reject(new Error('failed'))))
  assert.equal(await turn(async () => 'fourth'), 'fourth', 'a failed confirm frees the turn')
})

test('the campaigns of a change: of its target, of the parents it names, and each one of a bulk change', async () => {
  const of = async (over: Json, objects: Record<string, Reply> = OBJECTS) =>
    zernio({ [`GET /ads/changes/${ID}`]: { status: 200, body: change(over) }, ...objects }).client.campaignsOf(ID)
  assert.deepEqual(await of({}), ['111'])
  const adSet = { [`GET /ad-sets/${AD_SET}`]: { status: 200, body: { platformAdSetId: '222', platformCampaignId: '333' } } }
  const input = { params: { adSetId: AD_SET }, query: {}, body: {} }
  assert.deepEqual(await of({ operation: 'updateAdSet', target: { type: 'ad_set', id: AD_SET }, input }, adSet), ['333'])
  const inside = { params: { adAccountId: ACCOUNT }, query: {}, body: { campaignId: CAMPAIGN } }
  assert.deepEqual(await of({ operation: 'createAdSet', target: { type: 'ad_account', id: ACCOUNT }, input: inside }), ['111'])
  const byNetworkId = { params: { adAccountId: ACCOUNT }, query: {}, body: { existingCampaignId: '555', name: 'A' } }
  assert.deepEqual(await of({ operation: 'createAdAccountAd', target: { type: 'ad', id: null }, input: byNetworkId }), ['555'])
  const campaigns = ['111', '444'].map((platformCampaignId) => ({ platform: 'google', platformCampaignId }))
  const bulk = { params: {}, query: {}, body: { status: 'paused', campaigns } }
  assert.deepEqual(await of({ operation: 'createCampaignStatusChange', target: null, input: bulk }), ['111', '444'])
  assert.equal(await of({}, {}), null, 'not known when Zernio does not give the object')
  assert.equal(await zernio({}).client.campaignsOf(ID), null)
})

test('the start value of a Google bid is the one that Zernio read from Google and checks, not its daily copy', async () => {
  const bid = (before: number) =>
    change({
      input: { params: { campaignId: CAMPAIGN }, query: {}, body: { bidStrategy: 'COST_CAP', bidAmount: 30 } },
      preview: { before: { bidStrategy: 'COST_CAP', bidAmount: before, roasAverageFloor: null }, after: {} },
      diff: [{ field: 'bidAmount', before, after: 30, beforeAvailable: true }],
    })
  const copy = { status: 200, body: { biddingStrategyType: 'MAXIMIZE_CONVERSIONS', bidSpec: { bidStrategy: 'COST_CAP', bidAmount: 10 } } }
  const at = (before: number, bidding: Reply = copy) =>
    zernio({
      ...OBJECTS,
      [`GET /campaigns/${CAMPAIGN}/bidding`]: bidding,
      'GET /ads/changes?status=staged&limit=50': page([{ id: ID }]),
      [`GET /ads/changes/${ID}`]: { status: 200, body: bid(before) },
      [CONFIRM]: { status: 200, body: change({ status: 'confirmed' }) },
    })
  const listed = async (before: number) => ((await at(before).client.listStaged()).body as { changes: Json[] }).changes[0]!
  const [first, moved] = [await listed(10), await listed(25)]
  assert.deepEqual(first.diff, [entry('bidStrategy', 'COST_CAP'), { field: 'bidAmount', before: 10, after: 30, beforeAvailable: true }])
  // Someone set 25 in Google Ads, and Zernio read it: the page shows it, and says that the copy has another value.
  const [, amount, uncertain] = moved.diff as Json[]
  assert.deepEqual(amount, { field: 'bidAmount', before: 25, after: 30, beforeAvailable: true })
  assert.match(String(uncertain!.after), /is not certain/)
  const { client, calls } = at(25)
  assert.equal((await client.decide(ID, 'approve', first.version as string)).status, 409)
  assert.ok(!calls.includes(CONFIRM))
  assert.equal((await client.decide(ID, 'approve', moved.version as string)).status, 200)
  // The copy cannot be read now. Where it agreed, nothing is different; else Madison cannot tell, and says so.
  const busy = { status: 429 }
  assert.equal((await at(10, busy).client.decide(ID, 'approve', first.version as string)).status, 200)
  const unknown = at(25, busy)
  const unsure = await unknown.client.decide(ID, 'approve', moved.version as string)
  assert.equal(unsure.status, 503)
  assert.match(JSON.stringify(unsure.body), /Its values changed, or Zernio did not give all of them\. Look at the list/)
  assert.ok(!unknown.calls.includes(CONFIRM))
})

test('a change that was edited to go to another account or object is not the one that the person saw', async () => {
  const goal = (over: Json) =>
    change({
      operation: 'createCustomGoal',
      target: { type: 'custom_goal', id: null, name: 'G' },
      input: { params: {}, query: {}, body: { adAccountId: ACCOUNT, connectionId: '1', name: 'G' } },
      ...over,
    })
  const seen = await seenOf(goal({}))
  assert.equal(await seenOf(JSON.parse(JSON.stringify(goal({})))), seen)
  assert.notEqual(await seenOf(goal({ adAccountId: AD_SET })), seen)
  assert.notEqual(
    await seenOf(goal({ input: { params: {}, query: {}, body: { adAccountId: ACCOUNT, connectionId: '2', name: 'G' } } })),
    seen,
  )
  assert.notEqual(await seenOf(goal({ target: { type: 'custom_goal', id: AD_SET, name: 'G' } })), seen)
  // The order of the keys says nothing.
  const { id, ...rest } = goal({})
  assert.equal(await seenOf({ ...rest, id }), seen)
})

test('a list of many entries is compared in little time, and only what Zernio does not show is added', async () => {
  const ids = Array.from({ length: 60_000 }, (_, i) => `k${i}`)
  const begin = process.cpuUsage()
  const wire = await wireChangeOf(
    {
      ...change({ operation: 'createAdAccountKeywords' }),
      input: { body: { keywords: [...ids, 'new'] } },
      diff: [{ field: 'keywords', before: null, after: [...ids].reverse(), beforeAvailable: false }],
    },
    { readIds: async () => null, readBidding: async () => null },
  )
  const diff = wire.diff as { field: string; after: unknown }[]
  const { user, system } = process.cpuUsage(begin)
  assert.deepEqual(diff.at(-1)!.after, ['new'])
  assert.ok((user + system) / 1000 < 5000)
})
