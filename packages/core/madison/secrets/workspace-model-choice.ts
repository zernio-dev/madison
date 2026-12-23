import { findSecret } from '../repositories/secrets.repository';
import { CLOUD_PROVIDERS, type CloudModel, isCloudModelId } from '../setup/cloud-keys-contract';
import type { MadisonDb } from '../types';
import { SealError, sealKeys, unseal } from './seal';

/**
 * The model of one hosted workspace, as its owner chose it in Settings, for a reader that names the workspace itself:
 * the workspace's Durable Object, before each chat turn and job. The row is the one that the page writes
 * (provider-key.ts `storeModelChoice`, row `model-choice`), sealed with MADISON_SECRET_KEY for the purpose `<workspaceId>/model-choice`.
 *
 * A hosted workspace runs only on a provider's API key: the allow list below. No custom endpoint is read, whatever the row says,
 * so a workspace cannot send the cloud's model calls to another host. Null when there is no choice, or it does not open or parse:
 * then the default (Claude, its default model).
 */

const NAME = 'model-choice';

/** A stored choice as the cloud may use it, or null. */
function cloudChoiceOf(text: string): CloudModel | null {
  try {
    const value = JSON.parse(text) as Record<string, unknown> | null;
    if (!value || !(CLOUD_PROVIDERS as readonly unknown[]).includes(value.provider)) return null;
    const model = typeof value.model === 'string' && isCloudModelId(value.model) ? value.model : null;
    return { provider: value.provider as CloudModel['provider'], model };
  } catch {
    return null;
  }
}

/**
 * `db` is that workspace's database (`withWorkspace(workspaceId, ...)`), so row-level security holds the read to it. `settings` holds
 * MADISON_SECRET_KEY (and the older keys of a rotation). Never an error that could carry the row.
 */
export async function readWorkspaceModelChoice(
  db: MadisonDb,
  workspaceId: string,
  settings: Record<string, string | undefined>,
): Promise<CloudModel | null> {
  let keys;
  try {
    keys = sealKeys(settings);
  } catch (error) {
    if (error instanceof SealError) return null;
    throw error;
  }
  if (!keys) return null;
  const row = await findSecret(db, { workspaceId, name: NAME });
  if (!row) return null;
  try {
    return cloudChoiceOf(unseal(row.sealed, { keys, purpose: `${workspaceId}/${NAME}` }));
  } catch (error) {
    if (error instanceof SealError) return null;
    throw error;
  }
}
