// MCP servers the agent gets. Definitions live in apps/server/mcp-servers.json (committed, no secrets);
// the static tokens they reference come from the service env file as MCP_* variables.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'

export const MCP_SERVERS_FILE = join(import.meta.dirname, '..', 'mcp-servers.json')

/** Prefix of the env vars holding MCP credentials; childEnv() keeps them away from the agent. */
export const MCP_ENV_PREFIX = 'MCP_'

export type LoadedMcpServers = {
  servers: Record<string, McpServerConfig>
  /** Servers left out because a required variable is unset: name -> missing variables. */
  skipped: Record<string, string[]>
}

const PLACEHOLDER = /\$\{([A-Z0-9_]+)(:-([^}]*))?\}/g

/**
 * Expands `${NAME}` (required) and `${NAME:-default}` (optional) in every string of a server
 * definition. A header or env entry that expands to an empty string is dropped.
 */
function expand(value: unknown, env: NodeJS.ProcessEnv, missing: Set<string>): unknown {
  if (typeof value === 'string') {
    return value.replace(PLACEHOLDER, (_, name: string, optional?: string, fallback = '') => {
      const v = env[name]
      if (v) return v
      if (optional === undefined) missing.add(name)
      return fallback
    })
  }
  if (Array.isArray(value)) return value.map((v) => expand(v, env, missing))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      const expanded = expand(v, env, missing)
      if (expanded !== '') out[k] = expanded
    }
    return out
  }
  return value
}

export function loadMcpServers(path = MCP_SERVERS_FILE, env: NodeJS.ProcessEnv = process.env): LoadedMcpServers {
  const defs = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  const result: LoadedMcpServers = { servers: {}, skipped: {} }
  for (const [name, def] of Object.entries(defs)) {
    const missing = new Set<string>()
    const server = expand(def, env, missing) as McpServerConfig
    if (missing.size > 0) result.skipped[name] = [...missing]
    else result.servers[name] = server
  }
  return result
}
