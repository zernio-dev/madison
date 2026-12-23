// The workspace's own keys for the outbound hook: its model keys, and its Zernio login or key, as its owner set them in Settings
// (rows in `madison_secrets`). index.ts reads each one per request from Postgres, as the workspace's own
// login (core secrets/workspace-key.ts); nothing here keeps a key.

import type { Provider, Secrets } from './ports.ts';

/** The rows of the models' keys: the names of core secrets/workspace-key.ts (index.ts passes them to it, typed). */
type KeyRow = 'anthropic-api-key' | 'openai-api-key' | 'gemini-api-key';

/** The row of each CLI's model key: Claude Code calls Anthropic, Codex OpenAI, Gemini CLI Gemini. */
const MODEL_KEY_ROW: Record<Provider, KeyRow> = {
  claude: 'anthropic-api-key',
  codex: 'openai-api-key',
  gemini: 'gemini-api-key',
};

/**
 * `read`: one model key of one workspace, or null when it has none (or it does not open). `zernioToken`: what the workspace calls
 * Zernio with (core zernio-login/workspace-credential.ts).
 */
export function workspaceSecrets(
  read: (workspaceId: string, name: KeyRow) => Promise<string | null>,
  zernioToken: Secrets['zernioToken'],
): Secrets {
  return { modelKey: (workspaceId, provider) => read(workspaceId, MODEL_KEY_ROW[provider]), zernioToken };
}
