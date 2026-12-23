// The render_chart tool: Madison hands a small chart spec to the chat, which draws it where the
// call sits in the reply. The tool only validates; the spec itself is the chart. Same contract as
// the app's chart-spec.ts, so keep the two in step.

import { z } from 'zod'
import { answer, failure, problemLines, type ToolResult } from './result.ts'

export const CHART_TOOL_NAME = 'render_chart'

const MAX_SERIES = 6
const MAX_ROWS = 500

export const chartShape = {
  type: z.enum(['line', 'area', 'bar']).describe('line/area for trends over time, bar to compare categories'),
  title: z.string().min(1).max(120),
  subtitle: z.string().optional(),
  x: z.object({
    key: z.string().min(1).describe('Row field holding the x value'),
    type: z.enum(['time', 'category']).describe('time: x values are ISO dates'),
    label: z.string().optional(),
  }),
  series: z
    .array(
      z.object({
        key: z.string().min(1).describe('Row field holding this series'),
        label: z.string().min(1),
        format: z.enum(['number', 'currency', 'percent']).optional().describe('percent: 12.5 means 12.5%'),
        axis: z.enum(['left', 'right']).optional().describe('right only for a second unit'),
      }),
    )
    .min(1)
    .max(MAX_SERIES),
  data: z
    .array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])))
    .min(1)
    .max(MAX_ROWS)
    .describe('One object per x value; series values are numbers or null (gap)'),
  stacked: z.boolean().optional().describe('bar/area only'),
  orientation: z.enum(['vertical', 'horizontal']).optional().describe('horizontal bars for rankings'),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, 'ISO 4217 code, e.g. USD')
    .optional(),
  source: z.string().optional().describe('Data source and date range, e.g. "Zernio · Google Ads, Jan 1 – Jan 31"'),
}

export const chartSpec = z.object(chartShape).superRefine((spec, ctx) => {
  // zod runs this also when a list is too long: its own message is enough, and the checks below would read all of it.
  if (spec.series.length > MAX_SERIES || spec.data.length > MAX_ROWS) return
  const fail = (message: string, path: (string | number)[]) => ctx.addIssue({ code: 'custom', message, path })
  const keys = spec.series.map((s) => s.key)
  keys.forEach((key, i) => {
    if (key === spec.x.key) fail(`series key "${key}" is the x key`, ['series', i, 'key'])
    else if (keys.indexOf(key) !== i) fail(`series key "${key}" is used twice`, ['series', i, 'key'])
  })
  const formats = new Set(spec.series.map((s) => s.format ?? 'number'))
  if (formats.size > 2) fail(`at most 2 distinct formats (one per axis), got ${[...formats].join(', ')}`, ['series'])
  if (spec.stacked && spec.type === 'line') fail('stacked applies to bar and area charts only', ['stacked'])

  for (const key of [spec.x.key, ...keys]) {
    if (!spec.data.some((row) => Object.hasOwn(row, key))) fail(`key "${key}" appears in no row`, ['data'])
  }
  const seriesKeys = new Set(keys)
  for (const [i, row] of spec.data.entries()) {
    for (const [key, v] of Object.entries(row)) {
      if (seriesKeys.has(key) && v !== null && typeof v !== 'number') {
        fail(`value of "${key}" must be a number or null, got ${JSON.stringify(v)}`, ['data', i, key])
        return
      }
    }
    const xv = row[spec.x.key]
    if (spec.x.type === 'time' && xv != null && (typeof xv !== 'string' || Number.isNaN(Date.parse(xv)))) {
      fail(`x value ${JSON.stringify(xv)} is not an ISO date`, ['data', i, spec.x.key])
      return
    }
  }
})

/** Null when the spec is valid, otherwise one readable line per problem. */
export function checkChartSpec(input: unknown): string | null {
  const parsed = chartSpec.safeParse(input)
  if (parsed.success) return null
  return problemLines(parsed.error.issues, 'spec')
}

export const CHART_DESCRIPTION = `Show a chart to the user in the chat, at this point in your reply. Use it for a trend over time (line or area) or a comparison across campaigns, accounts or channels (bar; horizontal for rankings). Skip it for one or two numbers (say them) or when exact values matter (use a table).
Pull and aggregate the data first: compute derived metrics yourself (CPC = cost / clicks, CTR as a percent), bucket to day or week to stay under ${MAX_ROWS} rows, and pass at most ${MAX_SERIES} series. Each row is one x value plus a number (or null) per series key. Use axis "right" only for a second unit (e.g. CPC in currency against clicks). Fill source with where the data came from and the date range.`

/** The tool handler: the chat draws the chart from the call's input, so this only validates it. */
export function renderChart(args: unknown): ToolResult {
  const problem = checkChartSpec(args)
  return problem ? failure(`Invalid chart spec, fix it and call again:\n${problem}`) : answer('Chart shown to the user.')
}
