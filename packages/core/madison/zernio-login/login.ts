import { z } from 'zod';
import { readReadOnlyChoice, removeReadOnlyChoice } from '../repositories/read-only-choice.repository';
import { deleteSecret, findSecret, putSecret } from '../repositories/secrets.repository';
import { seal, sealKeys, SealError, type SealKeys, unseal } from '../secrets/seal';
import type { MadisonDb } from '../types';
import { type LockingDb, takeLoginLock } from './lock';

/**
 * The Zernio login of one workspace: the tokens that a person's "Log in with Zernio" gave, which every Zernio call of the
 * workspace then uses. One row in `madison_secrets`, sealed with MADISON_SECRET_KEY for this workspace and this row, so a
 * copy of the database opens nothing and a row moved to another workspace does not open. `db` is the workspace's
 * (`withWorkspace`): row-level security holds the row to it.
 *
 * Read a token only through `freshZernioToken` (fresh-token.ts): it renews an old one, one process at a time.
 */
type Settings = Record<string, string | undefined>;

/** The login's row in `madison_secrets`, and its name in the audit. */
export const ZERNIO_LOGIN_NAME = 'zernio-login';
const rowOf = (workspaceId: string) => ({ workspaceId, name: ZERNIO_LOGIN_NAME });
const purposeOf = (workspaceId: string) => `${workspaceId}/${ZERNIO_LOGIN_NAME}`;

const loginSchema = z.object({
  /** Madison's own id of the consent that the person gave: the same through all renewals, and another one for each new consent. */
  consent: z.string().min(1),
  /** The client that the tokens belong to: only it can refresh or end them. */
  clientId: z.string().min(1),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  accessExpiresAt: z.iso.datetime(),
  /** When the tokens were last renewed: Zernio ends a refresh token that rests for 30 days. */
  refreshedAt: z.iso.datetime(),
  scope: z.string(),
  zernioUserId: z.string().min(1),
  /** Null while the person has no workspace at Zernio, or Zernio could not say which one. */
  zernioWorkspaceId: z.string().min(1).nullable(),
  zernioWorkspaceName: z.string().nullable(),
  /** Madison's user id of the person who connected. */
  connectedBy: z.string().min(1),
  connectedAt: z.iso.datetime(),
  /** Set when Zernio refused the login: a person must connect again. */
  reconnectSince: z.iso.datetime().nullable(),
  /**
   * The last try to renew the tokens that gave none, and why: the others do not ask again at once (fresh-token.ts). `client`: Zernio
   * does not know this Madison, or this install has not the client of the login.
   */
  failure: z.object({ at: z.iso.datetime(), why: z.enum(['unavailable', 'client']) }).nullable(),
  /** A process renews the tokens now, and has until then (fresh-token.ts). */
  renewingUntil: z.iso.datetime().nullable(),
});
export type ZernioLogin = z.infer<typeof loginSchema>;

/** What a login must have to change ads and rules. Zernio leaves it off until the person turns it on. */
const WRITE_SCOPES = ['accounts:write', 'ads:write'];
/** What it must have to be of any use to a workspace: a person can turn the ads area off, or only sign in. */
const READ_SCOPES = ['accounts:read', 'ads:read'];
const grants = (scopes: string[], { scope }: Pick<ZernioLogin, 'scope'>) => {
  const granted = scope.split(' ');
  return scopes.every((one) => granted.includes(one));
};
export const mayRead = (login: Pick<ZernioLogin, 'scope'>): boolean => grants(READ_SCOPES, login);
export const mayWrite = (login: Pick<ZernioLogin, 'scope'>): boolean => grants(WRITE_SCOPES, login);

/**
 * When an owner chose "Read only" in Settings, or null. The choice is of the workspace, and not of the person: each later login that only
 * reads keeps it, whoever gives it (connect.ts). Beside a login that may write there is no such choice.
 */
export async function readOnlySince(db: MadisonDb, workspaceId: string, login: ZernioLogin | null): Promise<string | null> {
  return login && !mayWrite(login) ? readReadOnlyChoice(db, workspaceId, login.zernioWorkspaceId) : null;
}

/** `unreadable`: a row is there and does not open (another MADISON_SECRET_KEY, or a changed text). */
export type StoredZernioLogin = { state: 'none' | 'unreadable' } | { state: 'connected' | 'reconnect'; login: ZernioLogin };

function keysOf(settings: Settings): SealKeys | null {
  try {
    return sealKeys(settings);
  } catch (error) {
    if (error instanceof SealError) return null;
    throw error;
  }
}

function open(sealed: string, keys: SealKeys, workspaceId: string): ZernioLogin | null {
  try {
    const parsed = loginSchema.safeParse(JSON.parse(unseal(sealed, { keys, purpose: purposeOf(workspaceId) })));
    return parsed.success ? parsed.data : null;
  } catch (error) {
    if (error instanceof SealError || error instanceof SyntaxError) return null;
    throw error;
  }
}

/** The login with its tokens, for the code of this folder. A page gets `readZernioLoginStatus`. */
export async function readZernioLogin(db: MadisonDb, workspaceId: string, settings: Settings): Promise<StoredZernioLogin> {
  const row = await findSecret(db, rowOf(workspaceId));
  if (!row) return { state: 'none' };
  const keys = keysOf(settings);
  const login = keys && open(row.sealed, keys, workspaceId);
  if (!login) return { state: 'unreadable' };
  return { state: login.reconnectSince ? 'reconnect' : 'connected', login };
}

/**
 * Stores the login of the workspace in place of the one before it, if any, under the lock. A login that a person gives goes through
 * `connectZernioLogin` (connect.ts), which also ends the one before at Zernio.
 */
export async function storeZernioLogin(db: LockingDb, workspaceId: string, login: ZernioLogin, settings: Settings): Promise<void> {
  const keys = sealKeys(settings);
  if (!keys) throw new SealError('MADISON_SECRET_KEY is not set');
  const sealed = seal(JSON.stringify(loginSchema.parse(login)), { keys, purpose: purposeOf(workspaceId) });
  await takeLoginLock(db, workspaceId);
  // No last characters: a token changes each hour, and names nothing to a person.
  await putSecret(db, { ...rowOf(workspaceId), sealed, last4: '' });
}

/**
 * Takes the row away, under the lock, so a renewal that is on its way cannot bring it back. The login still lives at Zernio:
 * `disconnectZernioLogin` (connect.ts) does both. The choice of "Read only" goes with it.
 */
export async function removeZernioLogin(db: LockingDb, workspaceId: string): Promise<void> {
  await takeLoginLock(db, workspaceId);
  await deleteSecret(db, rowOf(workspaceId));
  await removeReadOnlyChoice(db, workspaceId);
}

/** What a page may show of the login: never a token. */
export interface ZernioLoginStatus {
  state: StoredZernioLogin['state'];
  /**
   * What a person closed the bar about the right for (access-bar.repository.ts): this login, or the choice of "Read only", which stays the
   * same through later logins.
   */
  rightMark: string | null;
  /** An owner chose "Read only" in Settings (`readOnlySince`). */
  readOnlyChosen: boolean;
  zernioWorkspaceId: string | null;
  zernioWorkspaceName: string | null;
  connectedBy: string | null;
  connectedAt: string | null;
  reconnectSince: string | null;
  /** Whether the person allowed changes in ads and rules on Zernio's page (`mayWrite`). */
  mayWrite: boolean;
  /** A `connected` login that rested for more than 30 days, or that Zernio did not renew lately, may not work any more. */
  refreshedAt: string | null;
  failure: ZernioLogin['failure'];
}

export async function readZernioLoginStatus(db: MadisonDb, workspaceId: string, settings: Settings): Promise<ZernioLoginStatus> {
  const stored = await readZernioLogin(db, workspaceId, settings);
  const login = 'login' in stored ? stored.login : null;
  const since = await readOnlySince(db, workspaceId, login);
  return {
    state: stored.state,
    rightMark: since ?? login?.consent ?? null,
    readOnlyChosen: since !== null,
    zernioWorkspaceId: login?.zernioWorkspaceId ?? null,
    zernioWorkspaceName: login?.zernioWorkspaceName ?? null,
    connectedBy: login?.connectedBy ?? null,
    connectedAt: login?.connectedAt ?? null,
    reconnectSince: login?.reconnectSince ?? null,
    mayWrite: login !== null && mayWrite(login),
    refreshedAt: login?.refreshedAt ?? null,
    failure: login?.failure ?? null,
  };
}
