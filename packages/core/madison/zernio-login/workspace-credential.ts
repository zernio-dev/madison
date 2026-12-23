import { inWorkspaceTransaction, withWorkspace } from '../../db/client';
import { readWorkspaceKey, type UnreadableKey } from '../secrets/workspace-key';
import type { MadisonDb } from '../types';
import type { OAuthDeps } from './client';
import { freshZernioToken, needsRenewal } from './fresh-token';
import { hostedClientOf } from './hosted-client';
import { readZernioSource, sourceOfLogin } from './known-workspace';
import type { LoginTransaction } from './lock';
import { readZernioLogin } from './login';
import type { ZernioSource } from '../workspace-chat-rpc';

/**
 * What a hosted workspace calls Zernio with: the token of its Zernio login, or its stored API key while it has no login. Both go
 * in the same `Authorization: Bearer` header. A login that ended does not fall back to the key: the key may be of another Zernio
 * workspace, and an automation must not move there without a word.
 */
export interface ZernioCredential {
  secret: string | null;
  /** The login's state; null for a workspace without one, whose secret is its key. */
  login: 'connected' | 'reconnect' | 'unavailable' | null;
  /** What the secret came from (keep-workspace.ts). Missing without a secret, or when the login changed while its token was renewed. */
  source?: ZernioSource | null;
}

type Settings = Record<string, string | undefined>;

/**
 * The credential as it is stored, in the caller's read of the workspace. `renew`: the login's token is old, and the renewal needs
 * transactions of its own (`renewZernioCredential`), after the caller's has ended.
 */
export async function readZernioCredential(
  db: MadisonDb,
  workspaceId: string,
  settings: Settings,
  unreadable?: (why: UnreadableKey) => void,
): Promise<ZernioCredential | 'renew'> {
  const stored = await readZernioLogin(db, workspaceId, settings);
  if (stored.state === 'none') return keyCredential(db, workspaceId, settings, unreadable);
  if (stored.state === 'unreadable') {
    unreadable?.('the row does not open');
    return { secret: null, login: 'unavailable' };
  }
  if (!('login' in stored) || stored.state === 'reconnect') return { secret: null, login: 'reconnect' };
  return needsRenewal(stored.login)
    ? 'renew'
    : { secret: stored.login.accessToken, login: 'connected', source: sourceOfLogin(stored.login) };
}

async function keyCredential(
  db: MadisonDb,
  workspaceId: string,
  settings: Settings,
  unreadable?: (why: UnreadableKey) => void,
): Promise<ZernioCredential> {
  const secret = await readWorkspaceKey(db, workspaceId, 'zernio-api-key', settings, unreadable);
  return { secret, login: null, source: secret === null ? null : await readZernioSource(db, workspaceId, settings) };
}

/**
 * A transaction of its own on the rows of one hosted workspace. It throws inside an open one: it would join that, and the new tokens
 * would be stored only at its end, or not at all, while Zernio has replaced the old ones already.
 */
export const workspaceLoginTransaction =
  (workspaceId: string, settings: Settings): LoginTransaction =>
  async (run) => {
    if (inWorkspaceTransaction()) throw new Error('A Zernio login changes only in a transaction of its own');
    return withWorkspace(workspaceId, (db) => run(db), settings);
  };

/** Renews the login's token, and gives the credential. Call it outside every transaction of the workspace. */
export async function renewZernioCredential(
  workspaceId: string,
  settings: Settings,
  { fetch }: Pick<OAuthDeps, 'fetch'> = {},
): Promise<ZernioCredential> {
  const transaction = workspaceLoginTransaction(workspaceId, settings);
  const fresh = await freshZernioToken({ workspaceId, transaction, clientOf: hostedClientOf(settings), settings, fetch });
  if (fresh.kind === 'token') {
    const stored = await transaction((db) => readZernioLogin(db, workspaceId, settings));
    // A person can have connected another login since: the source must be the one of this token.
    const same = 'login' in stored && stored.login.accessToken === fresh.token;
    return { secret: fresh.token, login: 'connected', source: same ? sourceOfLogin(stored.login) : null };
  }
  if (fresh.kind === 'reconnect') return { secret: null, login: 'reconnect' };
  // Removed since the first read.
  if (fresh.kind === 'none') return transaction((db) => keyCredential(db, workspaceId, settings));
  if (fresh.kind === 'client') console.error('[zernio-login] Zernio does not know this Madison: check ZERNIO_LOGIN_CLIENT_ID and _SECRET');
  return { secret: null, login: 'unavailable' };
}

/** The credential, renewed when it must be: for a caller that only wants it, such as one outbound call of a chat. */
export async function workspaceZernioCredential(
  workspaceId: string,
  settings: Settings,
  unreadable?: (why: UnreadableKey) => void,
): Promise<ZernioCredential> {
  const read = await withWorkspace(workspaceId, (db) => readZernioCredential(db, workspaceId, settings, unreadable), settings);
  return read === 'renew' ? renewZernioCredential(workspaceId, settings) : read;
}
