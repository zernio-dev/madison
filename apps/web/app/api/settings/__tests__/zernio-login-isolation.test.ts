import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The Zernio logins of two hosted workspaces, A and B, on the real migrations and under row-level security, from the connect to the
// calls of a request and of a job: which token a workspace works with, how it is renewed, and that B never sees A's.

const h = vi.hoisted(() => ({ db: null as unknown, open: null as unknown as AsyncLocalStorage<{ workspaceId: string; db: unknown }> }));
// What follows a choice of an ad account has tests of its own.
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: vi.fn() }));
vi.mock('@madison/core/madison/workspace-active', () => ({ requireActiveWorkspace: async () => {} }));
vi.mock('@madison/core/madison/setup/setup-rules', () => ({ adoptRulesAfterChoice: vi.fn(), startRulesAfterChoice: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
// The pool of client.ts, on the database of this test. As the real one: an open transaction of the same workspace is joined.
vi.mock('@madison/core/db/client', async (importOriginal) => {
  const { sql: text } = await import('drizzle-orm');
  type Handle = { execute: (query: unknown) => Promise<unknown>; transaction: (run: (tx: Handle) => Promise<unknown>) => Promise<unknown> };
  return {
    ...(await importOriginal<typeof import('@madison/core/db/client')>()),
    getDb: () => h.open.getStore()?.db ?? h.db,
    inWorkspaceTransaction: () => h.open.getStore() !== undefined,
    withRequestWorkspace: (_workspaceId: string, run: () => Promise<unknown>) => run(),
    withWorkspace: (workspaceId: string, run: (db: unknown) => Promise<unknown>) => {
      const joined = h.open.getStore();
      if (joined) return run(joined.db);
      return (h.db as Handle).transaction(async (tx) => {
        await tx.execute(text`select set_config('app.workspace_id', ${workspaceId}, true)`);
        return h.open.run({ workspaceId, db: tx }, () => run(tx));
      });
    },
  };
});

import { withWorkspace } from '@madison/core/db/client';
import { tenantStatements } from '@madison/core/db/roles';
import { recordAddedSignIn } from '@madison/core/madison/cloud/adopted-users';
import { storeZernioKey } from '@madison/core/madison/secrets/zernio-key';
import type { MadisonDb } from '@madison/core/madison/types';
import { withMadisonRequest, withMadisonWorkspace } from '@madison/core/madison/workspaces';
import { chooseAdAccount } from '@madison/core/madison/setup/connect-ads';
import { changeCloudKey, closeRightBar, deleteCloudKey, readCloudKeys } from '@madison/core/madison/setup/cloud-keys';
import { workspaceContext } from '@madison/core/madison/workspace-context';
import { runInWorkspaceContext } from '@madison/core/madison/workspace-context-store';
import { connectHostedLogin, disconnectHostedLogin, neverConnected, readLoginToEnd } from '@madison/core/madison/zernio-login/hosted-login';
import type { ConnectIntent } from '@madison/core/madison/zernio-login/connect';
import type { LockingDb } from '@madison/core/madison/zernio-login/lock';
import { readZernioLogin, readZernioLoginStatus, storeZernioLogin } from '@madison/core/madison/zernio-login/login';
import { workspaceZernioCredential } from '@madison/core/madison/zernio-login/workspace-credential';

const SETTINGS = {
  MADISON_MODE: 'cloud',
  MADISON_SECRET_KEY: 'ab'.repeat(32),
  ZERNIO_URL: 'https://zernio.test',
  ZERNIO_LOGIN_CLIENT_ID: 'cloud-client',
  ZERNIO_LOGIN_CLIENT_SECRET: 'cloud-secret',
};
// In parts, so that the secret scan does not take a made-up key for a real one.
const KEY = ['sk', 'made', 'up', 'zernio', 'key', '0123456789', 'ZRN1'].join('_');
const IDENTITY = {
  userId: 'z-ana',
  email: 'ana@example.org',
  emailVerified: true,
  name: 'Ana',
  picture: null,
  workspace: { id: 'zw-1', name: 'Acme' },
};

const client = new PGlite();
const db = drizzle(client, { casing: 'snake_case' });

/** Zernio's token endpoint: each renewal gives the next pair. `answer` is its status. */
const zernio = {
  refreshed: [] as string[],
  revoked: [] as string[],
  status: 200,
  keyWorkspace: 'zw-1',
  onVerify: async () => {},
  sees: [] as string[],
  health: 0,
  /** The status for one connection or rule; 0: no answer. */
  unclear: {} as Record<string, number>,
};
const CONNECTION = 'c'.repeat(24);
const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init);
  const { pathname } = new URL(request.url);
  if (pathname === '/v2/auth/verify') {
    await zernio.onVerify();
    return Response.json({ user: { id: 'z-ana' }, workspace: { id: zernio.keyWorkspace, name: 'Acme' }, access: {} });
  }
  const asked = /^\/v2\/(?:accounts\/([^/]+)\/health|automations\/([^/]+))$/.exec(pathname);
  const status = zernio.unclear[asked?.[1] ?? asked?.[2] ?? ''];
  if (status === 0) throw new Error('offline');
  if (status) return new Response('{}', { status });
  const health = /^\/v2\/accounts\/([^/]+)\/health$/.exec(pathname)?.[1];
  if (health) {
    if (zernio.health) return new Response('{}', { status: zernio.health });
    if (!zernio.sees.includes(health))
      return Response.json({ error: { code: 'resource_not_found', message: 'Not found' } }, { status: 404 });
    return Response.json({
      id: health,
      platform: 'googleads',
      profileId: 'd'.repeat(24),
      needsReconnect: false,
      username: null,
      displayName: null,
    });
  }
  const rule = /^\/v2\/automations\/([^/]+)$/.exec(pathname)?.[1];
  if (rule) {
    if (zernio.health) return new Response('{}', { status: zernio.health });
    return zernio.sees.includes(rule) ? Response.json({ id: rule }) : new Response('{}', { status: 404 });
  }
  if (pathname === '/v2/ad-accounts')
    return Response.json({
      data: [
        {
          id: 'x',
          platform: 'google',
          platformAdAccountId: '123-456-7890',
          name: 'Acme',
          businessName: null,
          currency: 'EUR',
          timezone: 'Europe/Madrid',
        },
      ],
      pagination: { nextCursor: null, hasMore: false },
    });
  const body = new URLSearchParams(await request.text());
  if (pathname === '/api/oauth/revoke') {
    zernio.revoked.push(body.get('token')!);
    return Response.json({});
  }
  zernio.refreshed.push(body.get('refresh_token')!);
  if (zernio.status !== 200) return Response.json({ error: 'invalid_grant' }, { status: zernio.status });
  const n = zernio.refreshed.length;
  return Response.json({ access_token: `new-access-${n}`, refresh_token: `new-refresh-${n}`, expires_in: 3600, scope: SCOPE });
};
const SCOPE = 'accounts:read accounts:write ads:read ads:write email';
const READ_ONLY = 'accounts:read ads:read email';
const tokensOf = (name: string, minutes: number, scope = SCOPE) => ({
  accessToken: `access-${name}`,
  refreshToken: `refresh-${name}`,
  accessExpiresAt: new Date(Date.now() + minutes * 60_000),
  scope,
});
const connect = (
  workspaceId: string,
  name: string,
  { minutes = 60, intent = 'connect' as ConnectIntent, to = 'zw-1' as string | null, userId = `owner-${workspaceId}`, scope = SCOPE } = {},
) =>
  connectHostedLogin({
    workspaceId,
    userId,
    tokens: tokensOf(name, minutes, scope),
    identity: { ...IDENTITY, workspace: to === null ? null : { id: to, name: to } },
    intent,
    settings: SETTINGS,
  });
const storeKey = (workspaceId: string) =>
  runInWorkspaceContext({ workspaceId, company: {} as never, zernioKey: null }, () =>
    withWorkspace(workspaceId, (tx) => storeZernioKey(tx as unknown as MadisonDb, KEY, SETTINGS), SETTINGS),
  );
const inRequest = (workspaceId: string) =>
  withMadisonRequest(workspaceId, async () => ({ key: workspaceContext()!.zernioKey, login: workspaceContext()!.zernioLogin }), SETTINGS);
const inJob = (workspaceId: string) =>
  withMadisonWorkspace(workspaceId, async () => ({ key: workspaceContext()!.zernioKey, login: workspaceContext()!.zernioLogin }), SETTINGS);

async function asOwner<T>(run: () => Promise<T>): Promise<T> {
  await client.query('reset role');
  try {
    return await run();
  } finally {
    await client.query('set role madison_app');
  }
}
const rows = () => asOwner(async () => (await db.execute(sql`select workspace_id, name, sealed from madison_secrets order by 1, 2`)).rows);

beforeAll(async () => {
  h.db = db;
  h.open = new AsyncLocalStorage();
  await client.exec(`create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;`);
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../../../../../packages/core/drizzle', import.meta.url)) });
  await client.exec(`grant select, insert, update, delete on all tables in schema public to madison_app;`);
  await client.exec(`grant usage, select on all sequences in schema public to madison_app;`);
  for (const statement of tenantStatements([])) await client.exec(statement);
  const at = new Date().toISOString();
  for (const id of ['a', 'b'])
    await db.execute(
      sql`insert into madison_workspaces (id, name, slug, created_at, updated_at) values (${id}, ${id}, ${id}, ${at}, ${at})`,
    );
  // Who connects a workspace here owns it.
  await client.exec(`insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at)
      select o, o, o || '@example.org', true, now(), now() from unnest(array['owner-a', 'owner-b', 'owner-new']) o;
    insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values
      ('m-a', 'a', 'owner-a', 'owner', now(), now()), ('m-b', 'b', 'owner-b', 'owner', now(), now()),
      ('m-new', 'a', 'owner-new', 'owner', now(), now());`);
  await client.query('set role madison_app');
}, 60_000);
beforeEach(async () => {
  Object.assign(zernio, {
    refreshed: [],
    revoked: [],
    status: 200,
    keyWorkspace: 'zw-1',
    onVerify: async () => {},
    sees: [],
    health: 0,
    unclear: {},
  });
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await asOwner(() => db.execute(sql`delete from madison_secrets`));
  await asOwner(() => db.execute(sql`delete from madison_audit`));
  await asOwner(() => db.execute(sql`delete from madison_own_rules`));
  await asOwner(() => db.execute(sql`delete from madison_workspace_settings`));
  await asOwner(() => db.execute(sql`delete from madison_state`));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the Zernio login of a hosted workspace, under row-level security', () => {
  it("is A's only: sealed, named on A's workspace, and no other workspace reads it", async () => {
    expect(await connect('a', 'one')).toBe('stored');
    const stored = await rows();
    expect(stored.map((row) => `${row.workspace_id}/${row.name}`)).toEqual(['a/zernio-login']);
    expect(String(stored[0]!.sealed)).not.toMatch(/access-one|refresh-one/);
    expect((await db.execute(sql`select id, zernio_workspace_id as z from madison_workspaces order by id`)).rows).toEqual([
      { id: 'a', z: 'zw-1' },
      { id: 'b', z: null },
    ]);
    expect(await inRequest('a')).toEqual({ key: 'access-one', login: 'connected' });
    expect(await inRequest('b')).toEqual({ key: null, login: null });
    const status = (id: string) => withWorkspace(id, (tx) => readZernioLoginStatus(tx as unknown as MadisonDb, id, SETTINGS), SETTINGS);
    expect(JSON.stringify(await status('a'))).not.toMatch(/access-one|refresh-one/);
    expect((await status('b')).state).toBe('none');
  });

  it.each([
    ['a request', inRequest],
    ['a job', inJob],
    [
      'one call of a chat',
      async (id: string) => workspaceZernioCredential(id, SETTINGS).then(({ secret, login }) => ({ key: secret, login })),
    ],
  ])('renews a token that is about to end before %s works with it, and stores the new pair', async (_name, open) => {
    await connect('a', 'old', { minutes: 1 });
    expect(await open('a')).toEqual({ key: 'new-access-1', login: 'connected' });
    expect(await open('a')).toEqual({ key: 'new-access-1', login: 'connected' });
    expect(zernio.refreshed).toEqual(['refresh-old']);
  });

  it('takes no login of a person who is no owner at the moment that it is stored, and ends it', async () => {
    const roleIs = (role: string) => asOwner(() => db.execute(sql`update madison_members set role = ${role} where id = 'm-new'`));
    await connect('a', 'one');
    await roleIs('member');
    try {
      await expect(connect('a', 'two', { userId: 'owner-new' })).rejects.toMatchObject({ problem: 'not-owner' });
      await expect(connect('b', 'three', { userId: 'owner-new' })).rejects.toMatchObject({ problem: 'not-owner' });
    } finally {
      await roleIs('owner');
    }
    expect((await inRequest('a')).key).toBe('access-one');
    expect((await inRequest('b')).key).toBeNull();
    expect(zernio.revoked).toEqual(['refresh-two', 'refresh-three']);
  });

  describe('the bar about the missing right', () => {
    const inside = <T>(workspaceId: string, run: (tx: MadisonDb) => Promise<T>) =>
      runInWorkspaceContext({ workspaceId, company: {} as never, zernioKey: null }, () =>
        withWorkspace(workspaceId, (tx) => run(tx as unknown as MadisonDb), SETTINGS),
      );
    const seenBy = async (userId: string, workspaceId = 'a') =>
      (await inside(workspaceId, (tx) => readCloudKeys(() => tx, SETTINGS, userId))).zernioLogin;
    const close = (userId: string, workspaceId = 'a') => inside(workspaceId, (tx) => closeRightBar(tx, userId, SETTINGS));

    it('stays closed for the person who closed it and for this login, and for nobody else', async () => {
      await connect('a', 'one', { scope: READ_ONLY });
      await connect('b', 'two', { scope: READ_ONLY });
      expect(await seenBy('owner-a')).toMatchObject({ mayWrite: false, readOnlyChosen: false, barClosed: false });
      await close('owner-a');
      expect((await seenBy('owner-a')).barClosed).toBe(true);
      expect((await seenBy('owner-new')).barClosed).toBe(false);
      expect((await seenBy('owner-b', 'b')).barClosed).toBe(false);
      await close('owner-new');
      expect([(await seenBy('owner-a')).barClosed, (await seenBy('owner-new')).barClosed]).toEqual([true, true]);
      // A new login that only reads: the bar is there again.
      await connect('a', 'three', { scope: READ_ONLY });
      expect((await seenBy('owner-a')).barClosed).toBe(false);
    });

    it('closed is not “Read only on purpose”: a new login with the right brings it', async () => {
      await connect('a', 'one', { scope: READ_ONLY });
      await close('owner-a');
      expect(await seenBy('owner-a')).toMatchObject({ readOnlyChosen: false });
      expect(await connect('a', 'two', { intent: 'sign-in' })).toBe('stored');
      expect(await seenBy('owner-a')).toMatchObject({ mayWrite: true, barClosed: false });
    });

    it('closed after “Change to read only” stays closed through later logins, of any owner', async () => {
      await connect('a', 'one');
      expect(await connect('a', 'down', { intent: 'read-only', scope: READ_ONLY })).toBe('stored');
      await close('owner-a');
      expect(await connect('a', 'again', { scope: READ_ONLY, userId: 'owner-new' })).toBe('stored');
      expect(await seenBy('owner-a')).toMatchObject({ mayWrite: false, readOnlyChosen: true, barClosed: true });
      // "Allow changes", and Zernio gave only reading: it is the same choice, closed by the same person.
      expect(await connect('a', 'tried', { intent: 'allow', scope: READ_ONLY, userId: 'owner-new' })).toBe('stored');
      expect(await seenBy('owner-a')).toMatchObject({ mayWrite: false, readOnlyChosen: true, barClosed: true });
      expect(await connect('a', 'more', { intent: 'sign-in', userId: 'owner-new' })).toBe('kept-read-only');
      expect(await connect('a', 'allowed', { intent: 'allow', userId: 'owner-new' })).toBe('stored');
      expect(await seenBy('owner-a')).toMatchObject({ mayWrite: true, readOnlyChosen: false, barClosed: false });
      // Each login that is not used has ended at Zernio.
      expect(zernio.revoked).toEqual(['refresh-one', 'refresh-down', 'refresh-again', 'refresh-more', 'refresh-tried']);
    });

    it('“Read only” stays when an older Madison renews the login, which writes only the fields that it knows', async () => {
      await connect('a', 'one');
      await connect('a', 'down', { intent: 'read-only', scope: READ_ONLY });
      await withWorkspace(
        'a',
        async (tx) => {
          const own = tx as unknown as LockingDb;
          const read = await readZernioLogin(own, 'a', SETTINGS);
          if (!('login' in read)) throw new Error('no login');
          const known = Object.fromEntries(Object.entries(read.login).filter(([name]) => name !== 'readOnlySince'));
          await storeZernioLogin(own, 'a', { ...(known as typeof read.login), accessToken: 'access-renewed' }, SETTINGS);
        },
        SETTINGS,
      );
      expect((await inRequest('a')).key).toBe('access-renewed');
      expect(await seenBy('owner-a')).toMatchObject({ mayWrite: false, readOnlyChosen: true });
      expect(await connect('a', 'more', { intent: 'sign-in', userId: 'owner-new' })).toBe('kept-read-only');
    });

    it('“Read only” is of one workspace: another one has its own, and Disconnect takes only the own one', async () => {
      for (const id of ['a', 'b']) {
        await connect(id, `${id}-one`);
        await connect(id, `${id}-down`, { intent: 'read-only', scope: READ_ONLY });
      }
      expect(await disconnectHostedLogin({ workspaceId: 'a', userId: 'owner-a', settings: SETTINGS })).toBe('ended');
      expect(await seenBy('owner-a')).toMatchObject({ state: 'none', readOnlyChosen: false });
      expect(await connect('a', 'a-two')).toBe('stored');
      expect(await seenBy('owner-a')).toMatchObject({ mayWrite: true, readOnlyChosen: false });
      expect(await seenBy('owner-b', 'b')).toMatchObject({ mayWrite: false, readOnlyChosen: true });
      expect(await connect('b', 'b-two')).toBe('kept-read-only');
    });
  });

  it('renews once for calls at the same moment', async () => {
    await connect('a', 'old', { minutes: 1 });
    const seen = await Promise.all([inRequest('a'), inJob('a'), inRequest('a'), inRequest('a')]);
    expect(seen.map(({ key }) => key)).toEqual(Array(4).fill('new-access-1'));
    expect(zernio.refreshed).toEqual(['refresh-old']);
  });

  it('after Zernio ended the login: no token and no other key, until a person connects again', async () => {
    await storeKey('a');
    await connect('a', 'old', { minutes: 1 });
    zernio.status = 400;
    expect(await inRequest('a')).toEqual({ key: null, login: 'reconnect' });
    expect(await inJob('a')).toEqual({ key: null, login: 'reconnect' });
    zernio.status = 200;
    expect(await connect('a', 'again')).toBe('stored');
    expect(await inRequest('a')).toEqual({ key: 'access-again', login: 'connected' });
  });

  it('a workspace with a stored key keeps working with it until it is connected, and again after a disconnect', async () => {
    await storeKey('a');
    zernio.keyWorkspace = 'zw-other';
    expect(await connect('a', 'signin', { intent: 'sign-in' })).toBe('kept-key');
    expect(zernio.revoked).toEqual(['refresh-signin']);
    expect(await inRequest('a')).toEqual({ key: KEY, login: null });
    expect(await connect('a', 'one')).toBe('stored');
    expect(await inRequest('a')).toEqual({ key: 'access-one', login: 'connected' });
    expect(await disconnectHostedLogin({ workspaceId: 'a', userId: 'owner-a', settings: SETTINGS })).toBe('ended');
    expect(zernio.revoked).toEqual(['refresh-signin', 'refresh-one']);
    expect(await inRequest('a')).toEqual({ key: KEY, login: null });
  });

  it('after a disconnect a login connects nothing, with a key or without, until a person presses Connect', async () => {
    const signIn = (name: string, id = 'a') => connect(id, name, { intent: 'sign-in' });
    expect(await signIn('first')).toBe('stored');
    vi.useFakeTimers({ now: Date.now() + 1000, toFake: ['Date'] });
    await disconnectHostedLogin({ workspaceId: 'a', userId: 'owner-a', settings: SETTINGS });
    expect(await signIn('second')).toBe('kept');
    expect(zernio.revoked).toEqual(['refresh-first', 'refresh-second']);
    expect(await inRequest('a')).toEqual({ key: null, login: null });
    await storeKey('a');
    expect(await signIn('third')).toBe('kept');
    expect(await inRequest('a')).toEqual({ key: KEY, login: null });
    // Another workspace is not held by it.
    expect(await signIn('of-b', 'b')).toBe('stored');
    vi.setSystemTime(Date.now() + 1000);
    expect(await connect('a', 'pressed')).toBe('stored');
    expect(await inRequest('a')).toEqual({ key: 'access-pressed', login: 'connected' });
  });

  it('does not connect a workspace again by a sign-in after its owner removed the API key, and the button does', async () => {
    const inRows = <T>(run: (tx: MadisonDb) => Promise<T>) => withWorkspace('a', (tx) => run(tx as unknown as MadisonDb), SETTINGS);
    await withMadisonRequest(
      'a',
      () => inRows((tx) => changeCloudKey(() => tx, 'zernio', { key: KEY }, { env: SETTINGS, fetchImpl: fakeFetch })),
      SETTINGS,
    );
    vi.useFakeTimers({ now: Date.now() + 1000, toFake: ['Date'] });
    await withMadisonRequest(
      'a',
      () => inRows((tx) => deleteCloudKey(() => tx, 'zernio', { env: SETTINGS, fetchImpl: fakeFetch })),
      SETTINGS,
    );
    expect(await connect('a', 'signin', { intent: 'sign-in' })).toBe('kept');
    expect(zernio.revoked).toEqual(['refresh-signin']);
    expect(await rows()).toEqual([]);
    expect(await connect('a', 'button')).toBe('stored');
    expect((await inRequest('a')).key).toBe('access-button');
  });

  it('knows a workspace that was never connected from one that a person disconnected, and from one with a key', async () => {
    const never = (id: string) => neverConnected(id, SETTINGS);
    expect(await never('a')).toBe(true);
    await connect('a', 'one');
    // Another workspace is not judged by it.
    expect([await never('a'), await never('b')]).toEqual([false, true]);
    await disconnectHostedLogin({ workspaceId: 'a', userId: 'owner-a', settings: SETTINGS });
    expect(await rows()).toEqual([]);
    expect(await never('a')).toBe(false);
    await storeKey('b');
    expect(await never('b')).toBe(false);
    // The key is gone: its line in the audit log stays.
    await asOwner(() => db.execute(sql`delete from madison_secrets`));
    expect(await never('b')).toBe(false);
  });

  it('a key that is saved while Zernio names the one before is not replaced', async () => {
    await storeKey('a');
    zernio.onVerify = () => storeKey('a');
    expect(await connect('a', 'signin', { intent: 'sign-in' })).toBe('kept-key');
    expect(await inRequest('a')).toEqual({ key: KEY, login: null });
  });

  it('a second way to log in is in the audit log of the workspaces of that person only', async () => {
    const audit = () =>
      asOwner(
        async () =>
          (await db.execute(sql`select workspace_id, actor_user_id, detail from madison_audit where action = 'member.sign_in_added'`)).rows,
      );
    await asOwner(async () => {
      await client.exec(`insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values ('u-ana', 'Ana', 'ana@example.org', true, now(), now());
        insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values ('m-ana', 'a', 'u-ana', 'owner', now(), now());
        insert into madison_auth_accounts (id, account_id, provider_id, user_id, created_at, updated_at) values ('g', 'g-ana', 'google', 'u-ana', now(), now());`);
    });
    const app = db as unknown as Parameters<typeof recordAddedSignIn>[0];
    // The first way is no added one.
    await recordAddedSignIn(app, { id: 'g', userId: 'u-ana', providerId: 'google' });
    expect(await audit()).toEqual([]);
    await asOwner(() =>
      client.exec(
        `insert into madison_auth_accounts (id, account_id, provider_id, user_id, created_at, updated_at) values ('z', 'z-ana', 'zernio', 'u-ana', now(), now())`,
      ),
    );
    await recordAddedSignIn(app, { id: 'z', userId: 'u-ana', providerId: 'zernio' });
    expect(await audit()).toEqual([{ workspace_id: 'a', actor_user_id: 'u-ana', detail: { provider: 'zernio' } }]);
  });

  it('a login takes the place of a stored key of the same Zernio workspace', async () => {
    await storeKey('a');
    expect(await connect('a', 'signin', { intent: 'sign-in' })).toBe('stored');
    expect(await inRequest('a')).toEqual({ key: 'access-signin', login: 'connected' });
  });

  it('without Madison’s client nothing is renewed, and the login stays for when it is back', async () => {
    await connect('a', 'old', { minutes: 1 });
    const { ZERNIO_LOGIN_CLIENT_ID: _id, ...without } = SETTINGS;
    expect(await workspaceZernioCredential('a', without)).toEqual({ secret: null, login: 'unavailable' });
    expect(zernio.refreshed).toEqual([]);
    // Nobody asks again for half a minute after a try that gave nothing.
    vi.useFakeTimers({ now: Date.now() + 31_000, toFake: ['Date'] });
    expect(await inRequest('a')).toEqual({ key: 'new-access-1', login: 'connected' });
  });

  it('a workspace that goes with its rows: its login ends at Zernio after that, and no other one does', async () => {
    await connect('a', 'one');
    const toEnd = (id: string) => withWorkspace(id, (tx) => readLoginToEnd(tx as unknown as MadisonDb, id, SETTINGS), SETTINGS);
    const [endA, endB] = [await toEnd('a'), await toEnd('b')];
    expect(zernio.revoked).toEqual([]);
    expect([await endB(), await endA()]).toEqual([true, true]);
    expect(zernio.revoked).toEqual(['refresh-one']);
  });

  it('never renews inside an open transaction of the workspace: its rollback would lose the new pair', async () => {
    await connect('a', 'old', { minutes: 1 });
    await expect(withWorkspace('a', () => workspaceZernioCredential('a', SETTINGS), SETTINGS)).rejects.toThrow('a transaction of its own');
    expect(zernio.refreshed).toEqual([]);
  });
});

describe('a Madison in use keeps its Zernio workspace', () => {
  const ACCOUNT = {
    platform: 'google',
    customerId: '1234567890',
    socialAccountId: CONNECTION,
    profileId: 'd'.repeat(24),
    currency: 'EUR',
    timeZone: 'Europe/Madrid',
  };
  const chosen = (id = 'a', accounts: object[] = [ACCOUNT]) =>
    asOwner(() =>
      db.execute(
        sql`insert into madison_workspace_settings (workspace_id, settings, created_at, updated_at) values (${id}, ${JSON.stringify({ workspace: { id, name: id }, accounts })}::jsonb, now(), now())
          on conflict (workspace_id) do update set settings = excluded.settings`,
      ),
    );
  const rulesMade = (ids: Record<string, string> = { r1: 'cpc-drift' }) =>
    asOwner(() =>
      db.execute(
        sql`insert into madison_own_rules (workspace_id, customer_id, rule_checks, created_at, updated_at) values ('a', '1234567890', ${JSON.stringify(ids)}::jsonb, now(), now())`,
      ),
    );
  const disconnect = () => disconnectHostedLogin({ workspaceId: 'a', userId: 'owner-a', settings: SETTINGS });
  const inRows = <T>(run: (tx: MadisonDb) => Promise<T>) => withWorkspace('a', (tx) => run(tx as unknown as MadisonDb), SETTINGS);
  const typeKey = () =>
    withMadisonRequest(
      'a',
      () => inRows((tx) => changeCloudKey(() => tx, 'zernio', { key: KEY }, { env: SETTINGS, fetchImpl: fakeFetch })),
      SETTINGS,
    );
  const removeKey = () =>
    withMadisonRequest('a', () => inRows((tx) => deleteCloudKey(() => tx, 'zernio', { env: SETTINGS, fetchImpl: fakeFetch })), SETTINGS);
  const now = async () => (await inRequest('a')).key;
  /** The audit rows of a test must have an order of their own. */
  const later = () => vi.useFakeTimers({ now: Date.now() + 1000, toFake: ['Date'] });
  /** As a login or a key of before the audit log named the workspace. */
  const forgetIds = () => asOwner(() => db.execute(sql`update madison_audit set detail = detail - 'zernioWorkspaceId'`));

  it.each([
    ['an ad account', chosen],
    ['a rule that Madison made', rulesMade],
  ])('with %s, "Connect again" with another workspace ends that login, and the present one works on', async (_name, use) => {
    await connect('a', 'one');
    await use();
    expect(await connect('a', 'two', { to: 'zw-2' })).toBe('other-workspace');
    expect(zernio.revoked).toEqual(['refresh-two']);
    expect(await now()).toBe('access-one');
    // Another owner, with the same workspace, and with another one.
    expect(await connect('a', 'three', { to: 'zw-2', userId: 'owner-new' })).toBe('other-workspace');
    expect(await connect('a', 'four', { userId: 'owner-new' })).toBe('stored');
    expect(await now()).toBe('access-four');
  });

  it('with an ad account, a login of the same workspace that may do more is stored, and one of another workspace is not', async () => {
    expect(await connect('a', 'one', { scope: READ_ONLY })).toBe('stored');
    await chosen();
    expect(await connect('a', 'two', { to: 'zw-2' })).toBe('other-workspace');
    expect(await now()).toBe('access-one');
    expect(await connect('a', 'three')).toBe('stored');
    expect(await now()).toBe('access-three');
  });

  it('before an ad account is chosen and a rule is made, a change is free', async () => {
    await connect('a', 'one');
    await rulesMade({});
    expect(await connect('a', 'two', { to: 'zw-2' })).toBe('stored');
    expect(await now()).toBe('access-two');
    await disconnect();
    later();
    expect(await connect('a', 'three', { to: 'zw-3' })).toBe('stored');
    // The ad account of another Madison workspace does not count.
    await chosen('b');
    expect(await connect('a', 'four', { to: 'zw-4' })).toBe('stored');
  });

  it('after a disconnect it still knows its workspace, for a login, a sign-in and a key', async () => {
    await connect('a', 'one');
    await chosen();
    expect(await disconnect()).toBe('ended');
    expect(await now()).toBeNull();
    later();
    expect(await connect('a', 'two', { to: 'zw-2' })).toBe('other-workspace');
    expect(await connect('a', 'signin', { to: 'zw-2', intent: 'sign-in' })).not.toBe('stored');
    zernio.keyWorkspace = 'zw-2';
    await expect(typeKey()).rejects.toMatchObject({ status: 409, message: expect.stringContaining('contact support') });
    expect((await rows()).map((row) => row.name)).toEqual([]);
    zernio.keyWorkspace = 'zw-1';
    await typeKey();
    expect(await now()).toBe(KEY);
    // The key is removed, and it still knows.
    await withMadisonRequest(
      'a',
      () => inRows((tx) => deleteCloudKey(() => tx, 'zernio', { env: SETTINGS, fetchImpl: fakeFetch })),
      SETTINGS,
    );
    vi.setSystemTime(Date.now() + 1000);
    expect(await connect('a', 'three', { to: 'zw-2' })).toBe('other-workspace');
    expect(await connect('a', 'four')).toBe('stored');
    expect(await now()).toBe('access-four');
  });

  it('a login that ended at Zernio is replaced only by one of the same workspace, also by a sign-in', async () => {
    await connect('a', 'one', { minutes: 1 });
    await chosen();
    zernio.status = 400;
    expect(await inRequest('a')).toEqual({ key: null, login: 'reconnect' });
    expect(await connect('a', 'two', { to: 'zw-2' })).toBe('other-workspace');
    expect(await connect('a', 'signin', { to: 'zw-2', intent: 'sign-in' })).toBe('kept');
    expect(await connect('a', 'three', { intent: 'sign-in' })).toBe('stored');
    expect(await now()).toBe('access-three');
  });

  it('a key of another workspace does not take the place of the one in use, and one of the same workspace does', async () => {
    await typeKey();
    await chosen();
    zernio.keyWorkspace = 'zw-2';
    await expect(typeKey()).rejects.toMatchObject({ status: 409 });
    expect(await now()).toBe(KEY);
    zernio.keyWorkspace = 'zw-1';
    await typeKey();
    expect(await connect('a', 'two', { to: 'zw-2' })).toBe('other-workspace');
    expect(await connect('a', 'one')).toBe('stored');
  });

  /** The key stays on file beside the login: Zernio does not say at the connect whose it is. */
  const connectBesideKey = async (name: string) => {
    zernio.onVerify = async () => Promise.reject(new Error('offline'));
    await connect('a', name);
    zernio.onVerify = async () => {};
    expect((await rows()).map((row) => row.name)).toEqual(['zernio-api-key', 'zernio-login']);
  };

  it('a stored key takes over after a disconnect only when it is of the same workspace', async () => {
    zernio.sees = [CONNECTION];
    await storeKey('a');
    await connectBesideKey('one');
    await chosen();
    await disconnect();
    expect(await now()).toBe(KEY);
    later();
    await connectBesideKey('two');
    zernio.keyWorkspace = 'zw-2';
    zernio.sees = [];
    await disconnect();
    expect(await now()).toBeNull();
    expect(await rows()).toEqual([]);
    vi.setSystemTime(Date.now() + 1000);
    expect(await connect('a', 'three', { to: 'zw-2' })).toBe('other-workspace');
    expect(await connect('a', 'four')).toBe('stored');
  });

  it('a key that was saved for another workspace, before an ad account was chosen, does not take over', async () => {
    zernio.keyWorkspace = 'zw-2';
    await typeKey();
    later();
    expect(await connect('a', 'one')).toBe('stored');
    expect((await rows()).map((row) => row.name)).toEqual(['zernio-api-key', 'zernio-login']);
    await chosen();
    expect(await disconnect()).toBe('ended');
    expect(await now()).toBeNull();
    expect(await rows()).toEqual([]);
  });

  it('a key of before the audit log named workspaces says itself whose it is, also when an ad account is gone at Zernio', async () => {
    await storeKey('a');
    await chosen();
    expect(await connect('a', 'one', { to: 'zw-2' })).toBe('other-workspace');
    await typeKey();
    await forgetIds();
    later();
    expect(await connect('a', 'two')).toBe('stored');
    expect(await now()).toBe('access-two');
  });

  it('reads past a disconnect that does not name the workspace, to the line before it', async () => {
    await connect('a', 'one');
    await chosen();
    later();
    await disconnect();
    await asOwner(() => db.execute(sql`update madison_audit set detail = detail - 'zernioWorkspaceId' where action = 'key.removed'`));
    expect(await connect('a', 'two', { to: 'zw-2' })).toBe('other-workspace');
    expect(await connect('a', 'three')).toBe('stored');
  });

  it('goes back to the workspace of its ad accounts, when it was moved away from them before', async () => {
    await connect('a', 'moved', { to: 'zw-2' });
    await chosen();
    zernio.sees = [CONNECTION];
    expect(await connect('a', 'one')).toBe('stored');
    expect(await now()).toBe('access-one');
  });

  it('goes to another workspace never without an ad account, also when that one shows the rules', async () => {
    await connect('a', 'one');
    await rulesMade();
    zernio.sees = ['r1'];
    expect(await connect('a', 'two', { to: 'zw-2' })).toBe('other-workspace');
    expect(await now()).toBe('access-one');
  });

  it('goes to another workspace never when Zernio does not show one of the ad accounts, or gives no clear answer about it', async () => {
    const second = 'e'.repeat(24);
    await connect('a', 'one');
    await chosen('a', [ACCOUNT, { ...ACCOUNT, platform: 'meta', customerId: 'act_1', socialAccountId: second }]);
    for (const [name, sees, unclear] of [
      ['gone', [CONNECTION], {}],
      ['limited', [CONNECTION, second], { [second]: 429 }],
      ['down', [CONNECTION, second], { [second]: 503 }],
      ['no-answer', [CONNECTION, second], { [second]: 0 }],
    ] as const) {
      Object.assign(zernio, { sees, unclear });
      expect(await connect('a', name, { to: 'zw-2' })).toBe('other-workspace');
    }
    expect(await now()).toBe('access-one');
    zernio.unclear = {};
    expect(await connect('a', 'both', { to: 'zw-2' })).toBe('stored');
  });

  it('goes to another workspace never while a rule of Madison would stay behind', async () => {
    await connect('a', 'one');
    await chosen();
    await rulesMade({ r1: 'cpc-drift', r2: 'spend-drift' });
    zernio.sees = [CONNECTION, 'r1'];
    expect(await connect('a', 'two', { to: 'zw-2' })).toBe('other-workspace');
    zernio.unclear = { r2: 503 };
    expect(await connect('a', 'three', { to: 'zw-2' })).toBe('other-workspace');
    expect(await now()).toBe('access-one');
    Object.assign(zernio, { sees: [CONNECTION, 'r1', 'r2'], unclear: {} });
    expect(await connect('a', 'four', { to: 'zw-2' })).toBe('stored');
  });

  it('a login that does not open is still the one that counts, and not a key that was saved beside it', async () => {
    await connect('a', 'one');
    later();
    zernio.keyWorkspace = 'zw-2';
    await typeKey();
    await chosen();
    await asOwner(() => db.execute(sql`update madison_secrets set sealed = 'v1.not.sealed' where name = 'zernio-login'`));
    vi.setSystemTime(Date.now() + 1000);
    expect(await connect('a', 'two', { to: 'zw-2' })).toBe('other-workspace');
    expect(await connect('a', 'three')).toBe('stored');
  });

  it('a stored key that is known to be of the same workspace stays at a disconnect, also when Zernio does not answer', async () => {
    zernio.onVerify = async () => Promise.reject(new Error('offline'));
    await storeKey('a');
    await connect('a', 'one');
    await asOwner(() =>
      db.execute(
        sql`update madison_audit set detail = detail || '{"zernioWorkspaceId":"zw-1"}'::jsonb where detail ->> 'name' = 'zernio-api-key'`,
      ),
    );
    await chosen();
    expect(await disconnect()).toBe('ended');
    expect(await now()).toBe(KEY);
  });

  it('without an ad account and a known workspace, one of its rules says whose login it is', async () => {
    await rulesMade({ gone: 'cpc-drift', r2: 'spend-drift' });
    expect(await connect('a', 'one', { to: 'zw-2' })).toBe('other-workspace');
    zernio.health = 503;
    await expect(connect('a', 'two')).rejects.toThrow('did not say');
    expect(await now()).toBeNull();
    zernio.health = 0;
    zernio.sees = ['r2'];
    expect(await connect('a', 'three')).toBe('stored');
    expect(await now()).toBe('access-three');
  });

  it('a stored key goes with the login when Zernio does not say whose it is, and the disconnect does not wait for that', async () => {
    await storeKey('a');
    await connectBesideKey('one');
    await chosen();
    zernio.onVerify = async () => Promise.reject(new Error('offline'));
    expect(await disconnect()).toBe('ended');
    expect(await rows()).toEqual([]);
  });

  it('when nothing names the workspace of before, the new login must see the ad accounts', async () => {
    zernio.onVerify = async () => Promise.reject(new Error('offline'));
    await storeKey('a');
    await forgetIds();
    await chosen();
    expect(await connect('a', 'two', { to: 'zw-2' })).toBe('other-workspace');
    // No clear answer changes nothing, and the login of this try ends.
    zernio.health = 503;
    await expect(connect('a', 'three')).rejects.toThrow();
    expect(zernio.revoked).toEqual(['refresh-two', 'refresh-three']);
    // A 403 without a code of Zernio, as of a firewall, is no clear answer.
    zernio.health = 403;
    await expect(connect('a', 'blocked')).rejects.toThrow();
    zernio.health = 0;
    zernio.sees = [CONNECTION];
    expect(await connect('a', 'four')).toBe('stored');
    expect(await now()).toBe('access-four');
  });

  it('a login whose workspace Zernio does not name takes no place of one that is known: the person tries again', async () => {
    await connect('a', 'one');
    await chosen();
    zernio.sees = [CONNECTION];
    await expect(connect('a', 'two', { to: null })).rejects.toThrow();
    expect(zernio.revoked).toEqual(['refresh-two']);
    expect(await now()).toBe('access-one');
    // The ad account goes at Zernio. The known workspace still counts.
    zernio.sees = [];
    expect(await connect('a', 'three')).toBe('stored');
  });

  it('a login whose workspace Zernio does not name must see the ad accounts, when no workspace is known', async () => {
    await chosen();
    expect(await connect('a', 'one', { to: null })).toBe('other-workspace');
    zernio.sees = [CONNECTION];
    expect(await connect('a', 'two', { to: null })).toBe('stored');
  });

  it('a key of before the audit log named workspaces says whose it is when it is removed', async () => {
    await storeKey('a');
    await forgetIds();
    await chosen();
    later();
    await removeKey();
    vi.setSystemTime(Date.now() + 1000);
    // The ad account is gone at Zernio, and nobody can ask the key any more.
    expect(await connect('a', 'two', { to: 'zw-2' })).toBe('other-workspace');
    expect(await connect('a', 'three')).toBe('stored');
  });

  it('removes a key also when Zernio does not say whose it is', async () => {
    await storeKey('a');
    await forgetIds();
    zernio.onVerify = async () => Promise.reject(new Error('offline'));
    await removeKey();
    expect(await now()).toBeNull();
  });

  it('with no clear answer, it does not end a new login of a person whose present one waits for an answer', async () => {
    await connect('a', 'one', { to: null, minutes: 1 });
    await chosen();
    zernio.status = 503;
    await inRequest('a');
    zernio.health = 503;
    await expect(connect('a', 'two', { to: 'zw-2' })).rejects.toThrow();
    expect(zernio.revoked).toEqual([]);
  });

  it('an ad account that is chosen while the login is on its way counts', async () => {
    await connect('a', 'one');
    // Between the first look and the lock: Zernio is asked whether the present login works.
    zernio.onVerify = async () => {
      zernio.onVerify = async () => {};
      await chosen();
    };
    expect(await connect('a', 'two', { to: 'zw-2' })).toBe('other-workspace');
    expect(await now()).toBe('access-one');
  });

  it('an ad account that was read with the login of before is not saved for another workspace', async () => {
    for (const [name, value] of Object.entries(SETTINGS)) vi.stubEnv(name, value);
    zernio.sees = [CONNECTION];
    await connect('a', 'one');
    const choose = () => chooseAdAccount({ platform: 'google', connectionId: CONNECTION, customerId: '1234567890' });
    await asOwner(() =>
      db.execute(
        sql`insert into madison_workspace_settings (workspace_id, settings, created_at, updated_at) values ('a', ${JSON.stringify({ workspace: { id: 'a', name: 'A' }, accounts: [] })}::jsonb, now(), now())`,
      ),
    );
    const withLoginChange = (name: string, to: string) =>
      withMadisonRequest(
        'a',
        async () => {
          await connect('a', name, { to });
          return withWorkspace('a', choose, SETTINGS);
        },
        SETTINGS,
      );
    await expect(withLoginChange('two', 'zw-2')).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('Your Zernio login changed'),
    });
    await expect(withLoginChange('three', 'zw-2')).resolves.toMatchObject({ ok: true });
  });
});
