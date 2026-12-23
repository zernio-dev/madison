// Madison's own tools as an HTTP MCP server (ZERNIO-4970), for agent programs other than Claude Code. Claude Code gets
// them in-process (tools.ts, madisonServer); another agent reaches them at `/mcp-proxy/madison` with its process key,
// and the MCP proxy (mcp-proxy.ts) checks every message first, as it does for the other servers. The server is stateless:
// each request gets a new server with the tools of the call's scope (one chat's tools, or a job's), so one connection
// can serve many chats.

import type { SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { Store } from './store.ts'
import { type ChatToolContext, MADISON_SERVER, madisonTools } from './tools.ts'

// oxlint-disable-next-line typescript/no-explicit-any -- the tools have different input shapes
export type ToolDefinition = SdkMcpToolDefinition<any>

/** Never read: the tools of a list are made, not run. */
const NO_STORE = new Proxy({} as Store, {
  get() {
    throw new Error('a tool list runs no tool')
  },
})

/**
 * The tools a `tools/list` shows, before any call names its chat: a chat's tools. They are the same for every chat; a
 * job's call of one that is chat only is refused by the proxy.
 */
export const listedTools = (extra: readonly ToolDefinition[] = []): ToolDefinition[] => [
  ...madisonTools({ sessionId: '', store: NO_STORE, actions: { target: null } } satisfies ChatToolContext),
  ...extra,
]

/**
 * Answers one JSON-RPC message (already checked and rebuilt by the proxy) with `tools`. The answer is plain JSON; a
 * notification gets 202.
 */
export async function serveTools(tools: readonly ToolDefinition[], message: Record<string, unknown>): Promise<Response> {
  const server = new McpServer({ name: MADISON_SERVER, version: '1.0.0' })
  for (const t of tools) {
    server.registerTool(
      t.name,
      { description: t.description, inputSchema: t.inputSchema, ...(t.annotations ? { annotations: t.annotations } : {}) },
      t.handler as Parameters<McpServer['registerTool']>[2],
    )
  }
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  await server.connect(transport)
  try {
    const req = new Request('http://127.0.0.1/mcp-proxy/madison', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(message),
    })
    const res = await transport.handleRequest(req, { parsedBody: message })
    // The whole answer before the server closes.
    const body = res.status === 202 ? null : await res.text()
    return new Response(body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' } })
  } finally {
    await server.close().catch(() => {})
  }
}
