import { isWorkspaceDeleted } from '../../db/workspace-deleted';
import { randomUUID } from 'node:crypto';
import { logger } from '../../logger';
import { recordAudit } from '../audit-log';
import { removeReadOnlyChoice, saveReadOnlyChoice } from '../repositories/read-only-choice.repository';
import { findSecret } from '../repositories/secrets.repository';
import { revokeZernioToken, type ZernioTokens } from './client';
import { type FreshTokenOptions, freshZernioToken } from './fresh-token';
import { type ZernioIdentity, zernioRefusesToken } from './identity';
import { readKnownWorkspace } from './known-workspace';
import { type LockingDb, takeLoginLock } from './lock';
import {
  mayRead,
  mayWrite,
  readOnlySince,
  readZernioLogin,
  removeZernioLogin,
  type StoredZernioLogin,
  storeZernioLogin,
  ZERNIO_LOGIN_NAME,
  type ZernioLogin,
} from './login';

/** The row of a login that a person gives now. `connectedBy` is Madison's user id. */
export const newZernioLogin = (
  { clientId, tokens, identity, connectedBy }: { clientId: string; tokens: ZernioTokens; identity: ZernioIdentity; connectedBy: string },
  now = new Date(),
): ZernioLogin => ({
  consent: randomUUID(),
  clientId,
  accessToken: tokens.accessToken,
  refreshToken: tokens.refreshToken,
  accessExpiresAt: tokens.accessExpiresAt.toISOString(),
  refreshedAt: now.toISOString(),
  scope: tokens.scope,
  zernioUserId: identity.userId,
  zernioWorkspaceId: identity.workspace?.id ?? null,
  zernioWorkspaceName: identity.workspace?.name ?? null,
  connectedBy,
  connectedAt: now.toISOString(),
  reconnectSince: null,
  failure: null,
  renewingUntil: null,
});

/**
 * How a person gave the login.
 * `connect`: they asked for it on a connect button, and may pick another Zernio workspace while this Madison is not in use
 *   (keep-workspace.ts). Else only an answer that may write less than
 *   the login that works now is not taken: a person who forgot the switch on Zernio's page must not stop every automation.
 * `sign-in`: they only signed in. It fills an empty place, renews a login of the same Zernio workspace that has ended, or adds the
 *   right to write. It never moves the workspace to another one of Zernio, and never replaces a login that works as well.
 * `allow`: "Allow changes". As `connect`, and the right that it brings ends the choice of "Read only".
 * `read-only`: "Change to read only" in Settings, the one way to less. Every later login keeps this choice until the right comes with
 *   `allow`.
 */
export type ConnectIntent = 'connect' | 'sign-in' | 'allow' | 'read-only';
/**
 * `kept`: the login of before stays, or there is still none because a person disconnected. `kept-may-write`: the same, because the new
 * one, of the same Zernio workspace, may write less. `kept-read-only`: the same, because the new one may write more, and an owner chose
 * "Read only". `kept-key`: the workspace works with its API key, which may be of another Zernio workspace or may do more, and a sign-in
 * does not change that. `no-ads`: the new login gives no access to accounts and ads, so it is of no use to a workspace.
 * `other-workspace`: this Madison is in use with another Zernio workspace (`mayTake`).
 */
export type ConnectOutcome = 'stored' | 'kept' | 'kept-may-write' | 'kept-read-only' | 'kept-key' | 'no-ads' | 'other-workspace';

const sameWorkspace = (a: ZernioLogin, b: ZernioLogin) => a.zernioWorkspaceId !== null && a.zernioWorkspaceId === b.zernioWorkspaceId;
const otherWorkspace = (a: ZernioLogin, b: ZernioLogin) =>
  a.zernioWorkspaceId !== null && b.zernioWorkspaceId !== null && a.zernioWorkspaceId !== b.zernioWorkspaceId;

/**
 * `works`: the present login is connected, Zernio did not refuse its token, and this install can renew it. `readsOnly`: an owner chose
 * "Read only".
 */
function outcomeOf(
  current: StoredZernioLogin,
  next: ZernioLogin,
  intent: ConnectIntent,
  { works, readsOnly }: { works: boolean; readsOnly: boolean },
): ConnectOutcome {
  if (current.state === 'none') return 'stored';
  const isAsked = intent !== 'sign-in';
  // A row that does not open may open again with the right MADISON_SECRET_KEY: only a person who asks for it replaces it.
  if (!('login' in current)) return isAsked ? 'stored' : 'kept';
  // Also one that has ended: "Connect again" then asks Zernio for reading only.
  if (readsOnly && mayWrite(next) && intent !== 'allow') return 'kept-read-only';
  // The right to write protects nothing here: `mayTake` allows this one only while Madison has no ad account and no rule, or when all of
  // them are in the new workspace, where the present login does not reach them.
  if (isAsked && otherWorkspace(current.login, next)) return 'stored';
  if (works && mayWrite(current.login) && !mayWrite(next) && intent !== 'read-only') return 'kept-may-write';
  if (isAsked) return 'stored';
  if (!sameWorkspace(current.login, next)) return 'kept';
  return !works || (mayWrite(next) && !mayWrite(current.login)) ? 'stored' : 'kept';
}

type Install = Omit<FreshTokenOptions, 'pause'>;

/** The consents that this process ended: a second call with one must not store what is over. */
const ended = new Set<string>();
const OVER = 'This Zernio login has ended: the person must connect again';

/** What ends a login that nobody uses. `zernioUserId`: null when Zernio did not say who the person is. */
type UnusedLogin = Pick<ZernioLogin, 'consent' | 'clientId' | 'refreshToken'> & { zernioUserId: string | null };

/** Whether Zernio confirmed it. */
async function endLogin({ workspaceId, clientOf, fetch }: Install, unused: UnusedLogin): Promise<boolean> {
  ended.add(unused.consent);
  const client = clientOf(unused.clientId);
  const isEnded = client !== null && (await revokeZernioToken(client, unused.refreshToken, { fetch }));
  if (!isEnded) logger.warn('[zernio-login] Zernio did not confirm the end of a login that is not used any more', { workspaceId });
  return isEnded;
}

/**
 * Ends a login that the workspace did not take. While the present one waits for a lost answer, a revoke for the same person would end
 * that one too (fresh-token.ts), and one that does not open now may wait as well. The unused login is then only never used: it ends by
 * itself after 30 days.
 */
async function dropLogin(options: Install, unused: UnusedLogin, present: StoredZernioLogin): Promise<void> {
  ended.add(unused.consent);
  if (present.state === 'unreadable') return;
  if (present.state === 'connected') {
    const { failure, renewingUntil, zernioUserId, clientId } = present.login;
    const waits = failure !== null || renewingUntil !== null;
    const samePerson = unused.zernioUserId === null || zernioUserId === unused.zernioUserId;
    if (waits && samePerson && clientId === unused.clientId) return;
  }
  await endLogin(options, unused);
}

/** Ends a login that never went to `connectZernioLogin`: of a person who only signed in, or who may not connect. */
export async function endUnusedLogin(options: Install, unused: UnusedLogin): Promise<void> {
  const { workspaceId, transaction, settings } = options;
  const present = await transaction((db) => readZernioLogin(db, workspaceId, settings)).catch(() => null);
  // Not known what a revoke would end: nobody has this login, and it ends by itself.
  if (present) await dropLogin(options, unused, present);
}

/** The present token, when Zernio says no to it. One that has ended by time, or that cannot be renewed now, is no such no. */
async function refusedToken(options: Install): Promise<string | null> {
  const { workspaceId, transaction, settings, clientOf, fetch } = options;
  // A login that rested too long, or that was ended at Zernio, still reads `connected`. A renewal that is due shows it, and Zernio's
  // word on a token that needs none yet.
  const fresh = await freshZernioToken(options).catch(() => null);
  if (fresh?.kind !== 'token') return null;
  const stored = await transaction((db) => readZernioLogin(db, workspaceId, settings)).catch(() => null);
  if (!stored || !('login' in stored) || stored.login.accessToken !== fresh.token) return null;
  // At the Zernio that gave it, which may be another one than the new login's.
  const client = clientOf(stored.login.clientId);
  return client && (await zernioRefusesToken(client.zernioUrl, fresh.token, { fetch })) ? fresh.token : null;
}

/** The row after a commit that gave an error, which may have happened all the same. Under the lock, so a commit on its way is over. */
const rowAfterError = ({ workspaceId, transaction, settings }: Install): Promise<StoredZernioLogin | null> =>
  transaction(async (db) => {
    await takeLoginLock(db, workspaceId);
    return readZernioLogin(db, workspaceId, settings);
  }).catch(() => null);

/**
 * Gives the workspace a new login, under the lock that a renewal takes, so neither overwrites the other. The caller has checked that
 * this person may connect this workspace. The login that is not used ends at Zernio after the commit: the one before when the new one
 * is stored, else the new one. Each consent is a grant of its own there, so ending one leaves the other (but for a lost answer:
 * fresh-token.ts). Zernio not answering that call changes nothing here: a login that nobody renews ends by itself after 30 days.
 * After an error the login is over, unless the row could not be read: the person starts again. The same after every outcome but
 * `stored`: a login is given once.
 */
export async function connectZernioLogin(
  options: Install & {
    login: ZernioLogin;
    intent: ConnectIntent;
    /**
     * The sealed text of the stored API key that the caller found to be of the same Zernio workspace: a sign-in that may write takes the
     * place of that key, and not of one that was saved since. A self-hosted install with a key in its settings (ZERNIO_API_KEY) checks
     * that one itself.
     */
    replaceableKey?: string | null;
    /** Whether a person took the last login off on purpose: then a sign-in gives none, and only the connect button does. */
    wasDisconnected?: (db: LockingDb) => Promise<boolean>;
    /** Whether this login is of a Zernio workspace that the install may work with now (`mayTakeWorkspace`). It runs under the lock. */
    mayTake: (db: LockingDb) => Promise<boolean>;
    /** What the install writes with a stored login, in the same transaction. */
    onStored?: (db: LockingDb) => Promise<void>;
  },
): Promise<ConnectOutcome> {
  const { workspaceId, transaction, login, intent, settings } = options;
  if (ended.has(login.consent)) throw new Error(OVER);
  if (!mayRead(login)) {
    await endUnusedLogin(options, login);
    return 'no-ads';
  }
  const refused = await refusedToken(options);

  // Kept outside the transaction: a commit whose answer is lost gives no result.
  const made: { decision?: { outcome: ConnectOutcome; before: StoredZernioLogin } } = {};
  try {
    await transaction(async (db) => {
      await takeLoginLock(db, workspaceId);
      const current = await readZernioLogin(db, workspaceId, settings);
      const before = 'login' in current ? current.login : null;
      if (before?.consent === login.consent) {
        // The same call again, after an error that hid a good commit.
        made.decision = { outcome: 'stored', before: { state: 'none' } };
        return;
      }
      // Another call with it, which ran at the same time.
      if (ended.has(login.consent)) throw new Error(OVER);
      const renewable = before !== null && before.failure?.why !== 'client' && options.clientOf(before.clientId) !== null;
      const works = current.state === 'connected' && renewable && before.accessToken !== refused;
      const chosen = await readOnlySince(db, workspaceId, before);
      let outcome = outcomeOf(current, login, intent, { works, readsOnly: chosen !== null });
      if (intent === 'sign-in' && current.state === 'none' && (await options.wasDisconnected?.(db))) outcome = 'kept';
      // Without a login, a stored key is what the workspace works with. A person who only signs in must not move it to another Zernio
      // workspace, nor take away the right to write (Zernio's page leaves that one off). Beside a login, also an ended one, no key is used.
      if (intent === 'sign-in' && outcome === 'stored' && current.state === 'none') {
        const key = await findSecret(db, { workspaceId, name: 'zernio-api-key' });
        if (key && !(key.sealed === options.replaceableKey && mayWrite(login))) outcome = 'kept-key';
      }
      if (outcome === 'stored' && !(await options.mayTake(db))) outcome = 'other-workspace';
      if (outcome === 'stored') {
        await storeZernioLogin(db, workspaceId, login, settings);
        // Only the right itself ends the choice, and not a press on "Allow changes" that brought none.
        const since = mayWrite(login) ? null : intent === 'read-only' ? login.connectedAt : chosen;
        if (since === null) await removeReadOnlyChoice(db, workspaceId);
        else await saveReadOnlyChoice(db, workspaceId, { since, zernioWorkspaceId: login.zernioWorkspaceId });
        const detail = { name: ZERNIO_LOGIN_NAME, zernioWorkspaceId: login.zernioWorkspaceId };
        await recordAudit(db, { workspaceId, action: 'key.changed', actorUserId: login.connectedBy, detail });
        await options.onStored?.(db);
      }
      // Under the lock, for a call with the same login that waits for it.
      if (outcome !== 'stored') ended.add(login.consent);
      made.decision = { outcome, before: current };
    });
  } catch (error) {
    // The workspace was deleted meanwhile: it takes no login, and its row cannot be read.
    if (isWorkspaceDeleted(error)) {
      await endLogin(options, login);
      throw error;
    }
    const row = await rowAfterError(options);
    const stored = row !== null && 'login' in row && row.login.consent === login.consent;
    // A row that cannot be read ends nothing: it may hold this login.
    if (row && row.state !== 'unreadable' && !stored) await dropLogin(options, login, row);
    if (!stored) throw error;
  }
  // No decision: an earlier call stored it, and this one could not even look.
  const { outcome, before } = made.decision ?? { outcome: 'stored', before: { state: 'none' } };
  if (outcome !== 'stored') await dropLogin(options, login, before);
  else if ('login' in before) await endLogin(options, before.login);
  return outcome;
}

/**
 * Takes the login off the workspace, and ends it at Zernio. `not-confirmed`: it is off the workspace, and Zernio did not say that it
 * ended: the person can take Madison's access away in Zernio.
 */
export async function disconnectZernioLogin(
  options: Install & {
    actorUserId: string;
    /** What the install writes with the removal, in the same transaction. `zernioWorkspaceId`: the one that it worked with until now. */
    onRemoved?: (db: LockingDb, zernioWorkspaceId: string | null) => Promise<void>;
  },
): Promise<'none' | 'ended' | 'not-confirmed'> {
  const { workspaceId, transaction, settings, actorUserId } = options;
  const made: { removed?: StoredZernioLogin } = {};
  try {
    await transaction(async (db) => {
      await takeLoginLock(db, workspaceId);
      const stored = await readZernioLogin(db, workspaceId, settings);
      if (stored.state === 'none') return;
      // What a later login is compared with (`readKnownWorkspace`).
      const zernioWorkspaceId = await readKnownWorkspace(db, workspaceId, settings);
      await removeZernioLogin(db, workspaceId);
      await recordAudit(db, { workspaceId, action: 'key.removed', actorUserId, detail: { name: ZERNIO_LOGIN_NAME, zernioWorkspaceId } });
      await options.onRemoved?.(db, zernioWorkspaceId);
      made.removed = stored;
    });
  } catch (error) {
    const { removed } = made;
    const row = removed ? await rowAfterError(options) : null;
    // Gone when no row is there, or the one of another consent: a person connected again since.
    const stays =
      !row ||
      row.state === 'unreadable' ||
      ('login' in row && removed && 'login' in removed && row.login.consent === removed.login.consent);
    if (stays) throw error;
  }
  if (!made.removed) return 'none';
  return 'login' in made.removed && (await endLogin(options, made.removed.login)) ? 'ended' : 'not-confirmed';
}
