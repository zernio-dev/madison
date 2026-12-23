// Which runtime the install's new chats use (ZERNIO-4956), from the service's env:
// - MADISON_PROVIDER: `claude` (the default) or `codex`.
// - CODEX_BIN: the codex executable (default `codex` on PATH). CODEX_MODEL: the model; empty keeps Codex's default.
// - OPENAI_API_KEY: with it, Codex uses this key (a team's choice); without it, a key typed in the web app
//   (runtime/codex-keys.ts), else the ChatGPT login of `codex login` in Madison's CODEX_HOME (one person).
//   OPENAI_BASE_URL: an OpenAI-compatible endpoint for the key.

import { join } from 'node:path'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { type McpProxy, proxyForRuntime } from '../mcp-proxy.ts'
import { CodexServer } from './codex.ts'
import { type CodexAccess, codexAccess, type StoredCodexKeys } from './codex-keys.ts'

type Provider = 'claude' | 'codex' | 'gemini'

const NO_KEYS: StoredCodexKeys = { openai: null, endpoint: null }

/** The codex program: CODEX_BIN, else `codex` on PATH. One reading for the runtime, the sign-in check and the log. */
export const codexBinOf = (env: NodeJS.ProcessEnv): string => env.CODEX_BIN?.trim() || 'codex'

/** MADISON_PROVIDER, checked: another value than claude, codex or gemini is an error (main.ts stops on it). */
export function providerOf(env: NodeJS.ProcessEnv): Provider {
  // Exact names, as the schema's check takes them (packages/config/.env.schema). gemini is runtime/gemini-env.ts's.
  const v = (env.MADISON_PROVIDER ?? '').trim()
  if (v === '' || v === 'claude') return 'claude'
  if (v === 'codex' || v === 'gemini') return v
  throw new Error(`MADISON_PROVIDER must be claude, codex or gemini, not ${v}`)
}

/**
 * The Codex runtime of the install, or null when it runs on Claude. Codex reaches tools only through the MCP proxy, which
 * is the guard of every call: without it, Codex does not start.
 */
export function codexFromEnv(
  env: NodeJS.ProcessEnv,
  cfg: { dataDir: string; mcp: { servers: Record<string, McpServerConfig> }; mcpProxy?: McpProxy | null },
  log: (msg: string) => void,
  version: string,
  typed: { keys: () => StoredCodexKeys; endpoint: () => string | null } = { keys: () => NO_KEYS, endpoint: () => null },
): { server: CodexServer; imageDir: string; access: () => CodexAccess } | null {
  if (providerOf(env) !== 'codex') return null
  const proxy = proxyForRuntime(cfg, 'codex')
  // Read at each start: a key typed in the web app can come, change or go (runtime/codex-keys.ts).
  const access = () => codexAccess(env, typed.keys(), typed.endpoint())
  const server = new CodexServer({
    bin: codexBinOf(env),
    home: join(cfg.dataDir, 'codex'),
    model: env.CODEX_MODEL?.trim() || null,
    login: () => access().login,
    apiKey: () => access().apiKey,
    proxy,
    // Read at each start: a Zernio key typed in the web app puts a new list there (zernio-key.ts).
    servers: () => cfg.mcp.servers,
    log,
    version,
  })
  return { server, imageDir: join(cfg.dataDir, 'codex-images'), access }
}
