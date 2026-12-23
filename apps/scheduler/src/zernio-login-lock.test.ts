import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrateDatabase } from '@madison/core/db/migrate';
import { connectZernioLogin, disconnectZernioLogin, newZernioLogin } from '@madison/core/madison/zernio-login/connect';
import { freshZernioToken } from '@madison/core/madison/zernio-login/fresh-token';
import { type LockingDb, type LoginTransaction, takeLoginLock } from '@madison/core/madison/zernio-login/lock';
import { readZernioLogin } from '@madison/core/madison/zernio-login/login';
import type { MadisonDb } from '@madison/core/madison/types';
import { withPgDb } from './shared/pg-db';

/** A Postgres server this test may create a database on. CI has one (the job scheduler of ci.yml); elsewhere the test is skipped without it. */
const SERVER_URL = process.env.MADISON_TEST_DATABASE_URL;

const WS = 'ws-a';
const SCOPE = 'accounts:read accounts:write ads:read ads:write email';
const settings = { MADISON_SECRET_KEY: 'ab'.repeat(32) };
const client = { zernioUrl: 'https://zernio.test', clientId: 'madison', clientSecret: 'a secret' };

/** A promise that the test ends by hand. */
function gate() {
  let open = () => {};
  const passed = new Promise<void>((resolve) => (open = resolve));
  return { open, passed };
}

/**
 * The web app, the scheduler and a chat use one workspace's Zernio login at the same moment (zernio-login/fresh-token.ts). Each has a
 * connection of its own here, so the locks really wait; the other tests of the login have one connection.
 */
describe.skipIf(!SERVER_URL && !process.env.CI)('one Zernio login and several processes', () => {
  const name = `madison_test_${randomUUID().replaceAll('-', '')}`;
  const connectionString = () => Object.assign(new URL(SERVER_URL!), { pathname: `/${name}` }).href;
  const connected = <T>(run: (db: NodePgDatabase) => Promise<T>, url = connectionString()) =>
    withPgDb({ connectionString: url, applicationName: 'madison-test' }, run);

  /** Zernio: how often each token was sent, and what `/token` waits for. */
  const zernio = { refreshed: [] as string[], revoked: [] as string[], asked: gate(), answers: gate() };
  const fakeFetch = (async (url: string, init: RequestInit) => {
    const body = new URLSearchParams(String(init.body));
    if (url.endsWith('/revoke')) {
      zernio.revoked.push(body.get('token')!);
      return Response.json({});
    }
    if (!url.endsWith('/token')) return Response.json({});
    zernio.refreshed.push(body.get('refresh_token')!);
    zernio.asked.open();
    await zernio.answers.passed;
    return Response.json({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600, scope: SCOPE });
  }) as unknown as typeof fetch;

  /** One process: each transaction on a connection of its own, as from a pool. */
  const transaction: LoginTransaction = (run) => connected((db) => db.transaction((tx) => run(tx as unknown as LockingDb)));
  const install = { workspaceId: WS, transaction, clientOf: () => client, settings, fetch: fakeFetch };
  const login = (tokens: string, minutes: number) =>
    newZernioLogin({
      clientId: 'madison',
      tokens: {
        accessToken: `access-${tokens}`,
        refreshToken: `refresh-${tokens}`,
        accessExpiresAt: new Date(Date.now() + minutes * 60_000),
        scope: SCOPE,
      },
      identity: { userId: 'z-1', email: null, emailVerified: false, name: null, picture: null, workspace: { id: 'zw-1', name: 'Acme' } },
      connectedBy: 'user-1',
    });
  const connect = (tokens: string, minutes: number) =>
    connectZernioLogin({ ...install, login: login(tokens, minutes), intent: 'connect', mayTake: async () => true });
  const stored = () => connected((db) => readZernioLogin(db as unknown as MadisonDb, WS, settings));

  beforeAll(async () => {
    await connected((db) => db.execute(sql.raw(`create database ${name}`)), SERVER_URL!);
    await migrateDatabase({ DATABASE_URL: connectionString(), MADISON_MIGRATE_ON_START: '1' });
    await connected((db) =>
      db.execute(sql`insert into madison_workspaces (id, name, slug, created_at, updated_at) values (${WS}, 'A', ${WS}, now(), now())`),
    );
  });
  afterAll(async () => {
    await connected((db) => db.execute(sql.raw(`drop database if exists ${name} with (force)`)), SERVER_URL!);
  });
  beforeEach(async () => {
    await connected((db) => db.execute(sql`delete from madison_secrets`));
    Object.assign(zernio, { refreshed: [], revoked: [], asked: gate(), answers: gate() });
  });

  it('asks Zernio once for eight that find the token ended, and gives all of them the new one', async () => {
    await connect('old', -1);
    const all = Promise.all(Array.from({ length: 8 }, () => freshZernioToken(install)));
    await zernio.asked.passed;
    zernio.answers.open();
    expect(await all).toEqual(Array.from({ length: 8 }, () => ({ kind: 'token', token: 'access-new' })));
    expect(zernio.refreshed).toEqual(['refresh-old']);
  });

  it('holds no lock and no transaction while Zernio thinks, and the others go on with the token that still lives', async () => {
    await connect('old', 10);
    const renewal = freshZernioToken(install);
    await zernio.asked.passed;
    expect(await freshZernioToken(install)).toEqual({ kind: 'token', token: 'access-old' });
    await transaction((db) => takeLoginLock(db, WS));
    const [row] = await connected(
      async (db) =>
        (
          await db.execute(
            sql`select count(*)::int as n from pg_stat_activity where datname = ${name} and state like 'idle in transaction%'`,
          )
        ).rows,
    );
    expect(row!.n).toBe(0);
    zernio.answers.open();
    expect(await renewal).toEqual({ kind: 'token', token: 'access-new' });
  });

  it('a person who connects again during a renewal wins, and the late pair ends at Zernio', async () => {
    await connect('old', 10);
    const renewal = freshZernioToken(install);
    await zernio.asked.passed;
    expect(await connect('again', 60)).toBe('stored');
    zernio.answers.open();
    expect(await renewal).toEqual({ kind: 'token', token: 'access-again' });
    expect(await stored()).toMatchObject({ state: 'connected', login: { accessToken: 'access-again' } });
    expect(zernio.revoked).toContain('refresh-new');
    expect(zernio.revoked).not.toContain('refresh-again');
  });

  it('a login that a person removes during a renewal does not come back', async () => {
    await connect('old', 10);
    const renewal = freshZernioToken(install);
    await zernio.asked.passed;
    expect(await disconnectZernioLogin({ ...install, actorUserId: 'user-1' })).toBe('ended');
    zernio.answers.open();
    expect(await renewal).toEqual({ kind: 'none' });
    expect((await stored()).state).toBe('none');
    expect(zernio.revoked).toEqual(['refresh-old', 'refresh-new']);
  });

  it('a connect waits for the one that holds the lock, and then goes on', async () => {
    await connect('old', 60);
    const held = gate();
    const has = gate();
    const holder = transaction(async (db) => {
      await takeLoginLock(db, WS);
      has.open();
      await held.passed;
    });
    await has.passed;
    const next = connect('again', 60);
    await vi.waitFor(
      async () => {
        const { rows } = await connected((db) =>
          db.execute(sql`select count(*)::int as n from pg_stat_activity where datname = ${name} and wait_event_type = 'Lock'`),
        );
        expect(rows[0]!.n).toBe(1);
      },
      { timeout: 4_000, interval: 50 },
    );
    held.open();
    await holder;
    expect(await next).toBe('stored');
    expect(await stored()).toMatchObject({ login: { accessToken: 'access-again' } });
  });
});
