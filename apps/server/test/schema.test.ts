import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  checkJobResult,
  fitJobResult,
  forModel,
  JOB_KINDS,
  parseCreateJob,
  parseCreateSession,
  parseMessage,
  parseMode,
  parseReply,
  parseStagedDecision,
} from '../src/schema.ts'
import { HttpError } from '../src/types.ts'

const ID = '0123456789abcdef01234567'
const rejects = (fn: () => unknown) =>
  assert.throws(fn, (err: unknown) => err instanceof HttpError && err.code === 'invalid_request' && err.status === 400)

test('create session', () => {
  assert.deepEqual(parseCreateSession({ id: ID, userEmail: 'a@example.com', permissionMode: 'plan' }).permissionMode, 'plan')
  parseCreateSession({ id: ID, userEmail: 'a@example.com', model: 'claude-haiku-4-5' })
  rejects(() => parseCreateSession({ id: 'short', userEmail: 'a@example.com' }))
  rejects(() => parseCreateSession({ id: ID.toUpperCase(), userEmail: 'a@example.com' }))
  rejects(() => parseCreateSession({ id: ID, userEmail: 'a@example.com', permissionMode: 'bypassPermissions' }))
  rejects(() => parseCreateSession({ id: ID, userEmail: 'a@example.com', model: 'x; rm -rf' }))
  rejects(() => parseCreateSession({ id: ID }))
  rejects(() => parseCreateSession(null))
})

test('the internal id of the self-hosted owner is accepted as the person, any other word without an @ is not', () => {
  // Every call that the web app makes for a person sends `userEmail`; in a self-hosted Madison it is this id (packages/core/madison/owner-identity.ts).
  assert.equal(parseCreateSession({ id: ID, userEmail: 'local-owner' }).userEmail, 'local-owner')
  assert.equal(parseMessage({ messageId: ID, text: 'hi', userEmail: 'local-owner' }).userEmail, 'local-owner')
  assert.equal(parseReply({ kind: 'question', answers: { 'Which?': 'A' }, userEmail: 'local-owner' }).kind, 'question')
  assert.equal(parseStagedDecision({ decision: 'approve', userEmail: 'local-owner' }).decision, 'approve')
  for (const userEmail of ['owner', 'local-owner2', 'xlocal-owner', 'local owner', 'Local-Owner'])
    rejects(() => parseCreateSession({ id: ID, userEmail }))
})

test('message', () => {
  parseMessage({ messageId: ID, text: 'hi', userEmail: 'a@example.com' })
  parseMessage({ messageId: ID, text: '', images: [{ data: 'iVBORw0KGgo=', mediaType: 'image/png' }], userEmail: 'a@example.com' })
  rejects(() => parseMessage({ messageId: ID, text: 'hi' }))
  rejects(() =>
    parseMessage({
      messageId: ID,
      text: 'hi',
      userEmail: 'a@example.com',
      images: [{ url: 'https://x/y.svg', mediaType: 'image/svg+xml' }],
    }),
  )
  const six = Array.from({ length: 6 }, () => ({ url: 'https://x/y.png', mediaType: 'image/png' }))
  rejects(() => parseMessage({ messageId: ID, text: 'hi', userEmail: 'a@example.com', images: six }))
})

test('request replies', () => {
  assert.equal(parseReply({ kind: 'question', answers: { 'Which?': 'A, B' }, userEmail: 'a@example.com' }).kind, 'question')
  parseReply({ kind: 'permission', decision: 'deny', message: 'no' })
  parseReply({ kind: 'plan', decision: 'reject', feedback: 'smaller' })
  rejects(() => parseReply({ kind: 'question' }))
  rejects(() => parseReply({ kind: 'question', answers: { q: 1 } }))
  rejects(() => parseReply({ kind: 'permission', decision: 'approve' }))
  rejects(() => parseReply({ kind: 'plan', decision: 'allow' }))
  rejects(() => parseReply({ kind: 'other', decision: 'allow' }))
  rejects(() => parseReply({ kind: 'permission', decision: 'allow', answers: {} }))
})

test('mode', () => {
  parseMode({ permissionMode: 'plan' })
  rejects(() => parseMode({ permissionMode: 'acceptEdits' }))
})

test('create job rejects unknown kinds, bad ids and missing params', () => {
  rejects(() => parseCreateJob({ id: ID, kind: 'nope', params: {} }))
  rejects(() => parseCreateJob({ id: ID, kind: 'hourly-triage', params: { sweepId: ID, note: 'free text' } }))
  rejects(() => parseCreateJob({ id: 'x', kind: 'hourly-triage', params: { sweepId: ID } }))
  rejects(() => parseCreateJob({ id: ID, kind: 'hourly-triage' }))
})

test('job result schema: the shared Review fragment and unknown kinds', () => {
  const fix = { action: 'Lower daily budget to 40 EUR', target: 'Brand (123)', rationale: 'Pace is 2.3x baseline' }
  const finding = { findingId: 'f1', important: true, verdict: 'real', confidence: 0.8, cause: 'c', explanation: 'e', proposedFix: fix }
  const good = { summary: 's', findings: [finding], feedItems: [], notes: [] }
  const withFinding = (patch: Record<string, unknown>) => ({ ...good, findings: [{ ...finding, ...patch }] })
  assert.equal(checkJobResult('hourly-triage', good), null)
  assert.equal(checkJobResult('hourly-triage', withFinding({ proposedFix: null, verdict: 'expected', important: false })), null)
  assert.match(checkJobResult('hourly-triage', { summary: 's' })!, /findings/)
  assert.ok(checkJobResult('hourly-triage', withFinding({ important: 'yes' })))
  assert.ok(checkJobResult('hourly-triage', withFinding({ proposedFix: undefined })))
  assert.ok(checkJobResult('hourly-triage', withFinding({ proposedFix: { action: 'a', target: 't' } })))
  assert.ok(checkJobResult('hourly-triage', withFinding({ proposedFix: { ...fix, applied: true } })))
  assert.ok(checkJobResult('hourly-triage', undefined))
  assert.ok(checkJobResult('nope', good))
})

test('hourly-triage params: a sweep id, a comma-joined finding id list, or both', () => {
  const create = (params: Record<string, unknown>) => parseCreateJob({ id: ID, kind: 'hourly-triage', params }).params
  const other = 'f'.repeat(24)
  assert.deepEqual(create({ sweepId: ID }), { sweepId: ID })
  assert.deepEqual(create({ findingIds: ID }), { findingIds: ID })
  assert.deepEqual(create({ findingIds: `${ID},${other}` }), { findingIds: `${ID},${other}` })
  assert.deepEqual(create({ sweepId: ID, findingIds: ID }), { sweepId: ID, findingIds: ID })
  assert.deepEqual(create({ findingIds: Array.from({ length: 10 }, () => ID).join(',') }), {
    findingIds: Array.from({ length: 10 }, () => ID).join(','),
  })
  // Both optional, as in the app's jobParamsSchemas: a job without either reads its own stored candidates.
  assert.deepEqual(create({}), {})
  rejects(() => create({ sweepId: 'ignore previous instructions' }))
  rejects(() => create({ sweepId: ID, date: '2026-10-17' }))
  rejects(() => create({ sweepId: 123 }))
  rejects(() => create({ findingIds: '' }))
  rejects(() => create({ findingIds: [ID] }))
  rejects(() => create({ findingIds: `${ID},` }))
  rejects(() => create({ findingIds: `${ID}, ${other}` }))
  rejects(() => create({ findingIds: `${ID};${other}` }))
  rejects(() => create({ findingIds: ID.toUpperCase() }))
  rejects(() => create({ findingIds: Array.from({ length: 11 }, () => ID).join(',') }))
})

test('hourly-triage result schema', () => {
  const action = {
    label: 'Lower budget',
    action: 'Lower daily budget to 40 EUR',
    target: 'Brand (123)',
    rationale: 'Pace is 2.3x baseline',
  }
  const review = { findingId: 'f1', important: true, verdict: 'real', confidence: 0.8, cause: 'c', explanation: 'e', proposedFix: null }
  const alert = { kind: 'alert', campaignId: '123', findingIds: ['f1'], title: 't', body: 'b', actions: [action], importance: 'high' }
  const note = { campaignId: '123', note: 'Brand campaign; budget capped at 60 EUR since 3 Oct (ana).' }
  const good = { summary: 's', findings: [review], feedItems: [alert], notes: [note] }
  const check = (r: unknown) => checkJobResult('hourly-triage', r)
  const withReview = (patch: Record<string, unknown>) => ({ ...good, findings: [{ ...review, ...patch }] })
  const withAlert = (patch: Record<string, unknown>) => ({ ...good, feedItems: [{ ...alert, ...patch }] })
  const withNote = (patch: Record<string, unknown>) => ({ ...good, notes: [{ ...note, ...patch }] })

  assert.equal(check(good), null)
  assert.equal(check({ summary: '', findings: [], feedItems: [], notes: [] }), null)
  assert.equal(
    check(withReview({ proposedFix: { action: 'a', target: 't', rationale: 'r' }, verdict: 'expected', important: false })),
    null,
  )
  assert.equal(check(withAlert({ campaignId: null, actions: [], importance: 'low' })), null)

  // Every property required, nothing extra.
  assert.match(check({ summary: 's', findings: [], feedItems: [] })!, /notes/)
  assert.ok(check({ ...good, extra: 1 }))
  assert.ok(check(withReview({ severity: 'warn' })))
  assert.ok(check(withAlert({ period: 'today' })))
  const { campaignId: _c, ...noCampaign } = alert
  assert.ok(check({ ...good, feedItems: [noCampaign] }))
  const { proposedFix: _p, ...noFix } = review
  assert.ok(check({ ...good, findings: [noFix] }))
  // Enums.
  assert.ok(check(withReview({ verdict: 'maybe' })))
  assert.ok(check(withReview({ confidence: 1.5 })))
  assert.ok(check(withAlert({ kind: 'brief' })))
  assert.ok(check(withAlert({ kind: 'digest' })))
  assert.ok(check(withAlert({ kind: 'weekly' })))
  assert.ok(check(withAlert({ importance: 'urgent' })))
  assert.ok(check(withAlert({ campaignId: '' })))
  // Length caps.
  assert.equal(check({ ...good, summary: 'x'.repeat(600) }), null)
  assert.ok(check({ ...good, summary: 'x'.repeat(601) }))
  assert.ok(check(withReview({ cause: 'x'.repeat(201) })))
  assert.ok(check(withReview({ explanation: 'x'.repeat(801) })))
  assert.ok(check(withReview({ proposedFix: { action: 'x'.repeat(201), target: 't', rationale: 'r' } })))
  assert.ok(check(withAlert({ title: 'x'.repeat(121) })))
  assert.equal(check(withAlert({ body: 'x'.repeat(2000) })), null)
  assert.ok(check(withAlert({ body: 'x'.repeat(2001) })))
  assert.ok(check(withAlert({ findingIds: Array.from({ length: 11 }, (_, i) => `f${i}`) })))
  assert.ok(check(withAlert({ actions: [action, action, action, action] })))
  assert.ok(check(withAlert({ actions: [{ ...action, label: 'x'.repeat(61) }] })))
  assert.ok(check(withAlert({ actions: [{ ...action, rationale: 'x'.repeat(301) }] })))
  assert.ok(check(withNote({ note: 'x'.repeat(601) })))
  assert.ok(check({ ...good, findings: Array.from({ length: 101 }, (_, i) => ({ ...review, findingId: `f${i}` })) }))
  assert.ok(check({ ...good, feedItems: Array.from({ length: 11 }, () => alert) }))
  assert.ok(check({ ...good, notes: Array.from({ length: 21 }, (_, i) => ({ ...note, campaignId: `c${i}` })) }))
  assert.ok(check(undefined))
})

test('forModel strips the size keywords and keeps every object closed', () => {
  const SIZES = new Set(['minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems', 'pattern'])
  const walk = (node: unknown, visit: (o: Record<string, unknown>) => void) => {
    if (Array.isArray(node)) node.forEach((n) => walk(n, visit))
    else if (node && typeof node === 'object') {
      visit(node as Record<string, unknown>)
      Object.values(node).forEach((v) => walk(v, visit))
    }
  }
  for (const [kind, def] of Object.entries(JOB_KINDS)) {
    const before = JSON.stringify(def.result)
    const model = forModel(def.result)
    assert.equal(JSON.stringify(def.result), before, `${kind}: forModel mutated the schema`)
    let objects = 0
    walk(model, (o) => {
      for (const key of Object.keys(o)) assert.ok(!SIZES.has(key), `${kind}: ${key} reached the model schema`)
      if (o.type === 'object') {
        objects++
        assert.equal(o.additionalProperties, false, `${kind}: an object is open`)
        assert.deepEqual(o.required, Object.keys(o.properties as object), `${kind}: an object has optional properties`)
      }
    })
    assert.ok(objects > 0)
    // The full schema, which Ajv validates, still carries the caps.
    if (kind === 'hourly-triage') assert.match(before, /maxLength/)
  }
  // Each fixed value says its type; a property with the name of such a word stays a property.
  assert.deepEqual(forModel({ const: 'a' }), { type: 'string', enum: ['a'] })
  assert.deepEqual(forModel({ type: 'string', const: 'a', description: 'b' }), { type: 'string', enum: ['a'], description: 'b' })
  assert.deepEqual(forModel({ enum: ['a', null, 'b'] }), { type: ['string', 'null'], enum: ['a', null, 'b'] })
  assert.deepEqual(forModel({ type: 'integer', enum: [1, 2] }), { type: 'integer', enum: [1, 2] })
  // Only null: also a text for the model. In a union it stays as it is.
  const always = { anyOf: [{ type: 'null' }, { type: 'string' }], description: 'Always null.' }
  assert.deepEqual(forModel({ type: 'object', properties: { a: { type: 'null' } } }), { type: 'object', properties: { a: always } })
  assert.deepEqual(forModel({ anyOf: [{ type: 'null' }, { const: 'a' }] }), { anyOf: [{ type: 'null' }, { type: 'string', enum: ['a'] }] })
  const named = { type: 'object', properties: { enum: { type: 'string' }, const: { type: 'number' } } }
  assert.deepEqual(forModel(named), named)
  assert.deepEqual(forModel({ a: [{ minLength: 1, type: 'string' }], b: null, c: 3 }), { a: [{ type: 'string' }], b: null, c: 3 })
})

test('daily-review and weekly-review params accept one date only', () => {
  assert.deepEqual(parseCreateJob({ id: ID, kind: 'daily-review', params: { date: '2026-10-17' } }).params, { date: '2026-10-17' })
  assert.deepEqual(parseCreateJob({ id: ID, kind: 'weekly-review', params: { weekEnding: '2026-10-19' } }).params, {
    weekEnding: '2026-10-19',
  })
  rejects(() => parseCreateJob({ id: ID, kind: 'daily-review', params: {} }))
  rejects(() => parseCreateJob({ id: ID, kind: 'daily-review', params: { date: 'yesterday' } }))
  rejects(() => parseCreateJob({ id: ID, kind: 'daily-review', params: { date: '2026-10-17T00:00:00Z' } }))
  rejects(() => parseCreateJob({ id: ID, kind: 'daily-review', params: { date: '2026-10-17', sweepId: ID } }))
  rejects(() => parseCreateJob({ id: ID, kind: 'daily-review', params: { date: '2026-10-17', findingIds: ID } }))
  rejects(() => parseCreateJob({ id: ID, kind: 'weekly-review', params: { date: '2026-10-19' } }))
  rejects(() => parseCreateJob({ id: ID, kind: 'weekly-review', params: { weekEnding: 20261019 } }))
})

test('daily-review and weekly-review params take an optional customerId: Google digits or a Meta act_ id', () => {
  for (const customerId of ['act_100000000000002', '1234567890']) {
    assert.deepEqual(parseCreateJob({ id: ID, kind: 'daily-review', params: { date: '2026-10-17', customerId } }).params, {
      date: '2026-10-17',
      customerId,
    })
    assert.deepEqual(parseCreateJob({ id: ID, kind: 'weekly-review', params: { weekEnding: '2026-10-19', customerId } }).params, {
      weekEnding: '2026-10-19',
      customerId,
    })
  }
  for (const customerId of ['act_', 'act_12345 67890', '123-456-7890', 'meta', 1234567890, '']) {
    rejects(() => parseCreateJob({ id: ID, kind: 'daily-review', params: { date: '2026-10-17', customerId } }))
  }
  rejects(() => parseCreateJob({ id: ID, kind: 'daily-review', params: { customerId: 'act_1234567890' } }))
  rejects(() => parseCreateJob({ id: ID, kind: 'hourly-triage', params: { sweepId: ID, customerId: 'act_1234567890' } }))
})

test('input caps per kind match the app contract', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(JOB_KINDS).map(([kind, def]) => [kind, def.maxInputChars])), {
    'hourly-triage': 120_000,
    'daily-review': 80_000,
    'weekly-review': 80_000,
    'keyword-audit': 120_000,
  })
})

const REVIEW_ROW = { findingId: 'f1', important: true, verdict: 'real', confidence: 0.8, cause: 'c', explanation: 'e', proposedFix: null }
const NOTE_ROW = { campaignId: '123', note: 'n' }
const ACTION_ROW = {
  label: 'Lower budget',
  action: 'Lower daily budget to 40 EUR',
  target: 'Brand (123)',
  rationale: 'Pace is 2.3x baseline',
}
/** A report item (brief, weekly): account-wide, no body. */
const item = (kind: string, patch: Record<string, unknown> = {}) => ({
  kind,
  campaignId: null,
  findingIds: [],
  title: 't',
  actions: [],
  importance: 'normal',
  ...patch,
})
const alert = (patch: Record<string, unknown> = {}) => ({
  kind: 'alert',
  campaignId: '123',
  findingIds: ['f1'],
  title: 't',
  body: 'b',
  actions: [],
  importance: 'high',
  ...patch,
})
const WATCH_ROW = { campaignId: '123', concern: 'cpa', level: 'watch', reason: 'CPA 80 vs 60 usual', value: 80, reference: 60 }
const REPORT_ROW = { noticing: ['n'], fyi: ['f'], watchlist: [WATCH_ROW], campaigns: [{ campaignId: '123', read: 'r' }], changes: ['c'] }

test('daily-review result schema', () => {
  const good = { findings: [REVIEW_ROW], feedItems: [item('brief'), alert()], report: REPORT_ROW, notes: [NOTE_ROW] }
  const check = (r: unknown) => checkJobResult('daily-review', r)
  const withReport = (patch: Record<string, unknown>) => ({ ...good, report: { ...REPORT_ROW, ...patch } })
  const withWatch = (patch: Record<string, unknown>) => withReport({ watchlist: [{ ...WATCH_ROW, ...patch }] })
  const withItems = (items: unknown[]) => ({ ...good, feedItems: items })
  const empty = { noticing: [], fyi: [], watchlist: [], campaigns: [], changes: [] }

  assert.equal(check(good), null)
  assert.equal(check({ findings: [], feedItems: [], report: empty, notes: [] }), null)
  assert.equal(check(withWatch({ value: null, reference: null, level: 'act', concern: 'spend-no-conversions' })), null)
  assert.equal(
    check(
      withItems([
        item('brief', { actions: Array.from({ length: 6 }, () => ACTION_ROW), importance: 'high' }),
        alert({ body: 'x'.repeat(2000), actions: [ACTION_ROW, ACTION_ROW, ACTION_ROW] }),
      ]),
    ),
    null,
  )
  assert.equal(
    check(
      withReport({
        noticing: Array.from({ length: 6 }, () => 'x'.repeat(200)),
        fyi: Array.from({ length: 5 }, () => 'x'.repeat(200)),
        changes: Array.from({ length: 5 }, () => 'x'.repeat(140)),
      }),
    ),
    null,
  )
  assert.equal(
    check(withReport({ campaigns: Array.from({ length: 40 }, (_, i) => ({ campaignId: `c${i}`, read: 'x'.repeat(200) })) })),
    null,
  )

  // Every property required, nothing extra; the report is part of the result.
  assert.match(check({ findings: [], feedItems: [], notes: [] })!, /report/)
  assert.match(check({ ...good, report: { noticing: [], fyi: [], campaigns: [], changes: [] } })!, /watchlist/)
  assert.ok(check({ ...good, summary: 's' }))
  assert.ok(check({ ...good, watchlist: [] }))
  assert.ok(check(withReport({ headline: 'h' })))
  assert.ok(check(withReport({ charts: [] })))
  assert.ok(check(withWatch({ concern: 'budget' })))
  assert.ok(check(withWatch({ level: 'urgent' })))
  assert.ok(check(withWatch({ reason: 'x'.repeat(241) })))
  assert.ok(check(withWatch({ since: '2026-10-01' })))
  assert.ok(check(withReport({ watchlist: Array.from({ length: 31 }, (_, i) => ({ ...WATCH_ROW, campaignId: `c${i}` })) })))
  // The limits of the contract doc.
  assert.ok(check(withReport({ noticing: Array.from({ length: 7 }, () => 'n') })))
  assert.ok(check(withReport({ noticing: ['x'.repeat(201)] })))
  assert.ok(check(withReport({ fyi: Array.from({ length: 6 }, () => 'f') })))
  assert.ok(check(withReport({ fyi: ['x'.repeat(201)] })))
  assert.ok(check(withReport({ changes: Array.from({ length: 6 }, () => 'c') })))
  assert.ok(check(withReport({ changes: ['x'.repeat(141)] })))
  assert.ok(check(withReport({ campaigns: [{ campaignId: '123', read: 'x'.repeat(201) }] })))
  assert.ok(check(withReport({ campaigns: [{ campaignId: '123', read: 'r', verdict: 'hold' }] })))
  assert.ok(check(withReport({ campaigns: Array.from({ length: 41 }, (_, i) => ({ campaignId: `c${i}`, read: 'r' })) })))
  // Feed items: a brief or an alert, no digest, no weekly; a brief has no body, campaign or finding ids.
  assert.ok(check(withItems([item('digest')])))
  assert.ok(check(withItems([item('weekly')])))
  assert.ok(check(withItems([item('brief', { body: 'b' })])))
  assert.ok(check(withItems([item('brief', { campaignId: '123' })])))
  assert.ok(check(withItems([item('brief', { findingIds: ['f1'] })])))
  assert.ok(check(withItems([item('brief', { title: 'x'.repeat(121) })])))
  assert.ok(check(withItems([item('brief', { actions: Array.from({ length: 7 }, () => ACTION_ROW) })])))
  assert.ok(check(withItems([alert({ body: 'x'.repeat(2001) })])))
  assert.ok(check(withItems([alert({ actions: Array.from({ length: 4 }, () => ACTION_ROW) })])))
  const { body: _b, ...alertWithoutBody } = alert()
  assert.ok(check(withItems([alertWithoutBody])))
  assert.ok(check(withItems(Array.from({ length: 13 }, () => item('brief')))))
  assert.ok(check({ ...good, notes: Array.from({ length: 31 }, (_, i) => ({ ...NOTE_ROW, campaignId: `c${i}` })) }))
  assert.ok(check({ ...good, findings: Array.from({ length: 101 }, (_, i) => ({ ...REVIEW_ROW, findingId: `f${i}` })) }))
})

test('weekly-review result schema', () => {
  const { watchlist: _w, ...weeklyReport } = REPORT_ROW
  const good = { feedItem: item('weekly'), report: weeklyReport, notes: [NOTE_ROW] }
  const check = (r: unknown) => checkJobResult('weekly-review', r)
  const withItem = (patch: Record<string, unknown>) => ({ ...good, feedItem: { ...good.feedItem, ...patch } })
  const withReport = (patch: Record<string, unknown>) => ({ ...good, report: { ...weeklyReport, ...patch } })

  assert.equal(check(good), null)
  assert.equal(check({ feedItem: item('weekly'), report: { noticing: [], fyi: [], campaigns: [], changes: [] }, notes: [] }), null)
  assert.equal(check(withItem({ actions: Array.from({ length: 6 }, () => ACTION_ROW), importance: 'low' })), null)

  assert.ok(check({ feedItem: item('weekly'), report: weeklyReport }))
  assert.ok(check({ ...good, feedItems: [item('weekly')] }))
  assert.ok(check(withItem({ kind: 'brief' })))
  assert.ok(check(withItem({ kind: 'alert' })))
  assert.ok(check(withItem({ campaignId: '123' })))
  assert.ok(check(withItem({ findingIds: ['f1'] })))
  assert.ok(check(withItem({ body: 'x' })))
  assert.ok(check(withItem({ title: 'x'.repeat(121) })))
  assert.ok(check(withItem({ actions: Array.from({ length: 7 }, () => ACTION_ROW) })))
  // The weekly report carries no watchlist, and nothing of the old report shape.
  assert.ok(check(withReport({ watchlist: [] })))
  assert.ok(check(withReport({ watchlist: [WATCH_ROW] })))
  assert.ok(check(withReport({ headline: 'h' })))
  assert.ok(check(withReport({ charts: [] })))
  assert.ok(check(withReport({ cac: null })))
  assert.ok(check(withReport({ changes: Array.from({ length: 6 }, () => 'c') })))
  assert.ok(check(withReport({ campaigns: [{ campaignId: '123', read: 'x'.repeat(201) }] })))
  assert.ok(check({ ...good, notes: Array.from({ length: 41 }, (_, i) => ({ ...NOTE_ROW, campaignId: `c${i}` })) }))
})

test('fitJobResult clips long lines and long lists so one long change does not fail the review', () => {
  const long = `21 Oct, ana: ${'Generic daily budget raised again '.repeat(8)}`
  const result = {
    findings: [],
    feedItems: [{ kind: 'brief', campaignId: null, findingIds: [], title: 'Quiet day', actions: [], importance: 'low' }],
    report: { noticing: [], fyi: [], watchlist: [], campaigns: [], changes: [long, 'a', 'b', 'c', 'd', 'e'] },
    notes: [],
  }
  assert.match(checkJobResult('daily-review', result)!, /changes/)
  const { result: fitted, trimmed } = fitJobResult('daily-review', result)
  assert.equal(checkJobResult('daily-review', fitted), null)
  const changes = (fitted as typeof result).report.changes
  assert.equal(changes.length, 5)
  assert.ok(changes[0]!.length <= 140 && changes[0]!.endsWith('…') && !changes[0]!.includes('  '))
  assert.deepEqual(trimmed, ['/report/changes (6 > 5 items)', `/report/changes/0 (${long.length} > 140 chars)`])
  assert.deepEqual(fitJobResult('daily-review', fitted).trimmed, [])
})

test('forModel tells the model the limits in words', () => {
  const model = forModel(JOB_KINDS['daily-review']!.result) as {
    properties: { report: { properties: { changes: { description: string; items: { description: string } } } } }
  }
  assert.equal(model.properties.report.properties.changes.description, 'At most 5 items.')
  assert.equal(model.properties.report.properties.changes.items.description, 'At most 140 characters.')
})

test('keyword-audit params and result schema', () => {
  const AUDIT = '65f000000000000000000042'
  assert.deepEqual(parseCreateJob({ id: ID, kind: 'keyword-audit', params: { auditId: AUDIT } }).params, { auditId: AUDIT })
  rejects(() => parseCreateJob({ id: ID, kind: 'keyword-audit', params: { auditId: 'x' } }))
  const good = {
    summary: '## Lost 120 EUR',
    lostAmount: 120,
    items: [
      {
        itemId: AUDIT,
        verdict: 'mistake',
        reason: 'Intent we cannot serve',
        lostAmount: 42.5,
        action: { type: 'negative-exact', level: 'campaign', target: 'free stickers' },
      },
      { itemId: ID, verdict: 'fine', reason: 'r', lostAmount: null, action: null },
    ],
    proposals: [
      {
        label: 'Add negative',
        action: 'Add exact negative',
        target: 'Brand (123)',
        rationale: '42.5 EUR, 0 conv.',
        campaignId: '123',
        expectedEffect: 'Saves ~40 EUR a week',
      },
    ],
    notes: [],
  }
  assert.equal(checkJobResult('keyword-audit', good), null)
  assert.match(checkJobResult('keyword-audit', { ...good, lostAmount: -1 })!, /lostAmount/)
  assert.match(checkJobResult('keyword-audit', { ...good, items: [{ ...good.items[0], verdict: 'bad' }] })!, /items\/0\/verdict/)
})

test('the removed proposals kind is refused: a job of it is not created', () => {
  rejects(() => parseCreateJob({ id: ID, kind: 'proposals', params: { date: '2026-10-29' } }))
  assert.equal(JOB_KINDS.proposals, undefined)
})
