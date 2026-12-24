// The publish_report tool: Madison hands a finished report (title, summary, ordered markdown and chart blocks) to the chat, which
// keeps it as an artifact people can open, link to, copy and print. Like render_chart, the input is the content. Who keeps the report
// (the agent service, or the cloud's Worker) gives its id and revision. Same contract as the app's reportSchema in chart-spec.ts, so
// keep the two in step.

import { z } from 'zod'
import { chartShape, chartSpec } from './chart.ts'
import { answer, failure, problemLines, type ToolResult } from './result.ts'

export const REPORT_TOOL_NAME = 'publish_report'
/** The chat event of a published report: its id, its revision and its content. */
export const REPORT_EVENT = 'session.report'

const REPORT_ID = /^[0-9a-f]{24}$/
const MAX_BLOCKS = 60
const MAX_TEXT = 50_000
/** The expression of the app (chart-spec.ts): a report that the app would drop is refused here. */
const APP_IMAGE = /!\[[^\]]*\]\([^)]*\)/
/** `![x](…)` and `![x][name]`, with brackets in x too. */
const PICTURE_MARK = /!\[(?:\\.|[^[\]\\]|\[(?:\\.|[^[\]\\]){0,200}\]){0,1000}\][([]/
/** `![name]` alone is a picture when a line, also in a list or a quote, gives the address of a name. */
const ADDRESS_LINE = /^[ \t>*+\-\d.]{0,20}\[(?!\^)[^\]\n]+\]:/m
/** A tag that loads something. A tag that a text only names has no address. */
const PICTURE_TAG = /<(?:img|image|picture|source|video)\b(?:[^>"']|"[^"]{0,2000}"|'[^']{0,2000}'){0,500}?\b(?:src|srcset|href|poster)\s*=/i

/** The same tag with a quote that nothing closes, as in `alt=it's`, or with a very long value. */
const LOOSE_PICTURE_TAG = /<(?:img|image|picture|source|video)\b[^<>]{0,5000}?\b(?:src|srcset|href|poster)\s*=/i

/** Whether a markdown text loads a picture, in any form. In code marks it counts too: a copy of the text can lose them. */
const hasPicture = (text: string): boolean =>
  APP_IMAGE.test(text) ||
  PICTURE_MARK.test(text) ||
  PICTURE_TAG.test(text) ||
  LOOSE_PICTURE_TAG.test(text) ||
  (text.includes('![') && ADDRESS_LINE.test(text))

const markdownBlock = z.object({
  type: z.literal('markdown'),
  text: z
    .string()
    .min(1)
    .max(MAX_TEXT)
    .refine((t) => !hasPicture(t), 'markdown images are not allowed, also not in code marks; put numbers in a chart block or a table'),
})

/** The tool's input schema, as the model sees it: charts use the plain chart shape. */
export const reportShape = {
  reportId: z
    .string()
    .regex(REPORT_ID, '24 lowercase hex characters')
    .optional()
    .describe('Omit to create a report; pass the reportId a previous publish_report returned to revise that report'),
  title: z.string().min(1).max(120),
  summary: z
    .string()
    .max(200)
    .regex(/^[^\r\n]*$/, 'one line')
    .optional()
    .describe('One line shown on the report card'),
  blocks: z
    .array(z.discriminatedUnion('type', [markdownBlock, z.object({ type: z.literal('chart'), chart: z.object(chartShape) })]))
    .min(1)
    .max(MAX_BLOCKS)
    .describe('The report body in order: markdown text and charts where they belong'),
}

/** The full check: the same shape with every chart run through the chart spec's own rules. */
const reportSpec = z.object({
  ...reportShape,
  blocks: z
    .array(z.discriminatedUnion('type', [markdownBlock, z.object({ type: z.literal('chart'), chart: chartSpec })]))
    .min(1)
    .max(MAX_BLOCKS),
})

export type Report = z.infer<typeof reportSpec>

/** The report of a call, or the answer that tells the model what to fix. */
export function readReport(input: unknown): { ok: true; report: Report } | { ok: false; answer: ToolResult } {
  const parsed = reportSpec.safeParse(input)
  if (parsed.success) return { ok: true, report: parsed.data }
  return { ok: false, answer: failure(`Invalid report, fix it and call again:\n${problemLines(parsed.error.issues, 'report')}`) }
}

/** The answer of a published report. The chat reads its first line. */
export function publishedAnswer({ reportId, revision }: { reportId: string; revision: number }): ToolResult {
  const verb = revision === 1 ? 'Report published' : `Report revised (revision ${revision})`
  return answer(`${JSON.stringify({ reportId, revision })}\n${verb}. Pass this reportId to revise it.`)
}

/** The answer to a reportId that this chat never published. */
export const unknownReport = (reportId: string): ToolResult =>
  failure(`No report ${reportId} was published in this conversation. Leave reportId out to publish a new report.`)

export const REPORT_DESCRIPTION = `Publish a report to the chat as an artifact staff can open, link to, copy (rich text or markdown) and save as PDF. Use it for a deliverable someone will share or copy: a performance report, an audit, a summary for someone else. Do not use it for an ordinary answer.
The report is an ordered list of blocks: markdown text (headings, lists, tables; no images) and charts (the same spec as render_chart) where they belong in the text. To change a report you already published in this conversation, pass its reportId: that publishes a new revision of the same report instead of a second one. The result gives the reportId and revision.`
