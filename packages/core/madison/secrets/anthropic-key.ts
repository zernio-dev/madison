import { deleteSecret, findSecret, putSecret } from '../repositories/secrets.repository';
import { activeWorkspaceId } from '../active-workspace';
import type { MadisonDb } from '../types';
import { seal, sealKeys, SealError, type SealKeys, unseal } from './seal';

/**
 * The Anthropic API key of a self-hosted Madison, typed in the page. It is sealed with MADISON_SECRET_KEY like the stored Zernio
 * key (`zernio-key.ts`), in its own row. Only the agent service reads it back, over the callback route
 * (`api/internal/madison/anthropic-key`). No page, answer or log holds it: the page gets its last 4 characters at most.
 * A Claude login in the agent's settings (`.env`) always wins over it. The token of a subscription is never stored here.
 */

type Env = Record<string, string | undefined>;

const NAME = 'anthropic-api-key';
/** The key's row and its seal's purpose: the workspace's own. */
const rowOf = () => ({ workspaceId: activeWorkspaceId(), name: NAME });
const purposeOf = (row: { workspaceId: string }) => `${row.workspaceId}/${NAME}`;

/**
 * The stored key, with no more of it than its last 4 characters. `stored`: typed in the page. `unreadable`: stored, but sealed
 * with another MADISON_SECRET_KEY. `none`: no key is stored.
 */
export interface AnthropicKeyStatus {
  source: 'stored' | 'unreadable' | 'none';
  last4: string | null;
  /** Whether a key can be typed in the page: there is a good MADISON_SECRET_KEY to seal it with. */
  canStore: boolean;
}

function keysOf(env: Env): SealKeys | null {
  try {
    return sealKeys(env);
  } catch (error) {
    if (error instanceof SealError) return null;
    throw error;
  }
}

async function read(db: () => MadisonDb, env: Env): Promise<{ status: AnthropicKeyStatus; key: string | null }> {
  const keys = keysOf(env);
  const canStore = keys !== null;
  if (!keys) return { status: { source: 'none', last4: null, canStore }, key: null };
  const at = rowOf();
  const row = await findSecret(db(), at);
  if (!row) return { status: { source: 'none', last4: null, canStore }, key: null };
  try {
    return { status: { source: 'stored', last4: row.last4, canStore }, key: unseal(row.sealed, { keys, purpose: purposeOf(at) }) };
  } catch (error) {
    if (!(error instanceof SealError)) throw error;
    return { status: { source: 'unreadable', last4: row.last4, canStore }, key: null };
  }
}

export async function readAnthropicKeyStatus(db: () => MadisonDb, env: Env = process.env): Promise<AnthropicKeyStatus> {
  return (await read(db, env)).status;
}

/** The stored key, for the agent service, which has no database. Null when there is none, or when it cannot be opened. */
export const readStoredAnthropicKey = async (db: () => MadisonDb, env: Env = process.env): Promise<string | null> =>
  (await read(db, env)).key;

export async function storeAnthropicKey(db: MadisonDb, key: string, env: Env = process.env): Promise<void> {
  const keys = sealKeys(env);
  if (!keys) throw new SealError('MADISON_SECRET_KEY is not set');
  const at = rowOf();
  await putSecret(db, { ...at, sealed: seal(key, { keys, purpose: purposeOf(at) }), last4: key.slice(-4) });
}

export async function removeAnthropicKey(db: MadisonDb): Promise<void> {
  await deleteSecret(db, rowOf());
}
