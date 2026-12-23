// The Gemini runtime of the install (ZERNIO-4972), from the service's env, when MADISON_PROVIDER=gemini:
// - GEMINI_API_KEY: the key of a paid Gemini API plan. Without it, the key that a person typed in the web app
//   (`api/internal/madison/provider-key/gemini`), held in this process's memory only. The setting wins. The key goes to one place
//   only: the environment of the Gemini CLI (gemini-config.ts geminiEnv). It is never written to a file or a log.
// - GEMINI_MODEL: the model; empty is the CLI's own default (GEMINI_DEFAULT_MODEL). GOOGLE_GEMINI_BASE_URL: a Gemini API endpoint, such as a gateway.
// The CLI is GEMINI_BIN, else `gemini` on PATH (the agent image installs it: infra/docker/gemini-cli.json); its version is
// checked at the start either way. It reaches tools only through the MCP
// proxy, which is the guard of every call: without it, Gemini does not start.

import { join } from 'node:path'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import type { Config } from '../config.ts'
import { type McpProxy, proxyForRuntime } from '../mcp-proxy.ts'
import { MADISON_SERVER } from '../tools.ts'
import { StoredSecret } from '../zernio-key.ts'
import { codexInstructions } from './instructions.ts'
import { GeminiHost } from './gemini.ts'
import { GEMINI_DEFAULT_MODEL } from './gemini-config.ts'

/** A Gemini key as the web app checks it (`KEY_PATTERNS.gemini`): a value of another form is never put in an environment. */
const GEMINI_KEY_FORM = /^[A-Za-z0-9._-]{30,300}$/
/** A server name the CLI's settings take (gemini-config.ts). */
const SERVER_NAME = /^[A-Za-z0-9-]{1,40}$/

/**
 * The Gemini runtime of the install, or null when it does not run on Gemini. `key` asks the web app for a typed key; null
 * when the settings have one, or when no web app is set up to ask. `source` says where the key in use comes from, for
 * `GET /health`: 'settings' (GEMINI_API_KEY), 'app' (typed in the page), or null when there is none. Never the key.
 */
export function geminiFromEnv(
  env: NodeJS.ProcessEnv,
  cfg: Pick<Config, 'dataDir' | 'agentCwd' | 'callbackApps'> & {
    mcp: { servers: Record<string, McpServerConfig> }
    mcpProxy?: McpProxy | null
  },
  log: (msg: string) => void,
  fetchImpl?: typeof fetch,
  /** The model chosen in the web app, read at each start of the CLI; GEMINI_MODEL wins, then the CLI's default. */
  chosenModel: () => string | null = () => null,
): { host: GeminiHost; key: StoredSecret | null; source: () => 'settings' | 'app' | null } | null {
  if ((env.MADISON_PROVIDER ?? '').trim() !== 'gemini') return null
  proxyForRuntime(cfg, 'gemini')
  const fromSettings = env.GEMINI_API_KEY?.trim() || null
  let typed: string | null = null
  // Made below: a key removed in the page ends the CLI, which holds the old one in its memory.
  let host: GeminiHost | null = null
  const target = cfg.callbackApps.madison
  const key =
    fromSettings || !target
      ? null
      : new StoredSecret({
          target,
          use: (k) => {
            typed = k
            if (k === null) host?.forgetKey()
          },
          log,
          fetchImpl,
          route: 'provider-key/gemini',
          field: 'key',
          label: 'gemini key',
          notFoundIsNone: true,
          accept: GEMINI_KEY_FORM,
        })
  // The CLI's settings name the servers a session may get: Madison's own and the configured HTTP ones, since the MCP
  // proxy, the only way the CLI reaches a server, serves no other kind (a stdio server has no tools on Gemini). Read at each start of the CLI: a Zernio key typed in the page adds zernio, and the CLI starts again with it.
  const left = new Set<string>()
  const servers = () => {
    const names = new Set<string>([MADISON_SERVER])
    for (const [name, def] of Object.entries(cfg.mcp.servers)) {
      if (def.type !== 'http') {
        if (!left.has(name)) {
          left.add(name)
          log(`gemini: MCP server ${name.slice(0, 60)} is left out: Gemini reaches only HTTP servers, through the MCP proxy`)
        }
      } else if (SERVER_NAME.test(name)) names.add(name)
      else if (!left.has(name)) {
        left.add(name)
        log(`gemini: MCP server ${name.slice(0, 60)} is left out: its name is not usable with Gemini`)
      }
    }
    return [...names]
  }
  host = new GeminiHost({
    command: env.GEMINI_BIN?.trim() || 'gemini',
    root: join(cfg.dataDir, 'gemini'),
    model: () => env.GEMINI_MODEL?.trim() || chosenModel() || GEMINI_DEFAULT_MODEL,
    servers,
    instructions: () => codexInstructions(cfg.agentCwd),
    apiKey: () => fromSettings ?? typed,
    baseUrl: env.GOOGLE_GEMINI_BASE_URL?.trim() || undefined,
    log,
  })
  return { host, key, source: () => (fromSettings ? 'settings' : typed ? 'app' : null) }
}
