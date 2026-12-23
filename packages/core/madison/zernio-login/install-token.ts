import type { MadisonDb } from '../types';
import type { ZernioOAuthClient } from './client';
import { type FreshToken, freshZernioToken } from './fresh-token';
import type { Settings } from './install-rows';
import type { LockingDb, LoginTransaction } from './lock';

const ZERNIO_SITE = 'https://zernio.com';

/** Where Zernio is, with no slash at the end: `ZERNIO_URL`, else its own site. */
export const zernioSite = (settings: Settings): string => settings.ZERNIO_URL?.trim().replace(/\/+$/, '') || ZERNIO_SITE;

/** The client that a login of this install belongs to: the install registered it, and it has no secret. */
export const installClientOf =
  (settings: Settings) =>
  (clientId: string): ZernioOAuthClient => ({ zernioUrl: zernioSite(settings), clientId, clientSecret: null });

/** `db` is the pool, not a transaction: what `run` writes is committed in a transaction of its own. */
export const loginTransaction =
  (db: MadisonDb): LoginTransaction =>
  (run) =>
    db.transaction((tx) => run(tx as unknown as LockingDb));

/**
 * The token of the owner's Zernio login on a self-hosted install, renewed when it is about to end (`freshZernioToken`). An
 * answer `client` reads `reconnect` here: Zernio does not know the client of this install any more, and only a new login of the owner
 * mends that.
 */
export async function freshInstallToken(db: MadisonDb, workspaceId: string, settings: Settings): Promise<FreshToken> {
  const answer = await freshZernioToken({
    workspaceId,
    settings,
    transaction: loginTransaction(db),
    clientOf: installClientOf(settings),
  });
  return answer.kind === 'client' ? { kind: 'reconnect' } : answer;
}
