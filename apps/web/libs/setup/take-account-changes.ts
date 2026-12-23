import { getDb } from '@madison/core/db';
import { logger } from '@madison/core/logger';
import { loadZernioKey } from '@madison/core/madison/secrets/zernio-key';
import { refreshAccounts } from '@madison/core/madison/config';
import { zernioKeyChanges } from '@madison/core/zernio-api/client';

import { isSelfHosted } from './self-hosted';

/** How long this process uses the token of a login before it asks for the present one. A token is given out with over a minute to live. */
const LOGIN_AGAIN_MS = 30_000;
/**
 * The last read. A typed key is read again only after a change, which goes through this app (`zernioKeyChanges`): from a key to a
 * login, for example. The token of a Zernio login also changes by itself, here or in the scheduler, so it is read again after `until`.
 */
let lastRead: { changes: number; until: number } | null = null;

async function takeStoredKey(): Promise<void> {
  const changes = zernioKeyChanges();
  if ((lastRead?.changes === changes && Date.now() < lastRead.until) || !isSelfHosted()) return;
  try {
    const { source } = await loadZernioKey(getDb);
    lastRead = { changes, until: source === 'login' || source === 'reconnect' ? Date.now() + LOGIN_AGAIN_MS : Number.POSITIVE_INFINITY };
  } catch {
    // The next request tries again. Not the error: one of the database names the values of its query.
    logger.error('[settings] the stored Zernio key is not read');
  }
}

/**
 * Every request starts with the ad accounts that `madison.yaml` names now, and with the Zernio key that a person typed in
 * the page. A wrong file is logged once, and the accounts stay.
 */
export async function takeAccountChanges(): Promise<void> {
  try {
    refreshAccounts();
  } catch (error) {
    logger.error('[settings] the changed madison.yaml is not used', { error });
  }
  await takeStoredKey();
}
