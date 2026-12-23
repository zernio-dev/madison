// Connects to every MCP server of the installation (src/mcp.ts) the way the service does and prints whether
// each one really works. Run on the computer that runs madison-agentd: pnpm mcp-status (no model call, no tokens spent).

import { query } from '@anthropic-ai/claude-agent-sdk'
import type { McpServerStatus, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { baseOptions } from '../src/agent.ts'
import { loadEnvFile, readConfig } from '../src/config.ts'
import { InputQueue } from '../src/input-queue.ts'

const SETTLE_MS = 30_000

loadEnvFile()
const cfg = readConfig()
for (const [name, missing] of Object.entries(cfg.mcp.skipped)) console.log(`${name.padEnd(12)} off       ${missing.join(', ')} not set`)

const input = new InputQueue<SDKUserMessage>()
const q = query({ prompt: input, options: { ...baseOptions(cfg, () => {}), permissionMode: 'default', persistSession: false } })
let servers: McpServerStatus[] = []
try {
  const deadline = Date.now() + SETTLE_MS
  do {
    servers = await q.mcpServerStatus()
    if (!servers.some((s) => s.status === 'pending')) break
    await new Promise((r) => setTimeout(r, 1000))
  } while (Date.now() < deadline)
} finally {
  input.end()
  q.close()
}
for (const s of servers) {
  // An address can hold a token: keep it out of the error text.
  const detail =
    s.status === 'connected'
      ? `${s.tools?.length ?? 0} tools`
      : String(s.error ?? '')
          .replace(/token=[^&\s"]+/g, 'token=***')
          .slice(0, 300)
  console.log(`${s.name.padEnd(12)} ${s.status.padEnd(9)} ${detail}`)
}
process.exit(servers.every((s) => s.status === 'connected') ? 0 : 1)
