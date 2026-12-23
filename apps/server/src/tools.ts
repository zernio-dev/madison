// The in-process 'madison' MCP server: tools that run inside madison-agentd itself.

import { createSdkMcpServer, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk'
import { type AgentActionContext, AGENT_READ_TOOLS, agentActionTools, siteRefusalOf } from './agent-actions.ts'
import { CHART_SERVER, CHART_TOOL, renderChartTool } from './charts.ts'
import { CODEBASE_TOOL_NAME, codebaseTool } from './codebase.ts'
import { RULE_PROPOSAL_TOOL_NAME } from '@madison/chat-tools'
import { proposeRuleTool } from './rule-proposal.ts'
import { publishReportTool, REPORT_TOOL, type ReportContext } from './reports.ts'
import { webFetchTool } from './web-fetch.ts'
import { WEB_FETCH_TOOL } from './web-page.ts'

export const MADISON_SERVER = CHART_SERVER

/**
 * Pre-approved: render_chart and propose_rule only validate (a person saves the rule, in a form), publish_report only records the report in the conversation, the sync only fast-forwards a read-only mirror, list_routines and read_records only read. The
 * routine and alert writes (agent-actions.ts) are not here: staff approve each one on a card (agentWriteHooks in agent.ts).
 */
export const MADISON_TOOLS = [
  CHART_TOOL,
  REPORT_TOOL,
  `mcp__${MADISON_SERVER}__${RULE_PROPOSAL_TOOL_NAME}`,
  `mcp__${MADISON_SERVER}__${CODEBASE_TOOL_NAME}`,
  ...AGENT_READ_TOOLS,
]

/**
 * Not pre-approved: web_fetch, as Claude Code's own WebFetch. A page's text can steer the model, and an address can carry
 * data out in its path or query, so with BYPASS_PERMISSIONS=false each call asks on a card (on every runtime).
 */
export const WEB_FETCH_TOOL_ID = `mcp__${MADISON_SERVER}__${WEB_FETCH_TOOL}`

export type ChatToolContext = ReportContext & {
  /** The chat's app, for the routine and alert tools; see agent-actions.ts. */
  actions?: Pick<AgentActionContext, 'target' | 'fetchImpl' | 'log'>
}

/**
 * Madison's own tools for one process. With a chat session in `ctx` they also include propose_rule, whose card needs a
 * person to read it, publish_report, which writes into that session's event log, web_fetch (any public page: a person
 * watches a chat, and a job fetches no pages; a scheduled run opens only its own sites), and, given `ctx.actions`, the routine and alert tools;
 * jobs and the probe get them without.
 */
export function madisonTools(ctx?: ChatToolContext): SdkMcpToolDefinition<any>[] {
  const actions = ctx?.actions ? agentActionTools({ sessionId: ctx.sessionId, store: ctx.store, ...ctx.actions }) : []
  return [
    renderChartTool(),
    ...(ctx
      ? [
          publishReportTool(ctx),
          proposeRuleTool(),
          webFetchTool(ctx.sessionId, ctx.actions?.log, (host) => siteRefusalOf(ctx.store, ctx.sessionId, host)),
        ]
      : []),
    codebaseTool(),
    ...actions,
  ]
}

/**
 * The in-process server Claude Code gets: `madisonTools(ctx)`. A fresh server per query: an MCP server instance serves
 * one connection at a time. Other agents reach the same tools over HTTP through the MCP proxy (madison-mcp.ts).
 */
export function madisonServer(ctx?: ChatToolContext) {
  return createSdkMcpServer({ name: MADISON_SERVER, alwaysLoad: true, tools: madisonTools(ctx) })
}
