import { eq } from 'drizzle-orm';
import { beforeAll, expect, it } from 'vitest';

import { type Database, madisonSecrets, madisonWorkspaces } from '@madison/core/db';
import { connectZernioLogin, disconnectZernioLogin, newZernioLogin } from '@madison/core/madison/zernio-login/connect';
import { freshZernioToken } from '@madison/core/madison/zernio-login/fresh-token';
import { type LockingDb, type LoginTransaction, takeLoginLock } from '@madison/core/madison/zernio-login/lock';

import { createTestDatabase } from './sign-in-harness';

// The SQL of the Zernio login, on PGlite: one connection, so no lock ever waits here. The other tests have a made-up database (core, zernio-login.test.ts).

const WS = 'ws-a';
const settings = { MADISON_SECRET_KEY: 'ab'.repeat(32) };
let db: Database;
const transaction: LoginTransaction = (run) => db.transaction((tx) => run(tx as unknown as LockingDb));

beforeAll(async () => {
  db = await createTestDatabase();
  const now = new Date();
  await db.insert(madisonWorkspaces).values({ id: WS, name: 'A', slug: WS, createdAt: now, updatedAt: now });
});

it('locks inside a transaction, and refuses the pool, also after a transaction on the same connection', async () => {
  await transaction((tx) => takeLoginLock(tx, WS));
  await expect(takeLoginLock(db as unknown as LockingDb, WS)).rejects.toThrow('takeLoginLock needs a transaction');
});

it('stores, renews and removes a login', async () => {
  const scope = 'accounts:read accounts:write ads:read ads:write email';
  const asked: string[] = [];
  const fetchImpl = (async (url: string) => {
    asked.push(new URL(url).pathname);
    return url.endsWith('/token')
      ? Response.json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600, scope })
      : Response.json(null);
  }) as unknown as typeof fetch;
  const client = { zernioUrl: 'https://zernio.test', clientId: 'madison', clientSecret: 'a secret' };
  const install = { workspaceId: WS, transaction, clientOf: () => client, settings, fetch: fetchImpl };
  const login = newZernioLogin({
    clientId: 'madison',
    tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', accessExpiresAt: new Date(Date.now() - 1000), scope },
    identity: { userId: 'z-1', email: null, emailVerified: false, name: null, picture: null, workspace: { id: 'zw-1', name: 'Acme Co' } },
    connectedBy: 'user-1',
  });
  const rows = () => db.select().from(madisonSecrets).where(eq(madisonSecrets.workspaceId, WS));

  expect(await connectZernioLogin({ ...install, login, intent: 'sign-in', mayTake: async () => true })).toBe('stored');
  // The token has ended: many ask at once, and Zernio is asked once.
  const got = await Promise.all(Array.from({ length: 5 }, () => freshZernioToken(install)));
  expect(got).toEqual(Array.from({ length: 5 }, () => ({ kind: 'token', token: 'access-2' })));
  expect(asked).toEqual(['/api/oauth/token']);
  // The name has a space, and a sealed text has none: random letters cannot look like it.
  expect(JSON.stringify(await rows())).not.toMatch(/access-|refresh-|Acme Co/);

  expect(await disconnectZernioLogin({ ...install, actorUserId: 'user-1' })).toBe('ended');
  expect(await rows()).toEqual([]);
  expect(await freshZernioToken(install)).toEqual({ kind: 'none' });
});
