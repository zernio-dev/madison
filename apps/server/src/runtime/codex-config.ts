// What Madison gives Codex (ZERNIO-4956): the whole config.toml of a CODEX_HOME that Madison owns (the base instructions of
// a thread are in instructions.ts). Nothing of the machine's own Codex config is read. Each setting below was checked against a
// real `codex app-server` (Codex 0.179.0).

import { CLIENT_TOOL_TIMEOUT_SEC } from '../mcp-proxy.ts'

/** The env var that carries the proxy key to Codex; Codex sends it as the bearer token of every MCP server. */
export const PROXY_KEY_ENV = 'MADISON_PROXY_KEY'
/** The env var that carries an OpenAI API key to Codex, through Madison's own provider entry. */
export const OPENAI_KEY_ENV = 'MADISON_OPENAI_API_KEY'
const OPENAI_BASE_URL = 'https://api.openai.com/v1'
/** Codex's own bundled skills: Madison's skills are the only ones. */
const BUNDLED_SKILLS = ['imagegen', 'openai-docs', 'skill-creator', 'skill-installer']

/**
 * How Codex signs in. `chatgpt`: the login Codex keeps in its CODEX_HOME (`codex login`, one person). `apiKey`: a key in
 * OPENAI_KEY_ENV, to `baseUrl` (OpenAI's API, or an OpenAI-compatible endpoint the user gave).
 */
export type CodexLogin = { kind: 'chatgpt' } | { kind: 'apiKey'; baseUrl?: string | null }

/** A TOML basic string: JSON's string escapes are all valid TOML. */
const str = (s: string): string => JSON.stringify(s)
const NAME = /^[A-Za-z0-9_-]+$/

export function codexConfigToml(opts: {
  model: string | null
  login: CodexLogin
  /** MCP server name -> its URL on the proxy. */
  mcpServers: Record<string, string>
}): string {
  const lines: string[] = []
  if (opts.model) lines.push(`model = ${str(opts.model)}`)
  if (opts.login.kind === 'apiKey') lines.push('model_provider = "madison"')
  lines.push(
    // Codex asks no one: the proxy is the guard of every tool call, and the person answers only Madison's cards.
    'approval_policy = "never"',
    'sandbox_mode = "read-only"',
    'web_search = "disabled"',
    // AGENTS.md files of the folders up to the git root: Madison's instructions come in baseInstructions only.
    'project_doc_max_bytes = 0',
    '',
    '[history]',
    'persistence = "none"',
    '',
  )
  if (opts.login.kind === 'apiKey') {
    lines.push(
      '[model_providers.madison]',
      'name = "Madison"',
      `base_url = ${str(opts.login.baseUrl || OPENAI_BASE_URL)}`,
      `env_key = ${str(OPENAI_KEY_ENV)}`,
      'wire_api = "responses"',
      '',
    )
  }
  lines.push(
    '[features]',
    'shell_tool = false',
    // Its view_image tool reads any local image the process can read; a chat's images come as input instead.
    'view_image = false',
    'multi_agent = false',
    'goals = false',
    'image_generation = false',
    'apps = false',
    'plugins = false',
    'browser_use = false',
    'computer_use = false',
    'memories = false',
    // Codex's request_user_input tool comes to Madison as a question card.
    'default_mode_request_user_input = true',
    '',
    '[agents]',
    'enabled = false',
    '',
  )
  for (const name of BUNDLED_SKILLS) lines.push('[[skills.config]]', `name = ${str(name)}`, 'enabled = false', '')
  for (const [name, url] of Object.entries(opts.mcpServers)) {
    if (!NAME.test(name)) throw new Error(`MCP server name not allowed in the Codex config: ${name}`)
    lines.push(
      `[mcp_servers.${name}]`,
      `url = ${str(url)}`,
      `bearer_token_env_var = ${str(PROXY_KEY_ENV)}`,
      // A call can wait for its Allow card in the proxy, then run.
      `tool_timeout_sec = ${CLIENT_TOOL_TIMEOUT_SEC}`,
      // Codex's own MCP approval would refuse every call under approval_policy "never"; the proxy decides instead.
      'default_tools_approval_mode = "approve"',
      '',
    )
  }
  return lines.join('\n')
}
