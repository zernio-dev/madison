// The Anthropic API key that a person typed in the web app of a self-hosted Madison (docs/user/claude-login.md). The web app keeps it
// sealed in its database, which this service cannot reach, and gives it to this service over the callback route (the same way
// as the Zernio key: zernio-key.ts). It stays in this process's memory. It is never written to a file or a log, it is not in
// `process.env`, and it goes to one place only: the environment of the Claude Code process (`childEnv` in guard.ts).
// A Claude login in this service's own settings (`.env`) always wins: then the typed key is not used.

// This file imports nothing that reads guard.ts (guard.ts reads it): the asking for the key is `storedAnthropicKey` in zernio-key.ts.

import { forgetRefusedFeature } from './refused-feature.ts'

let held: string | null = null
/** Claude Code runs as another user with a Claude login of its own (AGENT_USER, docs/user/agent-user.md): it gets no key from here. */
let ownLogin = false

/** The key that the web app has, or null. */
export const useAnthropicKey = (key: string | null): void => {
  // Another key can be of another organization, with other features.
  if (key !== held) forgetRefusedFeature()
  held = key
}

/** Says that Claude Code runs as a user with a login of its own (main.ts): that login is a setting, and wins. */
export const useOwnLogin = (own: boolean): void => {
  ownLogin = own
}

/**
 * Whether this service's settings hold a Claude login: an API key, a token of a subscription, or a cloud provider
 * (.env.claude), or the own login of the agent's user. An empty value is none. Any of them wins over the typed key: Claude Code
 * would use the typed key in place of a token or a cloud login, so it is then not given at all.
 */
export function loginInSettings(env: NodeJS.ProcessEnv): boolean {
  // ANTHROPIC_AUTH_TOKEN: the token of a gateway (with ANTHROPIC_BASE_URL); the typed key must not go there.
  if (ownLogin || env.ANTHROPIC_API_KEY?.trim() || env.CLAUDE_CODE_OAUTH_TOKEN?.trim() || env.ANTHROPIC_AUTH_TOKEN?.trim()) return true
  return ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some((name) => {
    const value = env[name]?.trim()
    return value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false'
  })
}

/** `env` without any of those logins: Claude Code then uses the one of its own `claude auth login`. */
export function withoutLogins(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const rest = { ...env }
  for (const name of [
    'ANTHROPIC_API_KEY',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'ANTHROPIC_AUTH_TOKEN',
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_VERTEX',
    'CLAUDE_CODE_USE_FOUNDRY',
  ])
    delete rest[name]
  return rest
}

/** What Claude Code gets as ANTHROPIC_API_KEY from the web app: the typed key, unless the settings have a login. */
export const anthropicKeyFor = (env: NodeJS.ProcessEnv): string | undefined => (loginInSettings(env) ? undefined : (held ?? undefined))

/** Where the login comes from, for the page: never the value. `settings`: this service's environment. `app`: typed in the web app. */
export function loginSource(env: NodeJS.ProcessEnv = process.env): 'settings' | 'app' | null {
  return loginInSettings(env) ? 'settings' : held ? 'app' : null
}
