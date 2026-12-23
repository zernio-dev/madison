import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkChartSpec, renderChart } from '../src/index.ts'

const valid = () => ({
  type: 'line',
  title: 'CPC by day',
  x: { key: 'date', type: 'time' },
  series: [
    { key: 'cpc', label: 'CPC', format: 'currency', axis: 'left' },
    { key: 'clicks', label: 'Clicks', axis: 'right' },
  ],
  data: [
    { date: '2026-10-01', cpc: 1.2, clicks: 40 },
    { date: '2026-10-02', cpc: null, clicks: 38 },
    { date: '2026-10-03', cpc: 1.4 },
  ],
  currency: 'USD',
  source: 'Zernio · Google Ads, Oct 1 – Oct 3',
})

test('a valid chart spec passes', () => {
  assert.equal(checkChartSpec(valid()), null)
  assert.equal(
    checkChartSpec({ ...valid(), type: 'bar', x: { key: 'date', type: 'category' }, data: [{ date: 'Brand', cpc: 1, clicks: 2 }] }),
    null,
  )
  assert.deepEqual(renderChart(valid()), { content: [{ type: 'text', text: 'Chart shown to the user.' }] })
})

test('a chart that is over a limit is told so at once, and at most 20 problems are listed', () => {
  const s = valid()
  const series = Array.from({ length: 5000 }, (_, i) => ({ key: `k${i}`, label: 'x' }))
  const problems = checkChartSpec({ ...s, series, data: Array.from({ length: 40_000 }, () => ({})) })!
  // Not one line for each series that no row has: the rows are not read.
  assert.equal(problems.split('\n').length, 2)
  const cells = checkChartSpec({ ...s, data: Array.from({ length: 500 }, () => ({ date: '2026-10-01', cpc: true, clicks: true })) })!
  assert.equal(cells.split('\n').length, 21)
  assert.match(cells, /and 980 more$/)
  // A name that every object has is no field of a row.
  assert.match(checkChartSpec({ ...s, series: [{ key: 'constructor', label: 'C' }] })!, /key "constructor" appears in no row/)
})

test('invalid chart specs fail with a readable message', () => {
  const s = valid()
  assert.match(checkChartSpec({ ...s, series: [...s.series, { key: 'ctr', label: 'CTR' }] })!, /key "ctr" appears in no row/)
  assert.match(checkChartSpec({ ...s, x: { key: 'day', type: 'time' } })!, /key "day" appears in no row/)
  assert.match(checkChartSpec({ ...s, data: Array.from({ length: 501 }, (_, i) => ({ date: '2026-10-01', cpc: i })) })!, /^data: .*500/)
  assert.match(checkChartSpec({ ...s, data: [{ date: '2026-10-01', cpc: '1.2', clicks: 3 }] })!, /value of "cpc" must be a number or null/)
  const three = [...s.series, { key: 'ctr', label: 'CTR', format: 'percent' }]
  assert.match(
    checkChartSpec({ ...s, series: three, data: [{ date: '2026-10-01', cpc: 1, clicks: 2, ctr: 3 }] })!,
    /at most 2 distinct formats/,
  )
  assert.match(checkChartSpec({ ...s, data: [{ date: 'yesterday', cpc: 1, clicks: 2 }] })!, /"yesterday" is not an ISO date/)
  assert.match(checkChartSpec({ ...s, title: 'x'.repeat(121) })!, /^title: /)
  assert.match(checkChartSpec({ ...s, series: [] })!, /^series: /)
  assert.match(checkChartSpec({ ...s, data: [] })!, /^data: /)
  const res = renderChart({ ...s, data: [{ date: 'nope', cpc: 1, clicks: 2 }] })
  assert.equal(res.isError, true)
  assert.match(res.content[0]!.text, /fix it and call again/)
})
