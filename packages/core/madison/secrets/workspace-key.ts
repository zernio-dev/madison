import { findSecret } from '../repositories/secrets.repository';
import type { MadisonDb } from '../types';
import { SealError, sealKeys, type SealKeys, unseal } from './seal';

/**
 * One workspace's own key, for a reader that names the workspace itself and bundles no company settings: the cloud
 * Worker's outbound hook, which adds the key to each model or Zernio call. The rows are the ones that the settings write
 * (anthropic-key.ts, provider-key.ts, zernio-key.ts): one per workspace and name in `madison_secrets`, sealed with
 * MADISON_SECRET_KEY for the purpose `<workspaceId>/<name>`, so a row copied to another workspace does not open there.
 */

/** The four key rows. Only these: no other row of the table (`model-choice`, `model-endpoint-key`) is read here. */
const WORKSPACE_KEY_NAMES = ['anthropic-api-key', 'openai-api-key', 'gemini-api-key', 'zernio-api-key'] as const;
export type WorkspaceKeyName = (typeof WORKSPACE_KEY_NAMES)[number];

type Settings = Record<string, string | undefined>;

/** Why a stored key gave null though the read worked: for the caller's log, so a lost secret is not taken for no key. */
export type UnreadableKey = 'no MADISON_SECRET_KEY' | 'MADISON_SECRET_KEY is not valid' | 'the row does not open';

/**
 * The key `name` of the workspace `workspaceId`. `db` is that workspace's database (`withWorkspace(workspaceId, ...)`, the
 * app's login), so row-level security holds the read to it. `settings` holds MADISON_SECRET_KEY (and the older keys of a
 * rotation). Null when there is none, and when it does not open (another MADISON_SECRET_KEY, another workspace's row, a
 * changed text): never an error that could carry the key. `unreadable` hears why a key that should open gave null.
 */
export async function readWorkspaceKey(
  db: MadisonDb,
  workspaceId: string,
  name: WorkspaceKeyName,
  settings: Settings,
  unreadable: (why: UnreadableKey) => void = () => {},
): Promise<string | null> {
  if (!(WORKSPACE_KEY_NAMES as readonly string[]).includes(name)) throw new Error('not a workspace key name');
  let keys: SealKeys | null;
  try {
    keys = sealKeys(settings);
  } catch (error) {
    if (!(error instanceof SealError)) throw error;
    unreadable('MADISON_SECRET_KEY is not valid');
    return null;
  }
  if (!keys) {
    unreadable('no MADISON_SECRET_KEY');
    return null;
  }
  const row = await findSecret(db, { workspaceId, name });
  if (!row) return null;
  try {
    return unseal(row.sealed, { keys, purpose: `${workspaceId}/${name}` });
  } catch (error) {
    if (!(error instanceof SealError)) throw error;
    unreadable('the row does not open');
    return null;
  }
}
