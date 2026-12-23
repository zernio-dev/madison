// The publish_report tool of the agent service. The service checks the report (@madison/chat-tools, which the cloud shares), gives it
// its id and revision, and records it as a persisted `session.report` event, which reaches the app through the callback. Chat only:
// the tool exists only on a server built with a session.

import { randomBytes } from 'node:crypto'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import {
  publishedAnswer,
  readReport,
  REPORT_DESCRIPTION,
  REPORT_EVENT,
  REPORT_TOOL_NAME,
  reportShape,
  type ToolResult,
  unknownReport,
} from '@madison/chat-tools'
import { CHART_SERVER } from './charts.ts'
import type { Store } from './store.ts'

export const REPORT_TOOL = `mcp__${CHART_SERVER}__${REPORT_TOOL_NAME}`

export type ReportContext = { sessionId: string; store: Store }

/** The tool handler: validates, mints or checks the id, and records the report as a session event. */
export function publishReport(ctx: ReportContext, args: unknown): ToolResult {
  const read = readReport(args)
  if (!read.ok) return read.answer
  const { title, summary, blocks } = read.report
  let reportId = read.report.reportId
  let revision = 1
  if (reportId) {
    const previous = ctx.store.latestRevision(ctx.sessionId, REPORT_EVENT, reportId)
    if (previous === 0) return unknownReport(reportId)
    revision = previous + 1
  } else {
    reportId = randomBytes(12).toString('hex')
  }
  ctx.store.append(ctx.sessionId, REPORT_EVENT, { reportId, revision, title, ...(summary === undefined ? {} : { summary }), blocks })
  return publishedAnswer({ reportId, revision })
}

export const publishReportTool = (ctx: ReportContext) =>
  tool(REPORT_TOOL_NAME, REPORT_DESCRIPTION, reportShape, async (args) => publishReport(ctx, args))
