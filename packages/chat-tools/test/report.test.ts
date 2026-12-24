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

test('a report has no picture, in any form', () => {
  const said = /markdown images are not allowed/
  for (const text of [
    'See ![chart](https://files.example/x.png)',
    'See ![chart][p]\n\n[p]: https://files.example/x.png',
    'See ![a [b] c](https://files.example/x.png)',
    'See ![p]\n\n[p]: https://files.example/x.png',
    'See <img src="https://files.example/x.png">',
    'See <IMG\nsrc="https://files.example/x.png">',
    'See `![p](https://files.example/x.png)`',
    'See ![a\\] b](https://files.example/x.png)',
    'See ![p]\n\n> [p]: https://files.example/x.png',
    'See <img alt=">" src="https://files.example/x.png">',
    "See <img alt=it's src=https://files.example/x.png>",
    `See <img alt="${'long '.repeat(500)}" src="https://files.example/x.png">`,
    'See <picture><source srcset="https://files.example/x.png"></picture>',
  ])
    assert.match(problemOf({ ...REPORT, blocks: [{ type: 'markdown', text }] }), said, text)
  for (const text of [
    'Spend rose! [The page](https://shop.example/a) has 3 < 4 images.',
    '12 `<img>` tags have no alt text, and the <video> tag plays by itself.',
    'It reads rows![0] of the sheet, and Sale![1] too. See [the page](https://shop.example/a) and a note[^1].\n\n[^1]: A note.',
  ])
    assert.ok(readReport({ ...REPORT, blocks: [{ type: 'markdown', text }] }).ok, text)
})

test('the answer opens with the id and the revision, which the chat reads', () => {
  const reportId = 'a'.repeat(24)
  const [first, second] = publishedAnswer({ reportId, revision: 2 }).content[0]!.text.split('\n')
  assert.deepEqual(JSON.parse(first!), { reportId, revision: 2 })
  assert.match(second!, /^Report revised \(revision 2\)/)
})
