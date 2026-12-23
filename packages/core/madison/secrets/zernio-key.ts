import { envZernioKey, noteZernioKeyChange, setStoredZernioKey, zernioKeyChanges } from '../../zernio-api/client';
import { activeWorkspaceId } from '../active-workspace';
import { cloudMode } from '../install-mode';
import { workspaceContext } from '../workspace-context';
import { deleteSecret, findSecret, findSecretElsewhere, OWNER_OPEN, putSecret } from '../repositories/secrets.repository';
import { readInstallOwner, waitsForNewOwner } from '../zernio-login/install-owner';
import type { ZernioKeyStatus } from '../setup/contract';
import type { MadisonDb } from '../types';
import { freshInstallToken, loginTransaction } from '../zernio-login/install-token';
import { readKnownWorkspace } from '../zernio-login/known-workspace';
import { takeLoginLock } from '../zernio-login/lock';
import { readZernioLoginStatus } from '../zernio-login/login';
import { seal, sealKeys, SealError, type SealKeys, unseal } from './seal';

type Env = Record<string, string | undefined>;

const NAME = 'zernio-api-key';
/** The key's row: one per workspace. Its seal names the workspace too, so a sealed key copied to another workspace does not open. */
const rowOf = (workspaceId: string = activeWorkspaceId()) => ({ workspaceId, name: NAME });
const purposeOf = (workspaceId: string) => `${workspaceId}/${NAME}`;

/** A wrong secret is like none: the page says so, and the app works on. */
function keysOf(env: Env): SealKeys | null {
  try {
    return sealKeys(env);
  } catch (error) {
    if (error instanceof SealError) return null;
    throw error;
  }
}

type Stored = { status: ZernioKeyStatus; key: string | null };

async function read(db: () => MadisonDb, env: Env, workspaceId: string = activeWorkspaceId()): Promise<Stored> {
  const keys = keysOf(env);
  const canStore = keys !== null;
  // Nothing stored is read then, and a database without the table is no problem: a hosted install. (In cloud mode the
  // settings have no key: envZernioKey says none.)
  if (envZernioKey(env)) return { status: { source: 'env', last4: null, canStore }, key: null };
  if (!keys) return { status: { source: 'none', last4: null, canStore }, key: null };
  const row = await findSecret(db(), rowOf(workspaceId));
  if (!row) return { status: { source: 'none', last4: null, canStore }, key: null };
  try {
    return {
      status: { source: 'stored', last4: row.last4, canStore },
      key: unseal(row.sealed, { keys, purpose: purposeOf(workspaceId) }),
    };
  } catch (error) {
    if (!(error instanceof SealError)) throw error;
    return { status: { source: 'unreadable', last4: row.last4, canStore }, key: null };
  }
}

/**
 * What a self-hosted Madison calls Zernio with: the key of the settings, else the token of the owner's Zernio login (renewed when it is
 * about to end), else the key that they typed. An install uses a login or a typed key, never both. A login that ended gives nothing:
 * an older key does not come back in its place.
 */
async function readCurrent(db: () => MadisonDb, env: Env): Promise<Stored> {
  const current = await readInUse(db, env);
  // Neither a key nor a login helps then: nobody can compare the person with the owner.
  if (current.status.source === 'unreadable' && !cloudMode(env) && !cloudMode()) {
    const owner = await readInstallOwner(db(), activeWorkspaceId(), env);
    if (owner.state === 'unreadable') return { ...current, status: { ...current.status, needsOldSecret: true } };
  }
  // The second key of the settings signs the owner in, so a Zernio login has no place there (`takesZernioLogin`).
  return env.ZERNIO_RULES_API_KEY?.trim() && !cloudMode(env) ? { ...current, status: { ...current.status, noLogin: true } } : current;
}

async function readInUse(db: () => MadisonDb, env: Env): Promise<Stored> {
  // A hosted workspace gets its key in withMadisonWorkspace, and has no login of an install.
  if (cloudMode(env) || cloudMode() || envZernioKey(env) || !keysOf(env)) return read(db, env);
  const login = await freshInstallToken(db(), activeWorkspaceId(), env);
  if (login.kind === 'none') return read(db, env);
  // No token now: Zernio does not answer, or this MADISON_SECRET_KEY does not open the login.
  const closed = login.kind === 'unavailable' && (await readZernioLoginStatus(db(), activeWorkspaceId(), env)).state === 'unreadable';
  const source = closed ? 'unreadable' : login.kind === 'reconnect' ? 'reconnect' : 'login';
  return { status: { source, last4: null, canStore: true }, key: login.kind === 'token' ? login.token : null };
}

/** The stored key's state, with no more of it than its last 4 characters: for the Settings page of a hosted workspace. */
export const readZernioKeyStatus = async (db: () => MadisonDb, env: Env = process.env): Promise<ZernioKeyStatus> =>
  (await read(db, env)).status;

/** Reads the stored key into this process: from then on `zernioApiKey()` gives it when the settings have none. */
export async function loadZernioKey(db: () => MadisonDb, env: Env = process.env): Promise<ZernioKeyStatus> {
  const before = zernioKeyChanges();
  const { status, key } = await readCurrent(db, env);
  // In cloud mode the key is the workspace's (withMadisonWorkspace holds it); the process holds none.
  const context = workspaceContext();
  if (context) {
    // A Zernio login comes before the key (zernio-login/workspace-credential.ts).
    if (!context.zernioLogin) context.zernioKey = key;
    return status;
  }
  // A person changed the key while this was read: that one is newer.
  if (before === zernioKeyChanges()) setStoredZernioKey(key);
  return status;
}

/**
 * The present key or token, for the agent service, which has no database. Null when there is none, or when the settings have a key.
 * Not to compare a typed key with: the token of a login is no key (`readTypedZernioKey`).
 */
export const readStoredZernioKey = async (db: () => MadisonDb, env: Env = process.env): Promise<string | null> =>
  (await readCurrent(db, env)).key;

/** The key that the owner typed in the page, and never the token of a login: what a sign-in with a key compares with. */
export const readTypedZernioKey = async (db: () => MadisonDb, env: Env = process.env): Promise<string | null> => (await read(db, env)).key;

/**
 * The workspace id of a stored key, or of a known owner (install-owner.ts), of another company folder, when this one has none: the database is of a Madison whose
 * madison.yaml had another workspace.id (an earlier install, kept with its .env but with a new company folder). Null otherwise.
 */
export async function zernioKeyOfOtherWorkspace(db: () => MadisonDb): Promise<string | null> {
  // An install that waits for a new owner had one of these rows, and says so in their place.
  if (await waitsForNewOwner(db())) return null;
  const rows = [rowOf(), ...['zernio-owner', OWNER_OPEN].map((name) => ({ ...rowOf(), name }))];
  for (const row of rows) if (await findSecret(db(), row)) return null;
  for (const row of rows) {
    const other = await findSecretElsewhere(db(), row);
    if (other) return other;
  }
  return null;
}

/**
 * Writes the key's row and nothing else: a caller in a transaction tells the process after the commit. `zernioWorkspaceId`: the Zernio
 * workspace of the key, for the audit row, where `readKnownWorkspace` finds it after a disconnect.
 */
export async function putTypedZernioKey(db: MadisonDb, key: string, env: Env, zernioWorkspaceId: string | null = null): Promise<void> {
  const keys = sealKeys(env);
  if (!keys) throw new SealError('MADISON_SECRET_KEY is not set');
  const row = rowOf();
  const sealed = seal(key, { keys, purpose: purposeOf(row.workspaceId) });
  await putSecret(db, { ...row, sealed, last4: key.slice(-4), about: { zernioWorkspaceId } });
}
/** Removes the key's row and nothing else, as `putTypedZernioKey`. */
export const deleteTypedZernioKey = (db: MadisonDb): Promise<void> => deleteSecret(db, rowOf());

export async function storeZernioKey(
  db: MadisonDb,
  key: string,
  env: Env = process.env,
  zernioWorkspaceId: string | null = null,
): Promise<void> {
  await putTypedZernioKey(db, key, env, zernioWorkspaceId);
  // In cloud mode the key is the workspace's, for the rest of its scope; the process holds none.
  const context = workspaceContext();
  if (context) {
    if (!context.zernioLogin) context.zernioKey = key;
    return;
  }
  noteZernioKeyChange();
  setStoredZernioKey(key);
}

/**
 * Removes the stored key. For a hosted workspace: there people sign in with their own account, so the workspace can
 * be without a key. A self-hosted Madison has no route to it: there the key is how the owner signs in.
 * `asked`: whose the key is, as Zernio said it (`askKeyThatGoes`). It counts for that key only, and not for one that was saved since.
 */
export async function removeZernioKey(
  db: MadisonDb,
  env: Env = process.env,
  asked: { sealed: string; zernioWorkspaceId: string | null } | null = null,
): Promise<void> {
  const row = rowOf();
  await loginTransaction(db)(async (tx) => {
    // A key that is saved meanwhile waits for the lock, so the row that goes is the one that was looked at.
    await takeLoginLock(tx, row.workspaceId);
    // What a later login is compared with. With a login beside it, the login says it.
    const known = await readKnownWorkspace(tx, row.workspaceId, env);
    const isAsked = asked !== null && (await findSecret(tx, row))?.sealed === asked.sealed;
    const zernioWorkspaceId = known ?? (isAsked ? asked.zernioWorkspaceId : null);
    await deleteSecret(tx, { ...row, about: { zernioWorkspaceId } });
  });
  const context = workspaceContext();
  if (context) {
    if (!context.zernioLogin) context.zernioKey = null;
    return;
  }
  noteZernioKeyChange();
  setStoredZernioKey(null);
}
