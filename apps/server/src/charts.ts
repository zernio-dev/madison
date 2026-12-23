// The render_chart tool (@madison/chat-tools) for the Claude Agent SDK, and the name of Madison's own MCP server.

import { tool } from '@anthropic-ai/claude-agent-sdk'
import { CHART_DESCRIPTION, CHART_TOOL_NAME, chartShape, renderChart } from '@madison/chat-tools'

export const CHART_SERVER = 'madison'
export const CHART_TOOL = `mcp__${CHART_SERVER}__${CHART_TOOL_NAME}`

export const renderChartTool = () => tool(CHART_TOOL_NAME, CHART_DESCRIPTION, chartShape, async (args) => renderChart(args))
