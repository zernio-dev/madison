import { createHash, timingSafeEqual } from 'node:crypto';

import { betterAuth, type BetterAuthPlugin, type GenericEndpointContext } from 'better-auth';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { nextCookies } from 'better-auth/next-js';
import { eq, ne } from 'drizzle-orm';
import { z } from 'zod';

import { ApiError } from '@madison/core/api/errors';
import {
  type Database,
  madisonAuthSessions,
  madisonAuthUsers,
  madisonChatReports,
  madisonChatRoutines,
  madisonChatSessions,
} from '@madison/core/db';
import { logger } from '@madison/core/logger';
import { activeWorkspaceId } from '@madison/core/madison/active-workspace';
import { endAppKeys } from '@madison/core/madison/app-keys/app-keys';
import {
  DEFAULT_OWNER_NAME,
  loadZernioKey,
  lookupOwnerProfile,
  readTypedZernioKey,
  safeImageUrl,
  shortName,
  zernioKeyOfOtherWorkspace,
} from '@madison/core/madison';
import { isKeyWithoutAccounts } from '@madison/core/madison/setup/change-zernio-key';
import { readZernioLoginStatus } from '@madison/core/madison/zernio-login/login';
import { readTypedKey, type TypedKey } from '@madison/core/madison/zernio-login/install-key';
import {
  type InstallLook,
  type InstallOwner,
  lookAtInstall,
  readInstallOwner,
  sameInstall,
  waitsForNewOwner,
} from '@madison/core/madison/zernio-login/install-owner';
import { endTakeover, type KeyRefusal, switchToKey } from '@madison/core/madison/zernio-login/install-switch';
import { zernioSite } from '@madison/core/madison/zernio-login/install-token';
import { envZernioKey } from '@madison/core/zernio-api';

import type { LocalAuthConfig } from './config';
import { isLoopbackHost, localRefusal } from './local-request';
import { zernioLoginEndpoints } from './local-zernio-login';
import { sharedAuthOptions } from './madison-auth';
import {
  KEY_ENDED,
  KEY_NOT_CHECKED,
  LOCAL_SIGN_IN_FAILED,
  NO_KEY_ON_FILE,
  NOT_THE_KEY_IN_ENV,
  NOT_THE_KEY_ON_FILE,
  NOT_OWNER_ACCOUNT,
  NOT_A_FULL_KEY,
  OTHER_ZERNIO_WORKSPACE,
  SETTINGS_KEY_NOT_OWNER,
  OTHER_COMPANY_FOLDER,
  OWNER_NOT_KNOWN,
  signInErrorMessage,
  TOO_MANY_TRIES,
  WRONG_KEY,
} from './sign-in-errors';
import { rememberOwnerEmail } from './owner-email';
import { LOCAL_OWNER_ID, ownerOnly } from './staff';

/** Shorter than the default: the key is already checked, and a sign-in should not wait long for a name. */
const SIGN_IN_NAME_TIMEOUT_MS = 1_500;
const WRONG_TRIES = 5;
const WINDOW_MS = 60 * 1000;

/**
 * At most `WRONG_TRIES` wrong keys in `WINDOW_MS`, for the whole process: there is one owner, and the sign-in answers only
 * this computer, so a count per address would add nothing. Once it is full, a wrong key gets "too many tries" (the compare
 * still runs, and the first run does not call Zernio). Once a key is on file, the right key always gets in: a program that
 * sends wrong keys must not be able to lock the owner out. Beside a Zernio login no key is on file: there the key that got in last is
 * still asked about. The first run, and another key of the owner, wait while the count is full. Used inside `oneAtATime`, so a burst
 * cannot pass the check before the first one is counted.
 * It slows nothing down by itself: a Zernio key is long and random, and this is what makes a guess visible and cheap to refuse.
 */
function wrongKeyLimit(now: () => number = () => Date.now()) {
  let failures: number[] = [];
  const recent = () => (failures = failures.filter((at) => now() - at < WINDOW_MS));
  return { isFull: () => recent().length >= WRONG_TRIES, add: () => void failures.push(now()) };
}

/**
 * An older install stored chats, routines and reports under the email of its owner. The agent actions check that email against
 * the staff rule (`ownerOnly`), so they would be refused there. There is one owner: the work of the older users becomes theirs.
 */
async function adoptOldWork(db: Database): Promise<void> {
  await db.update(madisonChatSessions).set({ userEmail: LOCAL_OWNER_ID }).where(ne(madisonChatSessions.userEmail, LOCAL_OWNER_ID));
  await db.update(madisonChatRoutines).set({ userEmail: LOCAL_OWNER_ID }).where(ne(madisonChatRoutines.userEmail, LOCAL_OWNER_ID));
  await db.update(madisonChatReports).set({ createdByEmail: LOCAL_OWNER_ID }).where(ne(madisonChatReports.createdByEmail, LOCAL_OWNER_ID));
}

/** Writes the name and the picture that Zernio gives into the owner's record, when they differ. */
async function saveOwnerProfile(db: Database, { name, image }: { name: string | null; image: string | null }): Promise<void> {
  const [row] = await db
    .select({ name: madisonAuthUsers.name, image: madisonAuthUsers.image })
    .from(madisonAuthUsers)
    .where(eq(madisonAuthUsers.email, LOCAL_OWNER_ID))
    .limit(1);
  if (!row) return;
  // The picture follows Zernio, also to none: a person who took theirs away must not keep it here. The name stays when Zernio gives none.
  const changes = {
    ...(name && name !== row.name ? { name } : {}),
    ...(image !== (row.image ?? null) ? { image } : {}),
  };
  if (Object.keys(changes).length > 0)
    await db
      .update(madisonAuthUsers)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(madisonAuthUsers.email, LOCAL_OWNER_ID));
}

/** The one owner. The first sign-in makes them; at each one the work of an older install becomes theirs (it changes nothing after that). */
async function ownerOf(ctx: GenericEndpointContext, db: Database, profile: () => Promise<{ name: string | null; image: string | null }>) {
  const { internalAdapter } = ctx.context;
  let owner = (await internalAdapter.findUserByEmail(LOCAL_OWNER_ID))?.user;
  const created = !owner;
  if (!owner) {
    const { name, image } = await profile();
    owner = await internalAdapter.createUser(
      // The email is no proof of anything: nobody types it, and nobody receives mail there. The key or the login was the proof.
      { email: LOCAL_OWNER_ID, name: name ?? DEFAULT_OWNER_NAME, ...(image ? { image } : {}), emailVerified: true },
      { method: 'madison-local' },
    );
  }
  await adoptOldWork(db);
  return { owner, created };
}

/**
 * A session for the owner, with the row as it is now: the cookie never holds an older name or picture than the database. `seen`: the
 * install after the check of the person.
 */
async function openSession(ctx: GenericEndpointContext, db: Database, userId: string, seen: InstallLook): Promise<void> {
  const { internalAdapter } = ctx.context;
  const session = await internalAdapter.createSession(userId);
  // Nothing waits for an owner after a sign-in. So scripts/new-owner ran meanwhile, and maybe the new owner came: this session ends too.
  if (seen.takeover || !(await sameInstall(db, seen))) {
    await internalAdapter.deleteSession(session.token);
    throw refuse('SERVICE_UNAVAILABLE', LOCAL_SIGN_IN_FAILED);
  }
  const user = await internalAdapter.findUserById(userId);
  if (!user) throw new Error('The owner is gone');
  await setSessionCookie(ctx, { session, user });
}

/**
 * Sets the owner's name to the name of the person of this Zernio key, when it differs. The name lives in the user record, which
 * every page reads, so nothing else holds a copy. Zernio that gives no name, or no answer, leaves the name as it is. Never throws.
 * Gives the name that Zernio gave, or null when it gave none.
 */
export async function refreshOwnerName(db: Database, key: string, { timeoutMs }: { timeoutMs?: number } = {}): Promise<string | null> {
  const profile = await lookupOwnerProfile(key, process.env, { timeoutMs });
  if (!profile.answered) return null;
  try {
    // The key may have been changed while Zernio answered: the name of the person of the old key must not replace the new one.
    const onFile = signInKeyOfSettings() ?? (await readTypedZernioKey(() => db)) ?? undefined;
    if (onFile === undefined || !sameKey(key, onFile)) return null;
    // The email is only shown (`owner-email.ts`); a person of another key has another one.
    rememberOwnerEmail(key, profile.email);
    await saveOwnerProfile(db, profile);
    return profile.name;
  } catch {
    // A nicety: the next sign-in tries again. No text of a database error goes further.
    return null;
  }
}

/** One at a time: two first runs at once must not both store a key and make a user. */
function oneAtATime() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const result = tail.then(work, work);
    tail = result.catch(() => undefined);
    return result;
  };
}

/**
 * The key of the settings that signs in. `ZERNIO_RULES_API_KEY`, the key that may write, when there is one: a session can then
 * do no more than the key that was typed (the Rules page uses that key). Else `ZERNIO_API_KEY`, which also wins over a stored key.
 */
export function signInKeyOfSettings(env: Record<string, string | undefined> = process.env): string | undefined {
  return env.ZERNIO_RULES_API_KEY?.trim() || envZernioKey(env)?.trim() || undefined;
}

const digestOf = (key: string) => createHash('sha256').update(key).digest();
/** Equal when the typed key is the key on file. Digests of equal length, so that the compare takes the same time for every key. */
const sameKey = (typed: string, onFile: string): boolean => timingSafeEqual(digestOf(typed), digestOf(onFile));

const CODE_OF_REFUSAL: Record<KeyRefusal, string> = {
  not_owner: NOT_OWNER_ACCOUNT,
  other_workspace: OTHER_ZERNIO_WORKSPACE,
  owner_not_known: OWNER_NOT_KNOWN,
  limited_key: NOT_A_FULL_KEY,
};

const refuse = (status: ConstructorParameters<typeof APIError>[0], code: string, message = signInErrorMessage(code)!) =>
  new APIError(status, { code, message });

/**
 * `POST /api/auth/sign-in/local` with `{ key }`: a session for the one owner, who is made at the first sign-in.
 *
 * The Zernio API key is the one secret of a self-hosted Madison: it is all that anyone needs to change the ads through Zernio
 * directly, so signing in with it gives nobody more power. Where the request comes from is not a secret (the agent runs on this
 * computer too), so the key is asked at every sign-in.
 * - A key is on file (`ZERNIO_RULES_API_KEY`, else `ZERNIO_API_KEY`, which win, else the stored one): the typed key must be it.
 *   No call to Zernio to check the key (a call for the name of the owner follows: `refreshOwnerName`).
 *   Two exceptions, on an install that knows its owner (they connected with their Zernio login). A key of the settings must be of
 *   that Zernio user too: who can write the settings runs the install, but a session of the owner is only for the owner. A stored
 *   key that Zernio refuses is over: the owner logs in with Zernio. Where nobody knows the owner, that key is their only way back.
 * - No key on file, no user and no stored key of any kind (the first run): Zernio must accept the key. Madison stores it sealed,
 *   then makes the owner.
 * - No key on file, and the install knows its owner (they connected with their Zernio login, `local-zernio-login.ts`): a key of that
 *   same Zernio user and workspace, which may do everything, as Zernio says it. While the login works the key only signs in; after it
 *   ended, the install uses the key.
 * - No key on file, and scripts/new-owner ran: as the first run, and the data that is there stays.
 * - Any other case with no key on file (an owner, a user of an older install, a stored key that cannot be read): nobody gets in.
 *   A key that Zernio accepts is no proof of who the owner is.
 * The key is only in the body of this request. No answer, error or log of this file has it.
 */
function localSignIn(db: Database) {
  const limit = wrongKeyLimit();
  /** The digest of the key that got in last beside a Zernio login (`checkOwnersKey`). */
  let ownersKey: Buffer | null = null;
  const alone = oneAtATime();
  const dbOf = () => db;
  /** A user is there, and nobody gave the install free for another one (scripts/new-owner). */
  const hasUser = async () =>
    (await db.select({ id: madisonAuthUsers.id }).from(madisonAuthUsers).limit(1)).length > 0 && !(await waitsForNewOwner(db));

  /** The keys of the apps end with them: whoever had them had them from the owner of before. */
  const endOtherSessions = async (sessionId: string | null) => {
    await db.delete(madisonAuthSessions).where(sessionId === null ? undefined : ne(madisonAuthSessions.id, sessionId));
    await endAppKeys(db);
  };

  /**
   * The key of a person who signs in at an install that has no key on file: the first run, or the owner of the Zernio login. Gives the
   * install that the key was checked against.
   */
  async function takeKey(typed: string, seen: InstallLook, wrongKey: () => APIError): Promise<InstallLook> {
    const installOwner = await readInstallOwner(db, activeWorkspaceId(), process.env);
    const { source, canStore } = await loadZernioKey(dbOf);
    // The first run is only a Madison with no user, no stored key and no key in the settings. A key that Madison cannot
    // read (`unreadable`) is still a key, and a user of an older install is still an owner: neither may be taken over.
    if (installOwner.state !== 'known' && (installOwner.state === 'unreadable' || source !== 'none' || (await hasUser()))) {
      // The data is of another company folder (its stored key has another workspace id): say that, and not "put the key in
      // .env", which would let the person in to a Madison that shows none of the data.
      const other = source === 'none' ? await zernioKeyOfOtherWorkspace(dbOf) : null;
      if (other) {
        // Before the sign-in nobody reads an id of a workspace: the log has both.
        logger.error(`login: the data has the workspace id "${other}", the company folder "${activeWorkspaceId()}"`);
        throw refuse('FORBIDDEN', OTHER_COMPANY_FOLDER);
      }
      throw refuse('FORBIDDEN', NO_KEY_ON_FILE);
    }
    const gotInLast = source === 'login' && ownersKey !== null && timingSafeEqual(digestOf(typed), ownersKey);
    if (limit.isFull() && !gotInLast) throw refuse('TOO_MANY_REQUESTS', TOO_MANY_TRIES);
    if (source === 'login') {
      await checkOwnersKey(typed, installOwner, wrongKey);
      ownersKey = digestOf(typed);
      return seen;
    }
    try {
      await switchToKey(db, { key: typed }, { canStore, settings: process.env, seen, signsIn: true });
    } catch (error) {
      // Zernio takes this one: it is no wrong key, and nobody's guess.
      if (isKeyWithoutAccounts(error)) throw refuse('FORBIDDEN', NOT_A_FULL_KEY);
      // A refusal of the key, or of Zernio's answer, in a text that never has the key.
      if (error instanceof ApiError && error.status === 400) throw wrongKey();
      if (error instanceof ApiError && error.status === 403) {
        limit.add();
        throw refuse('FORBIDDEN', CODE_OF_REFUSAL[error.details?.reason as KeyRefusal] ?? NOT_OWNER_ACCOUNT);
      }
      throw refuse(
        'SERVICE_UNAVAILABLE',
        KEY_NOT_CHECKED,
        error instanceof ApiError ? error.message : signInErrorMessage(KEY_NOT_CHECKED)!,
      );
    }
    return lookAtInstall(db);
  }

  /** The stored key, which was compared with the owner when it was stored (`switchToKey`). No answer of Zernio is no refusal. */
  async function checkStoredKey(typed: string): Promise<void> {
    if ((await readInstallOwner(db, activeWorkspaceId(), process.env)).state !== 'known') return;
    if ((await readTypedKey(zernioSite(process.env), typed)) === 'no-key') throw no(KEY_ENDED);
  }

  /** Whose this key is, as Zernio says it, for an install that knows its owner. No answer is a no, and each no counts as a try. */
  async function askAboutKey(typed: string, wrongKey: () => APIError): Promise<TypedKey> {
    // A character that no header can hold is in no key.
    if (!/^[\x21-\x7e]{16,500}$/.test(typed)) throw wrongKey();
    const key = await readTypedKey(zernioSite(process.env), typed);
    if (key === 'no-key') throw wrongKey();
    if (key !== 'unknown') return key;
    limit.add();
    throw refuse('SERVICE_UNAVAILABLE', KEY_NOT_CHECKED);
  }
  const no = (code: string) => {
    limit.add();
    return refuse('FORBIDDEN', code);
  };

  /**
   * The login stays what the install uses: the key only proves who types it. The session can do all that the login can, so the key must be
   * able to do everything too, in the same Zernio workspace.
   */
  async function checkOwnersKey(typed: string, installOwner: InstallOwner, wrongKey: () => APIError): Promise<void> {
    if (installOwner.state !== 'known') throw refuse('FORBIDDEN', OWNER_NOT_KNOWN);
    const key = await askAboutKey(typed, wrongKey);
    if (key.zernioUserId !== installOwner.zernioUserId) throw no(NOT_OWNER_ACCOUNT);
    const login = await readZernioLoginStatus(db, activeWorkspaceId(), process.env);
    if (login.zernioWorkspaceId !== key.zernioWorkspaceId) throw no(OTHER_ZERNIO_WORKSPACE);
    if (!key.full) throw no(NOT_A_FULL_KEY);
  }

  /**
   * The key of the settings is what the install uses, so the session can do no more than the key. It only must be the owner's. With
   * `ZERNIO_RULES_API_KEY` alone the install can use a login all the same: then the key must be able to do what the login can.
   */
  async function checkSettingsKey(typed: string, wrongKey: () => APIError): Promise<void> {
    // An owner that this MADISON_SECRET_KEY cannot read is no obstacle: the key of the settings is the way back in then.
    const installOwner = await readInstallOwner(db, activeWorkspaceId(), process.env);
    if (installOwner.state !== 'known') return;
    if ((await loadZernioKey(dbOf)).source === 'login') return checkOwnersKey(typed, installOwner, wrongKey);
    if ((await askAboutKey(typed, wrongKey)).zernioUserId !== installOwner.zernioUserId) throw no(SETTINGS_KEY_NOT_OWNER);
  }

  return {
    id: 'madison-local',
    // Before every /api/auth route, not only the sign-in.
    onRequest: async (request) => {
      const refusal = await localRefusal(request.headers);
      if (refusal) return { response: Response.json({ code: refusal, message: signInErrorMessage(refusal) }, { status: 403 }) };
    },
    endpoints: {
      signInLocal: createAuthEndpoint('/sign-in/local', { method: 'POST', body: z.object({ key: z.string().max(1000) }) }, async (ctx) => {
        const typed = ctx.body.key.trim();
        /** A wrong key: counted, or refused as "too many" when the count is full. */
        const wrongKey = (code = WRONG_KEY) => {
          if (limit.isFull()) return refuse('TOO_MANY_REQUESTS', TOO_MANY_TRIES);
          limit.add();
          return refuse('FORBIDDEN', code);
        };
        const { owner, created, after } = await alone(async () => {
          const seen = await lookAtInstall(db);
          const onFile = signInKeyOfSettings() ?? (await readTypedZernioKey(dbOf)) ?? undefined;
          // The install that this key was checked against: `openSession` sees what changed since.
          let after = seen;
          if (onFile === undefined) after = await takeKey(typed, seen, wrongKey);
          else if (!typed || !sameKey(typed, onFile)) throw wrongKey(signInKeyOfSettings() ? NOT_THE_KEY_IN_ENV : NOT_THE_KEY_ON_FILE);
          else if (signInKeyOfSettings()) {
            await checkSettingsKey(typed, wrongKey);
            // scripts/new-owner ran meanwhile, or somebody connected.
            if (!(await endTakeover(db, seen))) throw refuse('SERVICE_UNAVAILABLE', LOCAL_SIGN_IN_FAILED);
            after = await lookAtInstall(db);
          } else await checkStoredKey(typed);
          // As in `finish` of local-zernio-login.ts: the old owner has no session any more.
          if (seen.takeover) await endOtherSessions(null);
          return { ...(await ownerOf(ctx, db, () => lookupOwnerProfile(typed))), after };
        });
        // At every later sign-in too, outside `alone` (it can take a few seconds): a person renamed at Zernio shows up as they are now.
        if (!created) await refreshOwnerName(db, typed, { timeoutMs: SIGN_IN_NAME_TIMEOUT_MS });
        await openSession(ctx, db, owner.id, after);
        return ctx.json({ signedIn: true });
      }),
      ...zernioLoginEndpoints({
        db,
        alone,
        // A key that this MADISON_SECRET_KEY does not open is still a key, and data of another company folder is still data.
        usedBefore: async () =>
          (await hasUser()) || (await loadZernioKey(dbOf)).source !== 'none' || (await zernioKeyOfOtherWorkspace(dbOf)) !== null,
        ownerOf: async (ctx, { name, picture }) => {
          const profile = { name: shortName(name?.trim() ?? '') || null, image: safeImageUrl(picture) };
          const { owner, created } = await ownerOf(ctx, db, async () => profile);
          if (!created) await saveOwnerProfile(db, profile);
          return owner;
        },
        openSession: (ctx, userId, seen) => openSession(ctx, db, userId, seen),
        endOtherSessions,
      }),
    },
  } satisfies BetterAuthPlugin;
}

/** Local sign-in (`MADISON_AUTH=local`): one owner, on their own computer, who types the Zernio API key. */
export function createLocalAuth(config: LocalAuthConfig, db: Database) {
  return betterAuth({
    ...sharedAuthOptions({ secret: config.secret, db, allowed: ownerOnly }),
    // The page may be open at localhost or 127.0.0.1, whichever of them Next puts in the request's URL.
    trustedOrigins: (request) => {
      const host = request?.headers.get('host');
      return host && isLoopbackHost(host) ? [`http://${host}`] : [];
    },
    // Plain http on loopback: a Secure cookie would not come back in every browser.
    advanced: { useSecureCookies: false },
    // better-auth's limit (3 sign-ins in 10 seconds per address, in production) would also stop the right key, and a program on this
    // computer can send the address of the owner's browser. The only limit is the one of wrong keys (`wrongKeyLimit`).
    rateLimit: { enabled: false },
    plugins: [localSignIn(db), nextCookies()],
  });
}
