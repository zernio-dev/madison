import {
  DEFAULT_PROVIDER,
  ENDPOINT_URL_MAX,
  isModelProvider,
  MODEL_ID_PATTERN,
  type ModelProvider,
  type ProviderKeyName,
} from '../providers/providers';
import { deleteSecret, findSecret, putSecret } from '../repositories/secrets.repository';
import { activeWorkspaceId } from '../active-workspace';
import type { MadisonDb } from '../types';
import { seal, sealKeys, SealError, type SealKeys, unseal } from './seal';

/**
 * The model provider of a self-hosted Madison and the keys for it, typed in the page (ZERNIO-4971). Each key is sealed with
 * MADISON_SECRET_KEY in its own row, like the Zernio key (`zernio-key.ts`) and the Anthropic API key (`anthropic-key.ts`). Only the
 * agent service reads a key back, over the callback route (`api/internal/madison/provider-key/[name]`). No page, answer or log
 * holds one: the page gets the last 4 characters at most. A key in the agent's settings (`.env`) wins over a typed one.
 *
 * The choice (provider, model, custom endpoint URL) is one more row of the same table, sealed too: the URL can name a private
 * gateway. One row per install for now (the workspace of madison.yaml); a hosted Madison can make it one per workspace.
 */

type Env = Record<string, string | undefined>;

const KEY_ROWS: Record<ProviderKeyName, string> = {
  openai: 'openai-api-key',
  gemini: 'gemini-api-key',
  endpoint: 'model-endpoint-key',
};
export const MODEL_CHOICE_ROW = 'model-choice';

const rowOf = (name: string) => ({ workspaceId: activeWorkspaceId(), name });
const purposeOf = (name: string) => `${activeWorkspaceId()}/${name}`;

/**
 * A stored key, with no more of it than its last 4 characters. `stored`: typed in the page. `unreadable`: stored, but sealed with
 * another MADISON_SECRET_KEY. `none`: no key is stored. Whether the agent's settings have one that wins is the agent's to say.
 */
export interface ProviderKeyStatus {
  source: 'stored' | 'unreadable' | 'none';
  last4: string | null;
  /** Whether a key can be typed in the page: there is a good MADISON_SECRET_KEY to seal it with. */
  canStore: boolean;
}

/** The provider and model chosen in the page. `model` null: the provider's own default. `endpointUrl`: OpenAI (Codex) only. */
export interface ModelChoice {
  provider: ModelProvider;
  model: string | null;
  endpointUrl: string | null;
}

export const DEFAULT_CHOICE: ModelChoice = { provider: DEFAULT_PROVIDER, model: null, endpointUrl: null };

function keysOf(env: Env): SealKeys | null {
  try {
    return sealKeys(env);
  } catch (error) {
    if (error instanceof SealError) return null;
    throw error;
  }
}

async function readSealed(
  db: () => MadisonDb,
  name: string,
  env: Env,
): Promise<{ source: ProviderKeyStatus['source']; last4: string | null; canStore: boolean; text: string | null }> {
  const keys = keysOf(env);
  const canStore = keys !== null;
  if (!keys) return { source: 'none', last4: null, canStore, text: null };
  const row = await findSecret(db(), rowOf(name));
  if (!row) return { source: 'none', last4: null, canStore, text: null };
  try {
    return { source: 'stored', last4: row.last4 || null, canStore, text: unseal(row.sealed, { keys, purpose: purposeOf(name) }) };
  } catch (error) {
    if (!(error instanceof SealError)) throw error;
    return { source: 'unreadable', last4: row.last4 || null, canStore, text: null };
  }
}

async function writeSealed(db: MadisonDb, name: string, text: string, last4: string, env: Env): Promise<void> {
  const keys = sealKeys(env);
  if (!keys) throw new SealError('MADISON_SECRET_KEY is not set');
  await putSecret(db, { ...rowOf(name), sealed: seal(text, { keys, purpose: purposeOf(name) }), last4 });
}

/**
 * The endpoint key is sealed with the address that it was checked at, and counts only while that address is the chosen one. So a
 * key never goes to another host, whatever the order of the requests that change them, and also when a removal failed.
 */
const endpointKeyOf = (text: string): { url: string; key: string } | null => {
  try {
    const value = JSON.parse(text) as Record<string, unknown> | null;
    return value && typeof value.url === 'string' && typeof value.key === 'string' ? { url: value.url, key: value.key } : null;
  } catch {
    return null;
  }
};

/** The stored key with its source; an endpoint key of another address than the chosen one is none. */
async function readKey(db: () => MadisonDb, name: ProviderKeyName, env: Env) {
  const sealed = await readSealed(db, KEY_ROWS[name], env);
  if (name !== 'endpoint' || sealed.text === null) return sealed;
  const stored = endpointKeyOf(sealed.text);
  const { choice } = await readModelChoice(db, env);
  if (!stored || stored.url !== choice.endpointUrl) return { ...sealed, source: 'none' as const, last4: null, text: null };
  return { ...sealed, text: stored.key };
}

export async function readProviderKeyStatus(
  db: () => MadisonDb,
  name: ProviderKeyName,
  env: Env = process.env,
): Promise<ProviderKeyStatus> {
  const { source, last4, canStore } = await readKey(db, name, env);
  return { source, last4, canStore };
}

/** The stored key, for the agent service, which has no database. Null when there is none, or when it cannot be opened. */
export const readStoredProviderKey = async (db: () => MadisonDb, name: ProviderKeyName, env: Env = process.env): Promise<string | null> =>
  (await readKey(db, name, env)).text;

/**
 * The endpoint key with the address that it was checked at, for the agent service: it sends the key to that address only, so a
 * choice that it held from before (it asks every few minutes) never gets a key of another host. Null when there is none.
 */
export async function readStoredEndpointKey(db: () => MadisonDb, env: Env = process.env): Promise<{ key: string; url: string } | null> {
  const { text } = await readSealed(db, KEY_ROWS.endpoint, env);
  const stored = text === null ? null : endpointKeyOf(text);
  if (!stored) return null;
  const { choice } = await readModelChoice(db, env);
  return stored.url === choice.endpointUrl ? stored : null;
}

/** `endpointUrl`: for the endpoint key, the address that it was checked at (required there). */
export async function storeProviderKey(
  db: MadisonDb,
  name: ProviderKeyName,
  key: string,
  env: Env = process.env,
  endpointUrl: string | null = null,
): Promise<void> {
  if (name === 'endpoint' && !endpointUrl) throw new Error('An endpoint key is stored with its address');
  const text = name === 'endpoint' ? JSON.stringify({ url: endpointUrl, key }) : key;
  await writeSealed(db, KEY_ROWS[name], text, key.slice(-4), env);
}

export async function removeProviderKey(db: MadisonDb, name: ProviderKeyName): Promise<void> {
  await deleteSecret(db, rowOf(KEY_ROWS[name]));
}

/** A stored choice that is not of this form (an older or a changed row) is no choice: Claude, as with none. */
function parseChoice(text: string): ModelChoice | null {
  try {
    const value = JSON.parse(text) as Record<string, unknown> | null;
    if (!value || !isModelProvider(value.provider)) return null;
    const model = typeof value.model === 'string' && MODEL_ID_PATTERN.test(value.model) ? value.model : null;
    const endpointUrl =
      value.provider === 'codex' && typeof value.endpointUrl === 'string' && value.endpointUrl.length <= ENDPOINT_URL_MAX
        ? value.endpointUrl
        : null;
    return { provider: value.provider, model, endpointUrl };
  } catch {
    return null;
  }
}

/**
 * The choice of the page. `stored`: false when none is stored, or when it cannot be opened (sealed with another MADISON_SECRET_KEY):
 * then it is Claude with its default model.
 */
export async function readModelChoice(
  db: () => MadisonDb,
  env: Env = process.env,
): Promise<{ choice: ModelChoice; stored: boolean; canStore: boolean }> {
  const { text, canStore } = await readSealed(db, MODEL_CHOICE_ROW, env);
  const choice = text === null ? null : parseChoice(text);
  return { choice: choice ?? DEFAULT_CHOICE, stored: choice !== null, canStore };
}

export async function storeModelChoice(db: MadisonDb, choice: ModelChoice, env: Env = process.env): Promise<void> {
  await writeSealed(db, MODEL_CHOICE_ROW, JSON.stringify(choice), '', env);
}
