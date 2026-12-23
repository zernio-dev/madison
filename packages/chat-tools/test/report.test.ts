import assert from 'node:assert/strict'
import { test } from 'node:test'
import { publishedAnswer, readReport } from '../src/index.ts'

const CHART = {
  type: 'bar',
  title: 'Spend by campaign',
  x: { key: 'campaign', type: 'category' },
  series: [{ key: 'spend', label: 'Spend' }],
  data: [{ campaign: 'Brand', spend: 120 }],
}
const REPORT = {
  title: 'Weekly performance',
  blocks: [
    { type: 'markdown', text: 'Spend rose.' },
    { type: 'chart', chart: CHART },
  ],
}
const problemOf = (input: unknown) => {
  const read = readReport(input)
  assert.equal(read.ok, false)
  return read.ok ? '' : read.answer.content[0]!.text
}

test('a report keeps only the fields of the tool, in the order of its blocks', () => {
  const read = readReport({ ...REPORT, workspaceId: 'other' })
  assert.ok(read.ok)
  assert.deepEqual(Object.keys(read.report).sort(), ['blocks', 'title'])
  assert.deepEqual(
    read.report.blocks.map(({ type }) => type),
    ['markdown', 'chart'],
  )
})

test('a wrong report says what to fix', () => {
  assert.match(problemOf({ ...REPORT, blocks: [] }), /^Invalid report, fix it and call again:\nblocks: /)
  assert.match(problemOf({ ...REPORT, summary: 'two\nlines' }), /summary: one line/)
  assert.match(problemOf({ ...REPORT, reportId: 'weekly' }), /reportId: 24 lowercase hex characters/)
  // A chart in a report has the rules of render_chart.
  const chart = { ...CHART, series: [{ key: 'clicks', label: 'Clicks' }] }
  assert.match(problemOf({ ...REPORT, blocks: [{ type: 'chart', chart }] }), /key "clicks" appears in no row/)
})

test('the answer opens with the id and the revision, which the chat reads', () => {
  const reportId = 'a'.repeat(24)
  const [first, second] = publishedAnswer({ reportId, revision: 2 }).content[0]!.text.split('\n')
  assert.deepEqual(JSON.parse(first!), { reportId, revision: 2 })
  assert.match(second!, /^Report revised \(revision 2\)/)
})
