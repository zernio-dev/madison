// The Gemini runtime's config (ZERNIO-4972): the home Madison writes for the Gemini CLI, and the CLI's environment.
// Proved with Gemini CLI 0.74.1 against Madison's real MCP proxy (the spike of ZERNIO-4972; test/gemini-cli.test.ts):
// - The settings are the USER settings in Madison's own GEMINI_CLI_HOME. The CLI skips a system settings file whose
//   folder root does not own, so the system paths point at a file that does not exist. The CLI still reads admin
//   policies in /etc/gemini-cli/policies: only root writes there, and the agent image has none.
// - The CLI loads the first `.gemini/.env` or `.env` it finds from its working folder up to `/`, and it would win over
//   the settings (model, endpoint, telemetry, a key). An empty `<home>/.gemini/.env` is found first: the search ends.
// - `tools.core` is the gate: a built-in tool it does not name (shell, file reads and writes, web search and fetch,
//   subagents, skills) is never registered, so a call to it finds no tool. It names only Madison's MCP servers.
// - `tools.core` also denies every other tool name, and in ACP mode an MCP call is checked by its short name, so no
//   `mcp_<server>_*` rule matches a call. One policy file allows, at the top of the user tier, every tool of an MCP
//   server (`mcpName = "*"`): only MCP tools, only those of Madison's servers are registered, and they run without a CLI
//   prompt. Any other tool stays under the CLI's own deny. The MCP proxy guards what the MCP tools do.
// - Session files are kept: the CLI deletes old ones by default, and a chat resumes from its file.
// - The version is checked: geminiProcess refuses a CLI of another version, whose tools or rules may differ.
// - GEMINI.md is always a context file name. `memoryBoundaryMarkers: []` stops its search at the agent's folder, an
//   empty folder that only Madison writes (so it has no GEMINI.md and no .gemini/settings.json either).
// - Usage statistics, telemetry and update checks are off; the model is fixed (no router model).

import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { GEMINI_BASE_SETTINGS } from './gemini-base.ts'

/** The Gemini CLI version these settings are proved with. */
export const GEMINI_CLI_VERSION = '0.74.1'

/** An MCP server name the CLI's tool names keep apart: `mcp_<server>_<tool>` must split one way only. */
const SERVER_NAME = /^[A-Za-z0-9-]{1,40}$/

export type GeminiHome = {
  /** GEMINI_CLI_HOME and HOME of the CLI: its settings, policy, session files. Only Madison and the CLI write it. */
  root: string
  /** The CLI's working folder: empty. */
  cwd: string
  /** Madison's instructions, the CLI's whole system prompt (GEMINI_SYSTEM_MD). */
  instructionsFile: string
}

/** The model when GEMINI_MODEL is empty: the CLI's own fixed default (not its router, which picks other models). */
export const GEMINI_DEFAULT_MODEL = 'gemini-2.5-pro'

/** The settings Madison writes. `servers`: the MCP servers a session may get, by name. */
export function geminiSettings(opts: { model: string; servers: readonly string[] }): Record<string, unknown> {
  for (const name of opts.servers) if (!SERVER_NAME.test(name)) throw new Error(`MCP server name not usable with Gemini: ${name}`)
  return {
    ...GEMINI_BASE_SETTINGS,
    model: { name: opts.model },
    tools: { core: opts.servers.map((name) => `mcp_${name}_*`) },
    mcp: { allowed: [...opts.servers] },
    skills: { enabled: false },
  }
}

/** The one policy rule (see above): allow the tools of MCP servers. */
export const GEMINI_POLICY = '[[rule]]\nmcpName = "*"\ntoolName = "*"\ndecision = "allow"\npriority = 999\n'

/**
 * Writes the CLI's home under `root`, again on every start: settings, policy, an empty .env, instructions, and an empty
 * working folder.
 * Throws when the working folder holds anything: it would be read as the CLI's workspace.
 */
export function writeGeminiHome(root: string, opts: { model: string; servers: readonly string[]; instructions: string }): GeminiHome {
  const dir = join(root, '.gemini')
  const cwd = join(root, 'work')
  mkdirSync(join(dir, 'policies'), { recursive: true, mode: 0o700 })
  mkdirSync(cwd, { recursive: true, mode: 0o700 })
  const extra = readdirSync(cwd)
  if (extra.length > 0) throw new Error(`the Gemini working folder is not empty: ${extra.slice(0, 5).join(', ')}`)
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(geminiSettings(opts), null, 2), { mode: 0o600 })
  writeFileSync(join(dir, 'policies', 'madison.toml'), GEMINI_POLICY, {
    mode: 0o600,
  })
  writeFileSync(join(dir, '.env'), '', { mode: 0o600 })
  const instructionsFile = join(root, 'instructions.md')
  writeFileSync(instructionsFile, opts.instructions, { mode: 0o600 })
  return { root, cwd, instructionsFile }
}

/**
 * The CLI's whole environment: nothing of the service's own (no tokens, no Google login, no Vertex), only what is
 * named here. `baseUrl` is a custom Gemini API endpoint (tests, a gateway).
 */
export function geminiEnv(home: GeminiHome, opts: { apiKey: string | null; baseUrl?: string; path?: string }): Record<string, string> {
  const missing = join(home.root, 'no-system-settings.json')
  return {
    PATH: opts.path ?? process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: home.root,
    GEMINI_CLI_HOME: home.root,
    GEMINI_CLI_SYSTEM_SETTINGS_PATH: missing,
    GEMINI_CLI_SYSTEM_DEFAULTS_PATH: missing,
    GEMINI_CLI_TRUST_WORKSPACE: 'true',
    GEMINI_CLI_NO_RELAUNCH: '1',
    GEMINI_SYSTEM_MD: home.instructionsFile,
    NO_COLOR: '1',
    // A key the CLI keeps goes to a file in its home, never to the system keychain.
    GEMINI_FORCE_FILE_STORAGE: 'true',
    ...(opts.apiKey ? { GEMINI_API_KEY: opts.apiKey } : {}),
    ...(opts.baseUrl ? { GOOGLE_GEMINI_BASE_URL: opts.baseUrl } : {}),
  }
}
