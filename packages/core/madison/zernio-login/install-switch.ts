import { randomUUID } from 'node:crypto';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import { envZernioKey, noteZernioKeyChange, setStoredZernioKey } from '../../zernio-api/client';
import { activeWorkspaceId } from '../active-workspace';
import { deleteTypedZernioKey, loadZernioKey, putTypedZernioKey, readTypedZernioKey } from '../secrets/zernio-key';
import { tellAgentZernioKeyChanged } from '../services/agent-client';
import { changeZernioKey, checkZernioKey, isKeyWithoutAccounts } from '../setup/change-zernio-key';
import type { MadisonDb } from '../types';
import { revokeZernioToken, type ZernioTokens } from './client';
import { type ConnectOutcome, connectZernioLogin, endUnusedLogin, newZernioLogin } from './connect';
import { readZernioTokenOwner, type ZernioIdentity, zernioRefusesToken } from './identity';
import { readTypedKey } from './install-key';
import { claimInstall, type InstallLook, lookAtInstall, newOwnerCame, readInstallOwner, sameInstall } from './install-owner';
import type { Settings } from './install-rows';
import { freshInstallToken, installClientOf, loginTransaction, zernioSite } from './install-token';
import { type GivenWorkspace, givenWorkspace, inUse, keepsWorkspace, readZernioUse } from './keep-workspace';
import { readKnownWorkspace, wasEverConnected } from './known-workspace';
import { takeInstallLock } from './lock';
import { mayWrite, readZernioLogin, readZernioLoginStatus, removeZernioLogin, type ZernioLogin, type ZernioLoginStatus } from './login';
import { type InstallState, type KeyOnFile, mayConnect, type NewCredential, type ZernioPerson } from './may-connect';

/**
 * What a self-hosted install calls Zernio with: the owner's login or a key that they typed, never both. The two switches are here.
 * Each one stores the new credential and removes the old one in one transaction, under the lock of the login: no check of the ads runs
 * without a credential in between, and of two switches at the same moment one counts. The other one is refused.
 */

/** Whose the typed key on file is. */
async function keyOnFile(db: MadisonDb, settings: Settings): Promise<KeyOnFile> {
  const key = await readTypedZernioKey(() => db, settings);
  if (!key) return { state: 'none' };
  const person = await readZernioTokenOwner(zernioSite(settings), key);
  if (person) return { state: 'known', zernioUserId: person.userId, zernioWorkspaceId: person.workspace?.id ?? null };
  try {
    await checkZernioKey(key, settings);
  } catch (error) {
    // 400 is a clear no of Zernio to this key; anything else says nothing about it. A key that may not read accounts is one it takes.
    if (error instanceof ApiError && error.status === 400 && !isKeyWithoutAccounts(error)) return { state: 'refused' };
  }
  return { state: 'unknown' };
}

/** What `mayConnect` and `maySignIn` decide on. `used`: a user or a stored key of any kind is there. */
export async function readInstallState(
  db: MadisonDb,
  settings: Settings,
  { signedIn, used }: { signedIn: boolean; used: boolean },
): Promise<InstallState> {
  const workspaceId = activeWorkspaceId();
  const [owner, key, login] = [
    await readInstallOwner(db, workspaceId, settings),
    await keyOnFile(db, settings),
    await readZernioLoginStatus(db, workspaceId, settings),
  ];
  return { owner, key, ...(await readTie(db, key, settings)), signedIn, used: used || login.state !== 'none' };
}

/** What ties the install to a Zernio workspace. */
type Tie = Pick<InstallState, 'use' | 'known' | 'everConnected'>;

async function readTie(db: MadisonDb, key: KeyOnFile, settings: Settings): Promise<Tie> {
  const workspaceId = activeWorkspaceId();
  const use = await readZernioUse(db, workspaceId, settings);
  return {
    use,
    known: await knownOf(db, key, settings),
    // A key in the settings can have made rules before anybody logged in.
    everConnected: key.state !== 'none' || use.rules.length > 0 || (await wasEverConnected(db, workspaceId)),
  };
}

/** The Zernio workspace that the install works with. A key that was saved before the audit log named its workspace is asked itself. */
async function knownOf(db: MadisonDb, key: KeyOnFile, settings: Settings): Promise<string | null> {
  const known = await readKnownWorkspace(db, activeWorkspaceId(), settings);
  return known ?? (key.state === 'known' ? key.zernioWorkspaceId : null);
}

/** Who gives this login or key, with what `mayConnect` compares. It throws when Zernio gives no clear answer. */
export async function newCredential(
  { use, known, everConnected }: Tie,
  { token, ...person }: ZernioPerson & { token: string },
  settings: Settings,
): Promise<NewCredential> {
  if (!everConnected) return { ...person, reached: [] };
  return { ...person, ...(await givenWorkspace({ use, known }, { token, zernioWorkspaceId: person.zernioWorkspaceId }, settings)) };
}

/**
 * The web app, the scheduler and the agent service take the new credential now, and not at their next look. The switch is made
 * already, so nothing here makes it fail: the caller would end the login that is in use now.
 */
async function tellEverybody(db: MadisonDb, settings: Settings): Promise<void> {
  noteZernioKeyChange();
  await loadZernioKey(() => db, settings).catch(() =>
    logger.warn('[madison/setup] the new Zernio login is stored, and is read at the next look'),
  );
  await tellAgentZernioKeyChanged().catch(() => false);
}

/**
 * Whether the install would lose the right to change ads: this login is read only, and a typed key or a login with that right is in
 * use, and Zernio still takes it. The caller asks before it writes down an owner: a login that is not kept makes nobody the owner.
 */
export async function wouldLoseWrites(db: MadisonDb, tokens: Pick<ZernioTokens, 'scope'>, settings: Settings): Promise<boolean> {
  if (mayWrite(tokens)) return false;
  const site = zernioSite(settings);
  const key = await readTypedZernioKey(() => db, settings);
  if (key) return !(await zernioRefusesToken(site, key));
  const inUse = await readZernioLoginStatus(db, activeWorkspaceId(), settings);
  if (inUse.state !== 'connected' || !inUse.mayWrite || mayHaveEnded(inUse)) return false;
  const now = await freshInstallToken(db, activeWorkspaceId(), settings);
  // Zernio gives no token now: the login may work again in a moment.
  return now.kind === 'token' ? !(await zernioRefusesToken(site, now.token)) : now.kind === 'unavailable';
}

/**
 * Writes down who owns the install, before a login of theirs is stored: a store that fails leaves an install that they can try again.
 * Gives the look at the install after that, or null when something changed since `seen`.
 */
export const claimSeenInstall = (
  db: MadisonDb,
  { zernioUserId, seen }: { zernioUserId: string; seen: InstallLook },
  settings: Settings,
): Promise<InstallLook | null> =>
  loginTransaction(db)(async (tx) => {
    const workspaceId = activeWorkspaceId();
    await takeInstallLock(tx, workspaceId);
    if (!(await sameInstall(tx, seen)) || !(await claimInstall(tx, { workspaceId, zernioUserId }, settings))) return null;
    return lookAtInstall(tx);
  });

/**
 * The person who signed in with the key of the settings is the new owner that the install waited for. False when something changed since
 * `seen`: they can have come before scripts/new-owner then.
 */
export const endTakeover = (db: MadisonDb, seen: InstallLook): Promise<boolean> =>
  loginTransaction(db)(async (tx) => {
    await takeInstallLock(tx, activeWorkspaceId());
    if (!(await sameInstall(tx, seen))) return false;
    if (seen.takeover) await newOwnerCame(tx);
    return true;
  });

/** Zernio ends a login that rests for so long. */
const REST_MS = 30 * 24 * 60 * 60_000;
/** A login that still reads `connected`, and that this install cannot renew any more. */
const mayHaveEnded = ({ failure, refreshedAt }: ZernioLoginStatus): boolean =>
  failure?.why === 'client' || (refreshedAt !== null && Date.now() - Date.parse(refreshedAt) > REST_MS);

/**
 * The install uses this login from now on, and the typed key goes. The caller asked `mayConnect` and `wouldLoseWrites`
 * before. `kept-may-write`: Zernio gave read only access, and what the install uses now may change ads, so it stays: the automations
 * would stop. Any answer but `stored`, and any error, has ended the given login: do not end it once more (`endToken`).
 */
export async function switchToLogin(
  db: MadisonDb,
  /** `seen`: what `claimSeenInstall` gave. */
  given: {
    clientId: string;
    tokens: ZernioTokens;
    identity: ZernioIdentity;
    connectedBy: string;
    seen: InstallLook;
    /** What `mayConnect` said yes to. */
    checked: Pick<InstallState, 'known' | 'everConnected'> & { credential: NewCredential };
  },
  settings: Settings,
): Promise<ConnectOutcome> {
  const login = newZernioLogin(given);
  const outcome = await connectZernioLogin({
    workspaceId: activeWorkspaceId(),
    transaction: loginTransaction(db),
    login,
    intent: 'connect',
    clientOf: installClientOf(settings),
    settings,
    // Again with the rows of now.
    mayTake: (tx) => keepsNow(tx, given.checked, given.checked.credential, settings),
    onStored: async (tx) => {
      // This person came before scripts/new-owner then, or before somebody else, and can be the old owner.
      if (!(await sameInstall(tx, given.seen))) throw new Error('The owner of this install changed');
      await deleteTypedZernioKey(tx);
      await newOwnerCame(tx);
    },
  });
  if (outcome === 'stored') await tellEverybody(db, settings);
  return outcome;
}

/** Ends a login that never went to `switchToLogin`: a refused person, or one who only signed in. Never the login in use with it. */
export const endToken = (
  db: MadisonDb,
  { clientId, tokens, zernioUserId }: { clientId: string; tokens: ZernioTokens; zernioUserId: string | null },
  settings: Settings,
): Promise<void> =>
  endUnusedLogin(
    { workspaceId: activeWorkspaceId(), transaction: loginTransaction(db), clientOf: installClientOf(settings), settings },
    { consent: randomUUID(), clientId, refreshToken: tokens.refreshToken, zernioUserId },
  );

/** Why a key is refused, in `details.reason` of the error: the sign-in page has its own words for each. */
export type KeyRefusal = 'not_owner' | 'other_workspace' | 'owner_not_known' | 'limited_key';

const refuse = (status: number, message: string, code: (typeof ErrorCodes)[keyof typeof ErrorCodes]) =>
  new ApiError({ code, status, message });
const refusePerson = (reason: KeyRefusal) =>
  new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: REFUSED[reason], details: { reason } });

const REFUSED: Record<KeyRefusal, string> = {
  not_owner: 'This key is of another Zernio account. Use a key of the account that owns this Madison',
  other_workspace: 'This key is of another Zernio workspace. Use a key of the workspace that this Madison works with',
  owner_not_known:
    'Madison cannot read what it saved: MADISON_SECRET_KEY is not the one of before. Put the old one back in .env, or put a Zernio API key there as ZERNIO_API_KEY. Then restart Madison (docker compose up -d in its folder)',
  limited_key: 'This key may not do everything. Use a key with read and write access to all of Zernio',
};

/** The rule of `mayConnect` about the workspace, under the lock: an ad account can be chosen, or another login stored, since the first look. */
async function keepsNow(
  tx: MadisonDb,
  { known, everConnected }: Pick<InstallState, 'known' | 'everConnected'>,
  given: GivenWorkspace,
  settings: Settings,
): Promise<boolean> {
  if (!everConnected) return true;
  const now = await readKnownWorkspace(tx, activeWorkspaceId(), settings);
  return keepsWorkspace(await readZernioUse(tx, activeWorkspaceId(), settings), now ?? known, given);
}

/**
 * The install uses this typed key from now on, and its Zernio login ends. On an install that knows its owner, it must be an API key of the
 * same Zernio user. On one that has an ad account or a rule, it must be of the same Zernio workspace. On any other install a key works
 * as before. `signsIn`: the key also opens a session, so it must be one that may do everything. `seen`: the first thing that the
 * request read. Gives the key as stored.
 */
export async function switchToKey(
  db: MadisonDb,
  input: unknown,
  { canStore, settings, seen, signsIn = false }: { canStore: boolean; settings: Settings; seen: InstallLook; signsIn?: boolean },
): Promise<string> {
  const workspaceId = activeWorkspaceId();
  const owner = await readInstallOwner(db, workspaceId, settings);
  const tie = await readTie(db, await keyOnFile(db, settings), settings);
  let before: ZernioLogin | null = null;
  let given: GivenWorkspace = { zernioWorkspaceId: null, reached: [] };

  const allow = async (key: string) => {
    const typed = await readTypedKey(zernioSite(settings), key);
    if (typeof typed === 'object') given = { zernioWorkspaceId: typed.zernioWorkspaceId, reached: [] };
    if (owner.state === 'none' && !(tie.everConnected && inUse(tie.use))) return;
    if (typed === 'unknown')
      throw refuse(502, 'Zernio did not say whose key this is, so it is not saved. Try again', ErrorCodes.TEMPORARILY_UNAVAILABLE);
    if (typed === 'no-key') throw refuse(400, 'This is not a Zernio API key', ErrorCodes.INVALID_FIELD_VALUE);
    const credential = await newCredential(tie, { ...typed, token: key }, settings).catch(() => {
      throw refuse(
        502,
        'Zernio did not say whether this key sees your ad accounts, so it is not saved. Try again',
        ErrorCodes.TEMPORARILY_UNAVAILABLE,
      );
    });
    given = credential;
    const verdict = mayConnect({ ...tie, owner, key: { state: 'none' }, signedIn: true, used: true }, credential);
    if (verdict !== 'allowed') throw refusePerson(verdict === 'other_workspace' || verdict === 'owner_not_known' ? verdict : 'not_owner');
    if (signsIn && !typed.full) throw refusePerson('limited_key');
  };
  const store = async (key: string) => {
    before = await loginTransaction(db)(async (tx) => {
      await takeInstallLock(tx, workspaceId);
      // Somebody connected, or scripts/new-owner ran, since the request came: this key was not compared with that owner.
      if (!(await sameInstall(tx, seen)))
        throw refuse(409, 'The Zernio connection changed meanwhile, so the key is not saved. Try again', ErrorCodes.INVALID_RESOURCE_STATE);
      if (!(await keepsNow(tx, tie, given, settings))) throw refusePerson('other_workspace');
      const stored = await readZernioLogin(tx, workspaceId, settings);
      await putTypedZernioKey(tx, key, settings, given.zernioWorkspaceId);
      if (stored.state !== 'none') await removeZernioLogin(tx, workspaceId);
      await newOwnerCame(tx);
      return 'login' in stored ? stored.login : null;
    });
    noteZernioKeyChange();
    setStoredZernioKey(key);
  };
  const key = await changeZernioKey(input, { canStore, env: settings, allow, store });
  const ended = before as ZernioLogin | null;
  if (ended) await revokeZernioToken(installClientOf(settings)(ended.clientId), ended.refreshToken);
  return key;
}

/** Whether a person can connect with a Zernio login here: no key in the settings, which would win over it. */
export const takesZernioLogin = (settings: Settings): boolean => !envZernioKey(settings) && !settings.ZERNIO_RULES_API_KEY?.trim();
