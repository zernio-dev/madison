import { isWorkspaceDeleted } from '../../db/workspace-deleted';
import { type OAuthDeps, refreshZernioTokens, revokeZernioToken, type ZernioOAuthClient } from './client';
import { type LockingDb, type LoginTransaction, takeLoginLock } from './lock';
import { readZernioLogin, storeZernioLogin, type ZernioLogin } from './login';

/**
 * The one way to a workspace's Zernio token: it gives the stored one, and renews it before it ends. The web app, the
 * scheduler and the chats all call it, in processes that know nothing of each other, so the order is kept in the database.
 *
 * Zernio replaces the refresh token at each use. Two refreshes at once, or a new pair that is lost, could end the login. So:
 * - One process renews at a time. It takes a lease: a time in the row (`renewingUntil`), written under a short lock and committed.
 *   Then it asks Zernio with no transaction and no connection in its hand, and stores the answer under the lock again.
 * - It renews early (`RENEW_BEFORE_MS`), so the others go on with the present token meanwhile. For a token that has ended they look at
 *   the row again after a short pause, for `WAIT_MS` at most, and hold no connection between two looks.
 * - A process that dies leaves a lease that ends by itself, and the next one sends the same refresh token again: Zernio takes it
 *   until its successor is used. The new pair is committed before anybody gets it, so a lost commit is the same case.
 * - What a person does meanwhile wins: a login that they connected is not overwritten, and one that they removed does not come back.
 *   Only then the new pair ends at Zernio, with its whole grant.
 * - An answer that comes after the lease writes nothing, and ends nothing of the same consent: another process renews the row by then.
 *   A request that itself reaches Zernio more than 60 s after another one took the same refresh token would end that one's pair. The
 *   call starts only early in its lease, so that needs a request that is a minute on its way.
 * - A revoke counts at Zernio for all logins of the person with this client that wait for a lost answer: after a lost answer, a revoke
 *   of another login of the same person makes Zernio refuse the refresh token that was sent. The person then connects again.
 * - After a try that gave nothing, nobody asks again for `RETRY_AFTER_MS`.
 * - Only a clear no of Zernio to this login marks it `reconnect`. A time-out, an error of Zernio or a wrong client changes nothing.
 */
const RENEW_BEFORE_MS = 20 * 60_000;
/** A token that ends sooner than this is not given out: a call that starts with it must be able to end. */
const MIN_LIFE_MS = 60_000;
const RETRY_AFTER_MS = 30_000;
/** Longer than one call to Zernio (client.ts: 10 s) and the write after it. The call starts only while `CALL_MS` of it are left. */
const LEASE_MS = 20_000;
const CALL_MS = 10_000;
const WAIT_MS = 15_000;
const LOOK_EVERY_MS = 250;

const lifeOf = (login: ZernioLogin, now: Date) => Date.parse(login.accessExpiresAt) - now.getTime();
export const needsRenewal = (login: ZernioLogin, now = new Date()): boolean => lifeOf(login, now) <= RENEW_BEFORE_MS;

export interface FreshTokenOptions extends Pick<OAuthDeps, 'fetch'> {
  workspaceId: string;
  transaction: LoginTransaction;
  /** The OAuth client of the stored login, by its id. Null when this install has none with that id. */
  clientOf: (clientId: string) => ZernioOAuthClient | null;
  /** Holds MADISON_SECRET_KEY. */
  settings: Record<string, string | undefined>;
  now?: () => Date;
  pause?: (ms: number) => Promise<void>;
}

/**
 * `none`: the workspace has no login. `reconnect`: a person must connect again. `unavailable`: the login may be good, but there
 * is no token now (Zernio does not answer, or this install cannot open the login): try later. `client`: the same, and Zernio
 * does not know this Madison: a setting is wrong, or the registration is gone. It needs the person who runs the install.
 */
export type FreshToken = { kind: 'token'; token: string } | { kind: 'none' | 'reconnect' | 'unavailable' | 'client' };
/** `renew`: this process has the lease. `wait`: another one has it, and the present token has ended. */
type Look = FreshToken | { kind: 'renew'; login: ZernioLogin; lease: string } | { kind: 'wait' };

export async function freshZernioToken(options: FreshTokenOptions): Promise<FreshToken> {
  const { transaction, pause = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)) } = options;
  const started = Date.now();
  for (let waited = 0; ; waited += LOOK_EVERY_MS) {
    const look = await transaction((db) => lookOrLease(db, options));
    // A process that was stopped after it took the lease has lost it: another one may have used the refresh token since.
    if (look.kind === 'renew' && nowOf(options).getTime() + CALL_MS < Date.parse(look.lease)) return renew(look.login, look.lease, options);
    if (look.kind !== 'wait' && look.kind !== 'renew') return look;
    if (Math.max(waited, Date.now() - started) >= WAIT_MS) return { kind: 'unavailable' };
    await pause(LOOK_EVERY_MS);
  }
}

const nowOf = ({ now = () => new Date() }: FreshTokenOptions) => now();

/** The present token while it lives, else why there is none. */
const present = (login: ZernioLogin, now: Date, why: 'unavailable' | 'client' = 'unavailable'): FreshToken =>
  lifeOf(login, now) > MIN_LIFE_MS ? { kind: 'token', token: login.accessToken } : { kind: why };

async function lookOrLease(db: LockingDb, options: FreshTokenOptions, locked = false): Promise<Look> {
  const { workspaceId, settings } = options;
  const stored = await readZernioLogin(db, workspaceId, settings);
  if (stored.state === 'none' || stored.state === 'reconnect') return { kind: stored.state };
  if (!('login' in stored)) return { kind: 'unavailable' };
  const { login } = stored;
  const now = nowOf(options);
  if (!needsRenewal(login, now)) return present(login, now);
  if (login.failure && now.getTime() - Date.parse(login.failure.at) < RETRY_AFTER_MS) return present(login, now, login.failure.why);
  if (login.renewingUntil && Date.parse(login.renewingUntil) > now.getTime())
    return lifeOf(login, now) > MIN_LIFE_MS ? present(login, now) : { kind: 'wait' };
  if (!locked) {
    // Again under the lock: another process may have taken the lease, or a person connected again, since this read.
    await takeLoginLock(db, workspaceId);
    return lookOrLease(db, options, true);
  }
  const lease = new Date(now.getTime() + LEASE_MS).toISOString();
  await storeZernioLogin(db, workspaceId, { ...login, renewingUntil: lease }, settings);
  return { kind: 'renew', login, lease };
}

/** Asks Zernio for the next pair, and stores what came of it, while the row still has this lease. */
async function renew(login: ZernioLogin, lease: string, options: FreshTokenOptions): Promise<FreshToken> {
  const { workspaceId, transaction, settings, fetch } = options;
  const client = options.clientOf(login.clientId);
  const answer = client
    ? await refreshZernioTokens(client, login.refreshToken, { fetch, now: options.now })
    : ({ ok: false, why: 'client' } as const);
  // Only the kind: no token, no workspace and no text of Zernio.
  if (!answer.ok && answer.why === 'refused') console.warn(`[zernio-login] Zernio refused to renew a login: ${answer.kind}`);
  const { result, over } = await transaction(async (db): Promise<{ result: FreshToken; over?: boolean }> => {
    await takeLoginLock(db, workspaceId);
    const latest = await readZernioLogin(db, workspaceId, settings);
    const now = nowOf(options);
    if (latest.state === 'none') return { result: { kind: 'none' }, over: true };
    if (!('login' in latest)) return { result: { kind: 'unavailable' } };
    // Another consent: the one of this renewal is over. The same one: another process renews it, has renewed it, or found that it
    // ended. Its answer counts, not this late one.
    if (latest.login.consent !== login.consent || latest.login.renewingUntil !== lease || latest.state === 'reconnect')
      return {
        result: latest.state === 'reconnect' ? { kind: 'reconnect' } : present(latest.login, now),
        over: latest.login.consent !== login.consent,
      };
    const done = { ...latest.login, renewingUntil: null };
    if (answer.ok) {
      const { accessToken, refreshToken, accessExpiresAt, scope } = answer.tokens;
      const renewed = { accessToken, refreshToken, scope, accessExpiresAt: accessExpiresAt.toISOString(), refreshedAt: now.toISOString() };
      await storeZernioLogin(db, workspaceId, { ...done, ...renewed, failure: null }, settings);
      return { result: { kind: 'token', token: accessToken } };
    }
    if (answer.why === 'refused') {
      await storeZernioLogin(db, workspaceId, { ...done, reconnectSince: now.toISOString() }, settings);
      return { result: { kind: 'reconnect' } };
    }
    await storeZernioLogin(db, workspaceId, { ...done, failure: { at: now.toISOString(), why: answer.why } }, settings);
    return { result: present(login, now, answer.why) };
  }).catch(async (error: unknown) => {
    // The workspace was deleted meanwhile: nothing keeps this new pair.
    if (isWorkspaceDeleted(error) && answer.ok && client) await revokeZernioToken(client, answer.tokens.refreshToken, { fetch });
    throw error;
  });
  // This new pair must not outlive the login that a person removed or replaced.
  if (over && answer.ok && client) await revokeZernioToken(client, answer.tokens.refreshToken, { fetch });
  return result;
}
