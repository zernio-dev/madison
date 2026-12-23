import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readReport, REPORT_EVENT } from '@madison/chat-tools'
import { publishReport, REPORT_TOOL } from '../src/reports.ts'
import { Store } from '../src/store.ts'
import { MADISON_TOOLS } from '../src/tools.ts'

const chart = () => ({
  type: 'bar',
  title: 'Spend by campaign',
  x: { key: 'campaign', type: 'category' },
  series: [{ key: 'spend', label: 'Spend', format: 'currency' }],
  data: [
    { campaign: 'Brand', spend: 120 },
    { campaign: 'API', spend: 340 },
  ],
  currency: 'EUR',
})

const report = () => ({
  title: 'Weekly performance',
  summary: 'Spend up 12%, CPA flat',
  blocks: [
    { type: 'markdown', text: '## Summary\n\nSpend rose.' },
    { type: 'chart', chart: chart() },
  ],
})

/** What the check says of an input, after its first line; null: a report. */
const checkReport = (input: unknown): string | null => {
  const read = readReport(input)
  return read.ok ? null : text(read.answer).split('\n').slice(1).join('\n')
}

function setup() {
  const store = new Store(':memory:')
  store.createSession({ id: 's1', userEmail: 'a@example.com', permissionMode: 'default', model: null })
  store.createSession({ id: 's2', userEmail: 'b@example.com', permissionMode: 'default', model: null })
  const reports = (sessionId: string) => store.eventsAfter(sessionId, 0).filter((e) => e.type === REPORT_EVENT)
  return { store, reports }
}

const text = (res: ReturnType<typeof publishReport>) => res.content[0]!.text
const ids = (res: ReturnType<typeof publishReport>) => JSON.parse(text(res).split('\n')[0]!)

test('publish_report is pre-approved', () => {
  assert.equal(REPORT_TOOL, 'mcp__madison__publish_report')
  assert.ok(MADISON_TOOLS.includes(REPORT_TOOL))
})

test('a new report gets an id, revision 1 and a session.report event', () => {
  const { store, reports } = setup()
  const res = publishReport({ sessionId: 's1', store }, report())
  assert.equal(res.isError, undefined)
  const { reportId, revision } = ids(res)
  assert.match(reportId, /^[0-9a-f]{24}$/)
  assert.equal(revision, 1)
  const events = reports('s1')
  assert.equal(events.length, 1)
  assert.equal(typeof events[0]!.seq, 'number')
  assert.deepEqual(events[0]!.payload, { reportId, revision: 1, ...report() })
  assert.deepEqual(reports('s2'), [])
  store.close()
})

test('revising by reportId bumps the revision under the same id', () => {
  const { store, reports } = setup()
  const ctx = { sessionId: 's1', store }
  const { reportId } = ids(publishReport(ctx, report()))
  const second = ids(publishReport(ctx, { ...report(), reportId, title: 'Weekly performance (v2)' }))
  assert.deepEqual(second, { reportId, revision: 2 })
  assert.deepEqual(ids(publishReport(ctx, { ...report(), reportId })), { reportId, revision: 3 })
  // A second report in the same session counts on its own.
  const other = ids(publishReport(ctx, report()))
  assert.notEqual(other.reportId, reportId)
  assert.equal(other.revision, 1)
  assert.deepEqual(
    reports('s1').map((e) => [e.payload.reportId, e.payload.revision]),
    [
      [reportId, 1],
      [reportId, 2],
      [reportId, 3],
      [other.reportId, 1],
    ],
  )
  assert.equal(reports('s1')[1]!.payload.title, 'Weekly performance (v2)')
  store.close()
})

test('an unknown id or one from another session is rejected', () => {
  const { store, reports } = setup()
  const unknown = publishReport({ sessionId: 's1', store }, { ...report(), reportId: 'a'.repeat(24) })
  assert.equal(unknown.isError, true)
  assert.match(text(unknown), /No report a{24} was published in this conversation/)
  const { reportId } = ids(publishReport({ sessionId: 's2', store }, report()))
  const foreign = publishReport({ sessionId: 's1', store }, { ...report(), reportId })
  assert.equal(foreign.isError, true)
  assert.match(text(foreign), /was published in this conversation/)
  const malformed = publishReport({ sessionId: 's1', store }, { ...report(), reportId: 'ABC' })
  assert.equal(malformed.isError, true)
  assert.match(text(malformed), /reportId: 24 lowercase hex/)
  assert.deepEqual(reports('s1'), [])
  store.close()
})

test('a bad chart or a bad block is rejected with a readable message and no event', () => {
  const { store, reports } = setup()
  const ctx = { sessionId: 's1', store }
  const badChart = { ...chart(), series: [{ key: 'clicks', label: 'Clicks' }] }
  const res = publishReport(ctx, { ...report(), blocks: [{ type: 'chart', chart: badChart }] })
  assert.equal(res.isError, true)
  assert.match(text(res), /fix it and call again/)
  assert.match(text(res), /blocks\.0\.chart\.data: key "clicks" appears in no row/)
  assert.match(checkReport({ ...report(), blocks: [] })!, /^blocks: /)
  assert.match(
    checkReport({ ...report(), blocks: [{ type: 'markdown', text: 'See ![chart](https://x.com/a.png)' }] })!,
    /markdown images are not allowed/,
  )
  assert.match(checkReport({ ...report(), blocks: [{ type: 'image', url: 'x' }] })!, /^blocks\.0/)
  assert.match(checkReport({ ...report(), summary: 'two\nlines' })!, /^summary: one line/)
  assert.match(checkReport({ ...report(), title: '' })!, /^title: /)
  assert.equal(checkReport(report()), null)
  assert.deepEqual(reports('s1'), [])
  store.close()
})
