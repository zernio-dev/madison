import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';

import { withWorkspace } from '../../db/client';
import { madisonAudit, madisonWorkspaces } from '../../db/schema/madison-tenancy';
import { isWorkspaceDeleted } from '../../db/workspace-deleted';
import { type MembersDb, MembersError, roleOf } from '../members/members';
import { deleteSecret, findSecret } from '../repositories/secrets.repository';
import { readWorkspaceKey } from '../secrets/workspace-key';
import type { MadisonDb } from '../types';
import { type OAuthDeps, revokeZernioToken, type ZernioTokens } from './client';
import {
  type ConnectIntent,
  type ConnectOutcome,
  connectZernioLogin,
  disconnectZernioLogin,
  endUnusedLogin,
  newZernioLogin,
} from './connect';
import { hostedClientOf, hostedZernioClient } from './hosted-client';
import { readZernioTokenOwner, type ZernioIdentity } from './identity';
import { type GivenWorkspace, givenWorkspace, inUse, keepsWorkspace, mayTakeWorkspace, readZernioUse } from './keep-workspace';
import { readKeyWorkspace, readKnownWorkspace } from './known-workspace';
import type { LockingDb } from './lock';
import { readZernioLogin, ZERNIO_LOGIN_NAME } from './login';
import { workspaceLoginTransaction } from './workspace-credential';

const KEY = 'zernio-api-key';

type Settings = Record<string, string | undefined>;
type Deps = Pick<OAuthDeps, 'fetch'>;

/** The workspace at Zernio that this one is connected to, where a sign-up can look it up (`teamHasAnotherWorkspace`). */
const nameZernioWorkspace = async (db: LockingDb, workspaceId: string, zernioWorkspaceId: string | null): Promise<void> => {
  await db.update(madisonWorkspaces).set({ zernioWorkspaceId }).where(eq(madisonWorkspaces.id, workspaceId));
};

/**
 * Whether a person disconnected this workspace: the last line about its login, or the last one about its API key, says that it was
 * removed. Each by itself: a key that was saved after the login was disconnected does not ask for that login again.
 */
async function wasDisconnected(db: LockingDb, workspaceId: string): Promise<boolean> {
  const a = madisonAudit;
  for (const name of [ZERNIO_LOGIN_NAME, KEY]) {
    const [last] = await db
      .select({ action: a.action })
      .from(a)
      .where(and(eq(a.workspaceId, workspaceId), inArray(a.action, ['key.changed', 'key.removed']), sql`${a.detail} ->> 'name' = ${name}`))
      .orderBy(desc(a.createdAt))
      .limit(1);
    if (last?.action === 'key.removed') return true;
  }
  return false;
}

/**
 * Whether nothing ever connected this workspace to Zernio: no login and no API key now, and no line of one in the audit log, which only
 * the delete of the workspace takes away. A workspace that a person disconnected is not one of these.
 */
export function neverConnected(workspaceId: string, settings: Settings): Promise<boolean> {
  const names = [ZERNIO_LOGIN_NAME, KEY];
  const a = madisonAudit;
  return withWorkspace(
    workspaceId,
    async (db) => {
      for (const name of names) if (await findSecret(db, { workspaceId, name })) return false;
      const lines = await db
        .select({ id: a.id })
        .from(a)
        .where(
          and(
            eq(a.workspaceId, workspaceId),
            inArray(a.action, ['key.changed', 'key.removed']),
            inArray(sql`${a.detail} ->> 'name'`, names),
          ),
        )
        .limit(1);
      return lines.length === 0;
    },
    settings,
  );
}

/** Ends a login that nobody keeps: a sign-in that was refused, or of a person who does not own a workspace. */
export async function endZernioTokens(tokens: ZernioTokens, settings: Settings, deps: Deps = {}): Promise<void> {
  const client = hostedZernioClient(settings);
  if (client) await revokeZernioToken(client, tokens.refreshToken, deps);
}

/**
 * Gives a hosted workspace the login of its owner. The caller has checked the person, and their role is read again where the login is
 * stored: a person who is no owner any more gets `MembersError` `not-owner`. After this call no login is left at Zernio that nobody
 * keeps, but for one whose row cannot be read after an error (`connectZernioLogin`), or whose end Zernio did not confirm.
 */
export async function connectHostedLogin(options: {
  workspaceId: string;
  userId: string;
  tokens: ZernioTokens;
  identity: ZernioIdentity;
  intent: ConnectIntent;
  settings: Settings;
  fetch?: OAuthDeps['fetch'];
}): Promise<ConnectOutcome> {
  const { workspaceId, userId, tokens, identity, intent, settings, fetch } = options;
  const client = hostedZernioClient(settings);
  if (!client) throw new Error('This Madison has no Zernio client');
  const login = newZernioLogin({ clientId: client.clientId, tokens, identity, connectedBy: userId });
  const install = {
    workspaceId,
    settings,
    fetch,
    transaction: workspaceLoginTransaction(workspaceId, settings),
    clientOf: hostedClientOf(settings),
  };
  let input: Parameters<typeof connectZernioLogin>[0];
  try {
    const own = { token: tokens.accessToken, zernioWorkspaceId: identity.workspace?.id ?? null };
    const given = await givenOf(readsOf(workspaceId, settings), workspaceId, own, settings, { fetch });
    input = {
      ...install,
      intent,
      login,
      replaceableKey: await keyOfSame(workspaceId, identity, settings, { fetch }),
      mayTake: async (db) => {
        if ((await roleOf(db as unknown as MembersDb, workspaceId, userId)) !== 'owner') throw new MembersError('not-owner');
        return mayTakeWorkspace(db, workspaceId, given, settings);
      },
      wasDisconnected: (db) => wasDisconnected(db, workspaceId),
      onStored: (db) => nameZernioWorkspace(db, workspaceId, identity.workspace?.id ?? null),
    };
  } catch (error) {
    // Of a workspace that is gone, no present login can end with it.
    if (isWorkspaceDeleted(error)) await endZernioTokens(tokens, settings, { fetch });
    else await endUnusedLogin(install, login);
    throw error;
  }
  // From here connectZernioLogin ends the login that is not used.
  return connectZernioLogin(input);
}

/** Runs the reads of one look at the workspace's rows. No call to Zernio is inside. */
type Read = <T>(run: (db: MadisonDb) => Promise<T>) => Promise<T>;
const readsOf =
  (workspaceId: string, settings: Settings): Read =>
  (run) =>
    withWorkspace(workspaceId, (db) => run(db), settings);

/** The stored API key of the workspace, sealed and open, with whose it is at Zernio. Null without one, or when Zernio does not say it now. */
async function keyOnFile(read: Read, workspaceId: string, settings: Settings, deps: Deps) {
  // The row first: a key that is saved between the two reads is then not the one that is given back.
  const [row, key] = await read(
    async (db) =>
      [await findSecret(db, { workspaceId, name: KEY }), await readWorkspaceKey(db, workspaceId, KEY, settings, () => undefined)] as const,
  );
  if (!row || key === null) return null;
  const owner = await readZernioTokenOwner(settings.ZERNIO_URL || 'https://zernio.com', key, deps);
  return owner && { sealed: row.sealed, token: key, zernioWorkspaceId: owner.workspace?.id ?? null };
}

/** The workspace's sealed API key, when it is of the Zernio workspace that this login is of. Null too when Zernio does not name it now. */
async function keyOfSame(workspaceId: string, identity: ZernioIdentity, settings: Settings, deps: Deps): Promise<string | null> {
  if (!identity.workspace) return null;
  const key = await keyOnFile(readsOf(workspaceId, settings), workspaceId, settings, deps);
  return key?.zernioWorkspaceId === identity.workspace.id ? key.sealed : null;
}

/**
 * Before a person removes the API key: whose it is, when Madison's own rows do not say it, because nobody can ask the key after that.
 * Null when they do say it, or when Zernio does not answer: the key can always be removed.
 */
export async function askKeyThatGoes(
  db: MadisonDb,
  workspaceId: string,
  settings: Settings,
  deps: Deps,
): Promise<{ sealed: string; zernioWorkspaceId: string | null } | null> {
  if ((await readZernioLogin(db, workspaceId, settings)).state !== 'none') return null;
  if (await readKnownWorkspace(db, workspaceId, settings)) return null;
  return keyOnFile((run) => run(db), workspaceId, settings, deps);
}

/** Which Zernio workspace a login or a key is of, for the check under the lock. */
export async function givenOf(
  read: Read,
  workspaceId: string,
  own: { token: string; zernioWorkspaceId: string | null },
  settings: Settings,
  deps: Deps,
): Promise<GivenWorkspace> {
  const now = await read(async (db) => ({
    use: await readZernioUse(db, workspaceId, settings),
    known: await readKnownWorkspace(db, workspaceId, settings),
    hasLogin: (await readZernioLogin(db, workspaceId, settings)).state !== 'none',
  }));
  // A key that was saved before the audit log named its workspace is asked itself. It is not in use beside a login.
  const asksKey = now.known === null && !now.hasLogin && inUse(now.use);
  const ofKeyOnFile = asksKey ? ((await keyOnFile(read, workspaceId, settings, deps))?.zernioWorkspaceId ?? null) : null;
  return { ...(await givenWorkspace({ use: now.use, known: now.known ?? ofKeyOnFile }, own, settings, deps)), ofKeyOnFile };
}

/**
 * Takes the login off the workspace, and ends it at Zernio. The workspace then works with its API key, if it has one. A key that is not
 * of the Zernio workspace that this Madison is in use with goes too (keep-workspace.ts): it would take over without a word.
 */
export async function disconnectHostedLogin(
  { workspaceId, userId, settings }: { workspaceId: string; userId: string; settings: Settings },
  deps: Deps = {},
): ReturnType<typeof disconnectZernioLogin> {
  // No clear answer about the key does not hold back the disconnect: the audit log says then whose it is, or it goes too.
  const read = readsOf(workspaceId, settings);
  const key = await keyOnFile(read, workspaceId, settings, deps).catch(() => null);
  const given = key && (await givenOf(read, workspaceId, key, settings, deps).catch(() => null));
  return disconnectZernioLogin({
    workspaceId,
    settings,
    actorUserId: userId,
    transaction: workspaceLoginTransaction(workspaceId, settings),
    clientOf: hostedClientOf(settings),
    onRemoved: async (db, known) => {
      await nameZernioWorkspace(db, workspaceId, null);
      const row = await findSecret(db, { workspaceId, name: KEY });
      if (!row) return;
      const own =
        key && given && row.sealed === key.sealed ? given : { zernioWorkspaceId: await readKeyWorkspace(db, workspaceId), reached: [] };
      // Against the workspace of the login that goes, and not the one that the key itself was saved with.
      if (!keepsWorkspace(await readZernioUse(db, workspaceId, settings), known, own))
        await deleteSecret(db, { workspaceId, name: KEY, actorUserId: userId });
    },
    fetch: deps.fetch,
  });
}

/**
 * For the transaction that removes a workspace with all its rows: reads its login there, and gives what ends it at Zernio, to call
 * after the commit. It takes no lock of the login: that transaction holds the workspace's row, which every write of a login needs.
 */
export async function readLoginToEnd(
  db: MadisonDb,
  workspaceId: string,
  settings: Settings,
  { fetch }: Deps = {},
): Promise<() => Promise<boolean>> {
  const stored = await readZernioLogin(db, workspaceId, settings);
  if (stored.state === 'none') return async () => true;
  if (!('login' in stored)) return async () => false;
  const { clientId, refreshToken } = stored.login;
  const client = hostedClientOf(settings)(clientId);
  return async () => client !== null && (await revokeZernioToken(client, refreshToken, { fetch }));
}

/**
 * Whether another Madison workspace is connected to the same Zernio workspace as this one. Only for a workspace whose own login proved
 * that Zernio workspace, and it says nothing of the other one: no name and no person.
 */
export async function teamHasAnotherWorkspace(db: MadisonDb, workspaceId: string): Promise<boolean> {
  const w = madisonWorkspaces;
  const [own] = await db.select({ zernio: w.zernioWorkspaceId }).from(w).where(eq(w.id, workspaceId)).limit(1);
  if (!own?.zernio) return false;
  const [other] = await db
    .select({ id: w.id })
    .from(w)
    .where(and(eq(w.zernioWorkspaceId, own.zernio), ne(w.id, workspaceId), ne(w.status, 'deleting')))
    .limit(1);
  return other !== undefined;
}
