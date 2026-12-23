import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Database, madisonSecrets } from '@madison/core/db';
import { loadZernioKey, readStoredZernioKey, readTypedZernioKey, storeZernioKey } from '@madison/core/madison/secrets/zernio-key';
import { activeWorkspaceId } from '@madison/core/madison/active-workspace';
import { claimInstall } from '@madison/core/madison/zernio-login/install-owner';
import { loginTransaction } from '@madison/core/madison/zernio-login/install-token';
import { readZernioLogin, removeZernioLogin, storeZernioLogin, type ZernioLogin } from '@madison/core/madison/zernio-login/login';
import { noteZernioKeyChange, setStoredZernioKey, zernioApiKey } from '@madison/core/zernio-api/client';

import { createTestDatabase } from '../../auth/__tests__/sign-in-harness';

// What a self-hosted Madison calls Zernio with, on the real tables: a typed key, or the token of the owner's login.
const h = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => h.db }));

const settings = { MADISON_SECRET_KEY: 'ab'.repeat(32), ZERNIO_URL: 'https://zernio.test/' };
const TYPED = 'zk_typed_by_the_owner_0123456789';
const MINUTE = 60_000;
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * MINUTE).toISOString();

const login = (more: Partial<ZernioLogin> = {}): ZernioLogin => ({
  consent: 'c1',
  clientId: 'client-of-this-install',
  accessToken: 'token-1',
  refreshToken: 'refresh-1',
  accessExpiresAt: inMinutes(60),
  refreshedAt: inMinutes(0),
  scope: 'ads:read',
  zernioUserId: 'ana',
  zernioWorkspaceId: 'w1',
  zernioWorkspaceName: 'Acme',
  connectedBy: 'local-owner',
  connectedAt: inMinutes(0),
  reconnectSince: null,
  failure: null,
  renewingUntil: null,
  ...more,
});

let db: Database;
let answer: () => Response;
const zernio = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => answer());
const renewed = () => Response.json({ access_token: 'token-2', refresh_token: 'refresh-2', expires_in: 3600, scope: 'ads:read' });
const store = (value: ZernioLogin) => loginTransaction(db)((tx) => storeZernioLogin(tx, activeWorkspaceId(), value, settings));
const load = () => loadZernioKey(() => db, settings);

beforeAll(async () => {
  db = await createTestDatabase();
  h.db = db;
});
beforeEach(async () => {
  await db.delete(madisonSecrets);
  setStoredZernioKey(null);
  answer = renewed;
  zernio.mockClear();
  vi.stubGlobal('fetch', zernio);
  for (const [name, value] of Object.entries({ ...settings, MADISON_AUTH: 'local', ZERNIO_API_KEY: '', ZERNIO_STAFF_API_KEY: '' }))
    vi.stubEnv(name, value);
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the Zernio credential of a self-hosted install', () => {
  it('is the token of the login, and no call to Zernio while it has time', async () => {
    await store(login());
    expect(await load()).toEqual({ source: 'login', last4: null, canStore: true });
    expect(zernioApiKey(settings)).toBe('token-1');
    expect(await readStoredZernioKey(() => db, settings)).toBe('token-1');
    expect(zernio).not.toHaveBeenCalled();
  });

  it('is renewed before it ends, with the public client of the install and no secret, and is stored for the other services', async () => {
    await store(login({ accessExpiresAt: inMinutes(10) }));
    await load();
    expect(zernioApiKey(settings)).toBe('token-2');
    const [url, init] = zernio.mock.calls[0]!;
    expect(String(url)).toBe('https://zernio.test/api/oauth/token');
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
    expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      client_id: 'client-of-this-install',
    });
    // Another service reads the database, and does not refresh again.
    expect(await readStoredZernioKey(() => db, settings)).toBe('token-2');
    expect(zernio).toHaveBeenCalledTimes(1);
  });

  it('is nothing after the login ended, also with an older typed key on file, and says that the owner must connect again', async () => {
    for (const error of ['invalid_grant', 'invalid_client']) {
      answer = () => Response.json({ error }, { status: 400 });
      await storeZernioKey(db, TYPED, settings);
      await store(login({ accessExpiresAt: inMinutes(-5) }));
      expect(await load(), error).toMatchObject({ source: 'reconnect' });
      expect(zernioApiKey(settings), error).toBeUndefined();
      expect(await readStoredZernioKey(() => db, settings), error).toBeNull();
    }
  });

  it('ends in Reconnect on the copy of an install, with one try: Zernio ends a login whose old refresh token comes back', async () => {
    // Zernio replaces the refresh token at each use. When one that was replaced and followed up comes back, it ends the whole login
    // (its app/api/oauth/token). Two copies of one install, for example a restored backup, are such a case.
    let live: string | null = 'refresh-1';
    let count = 1;
    zernio.mockImplementation(async (_input, init) => {
      const given = new URLSearchParams(String(init?.body)).get('refresh_token');
      if (given !== live) live = null;
      if (!live) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      live = `refresh-${++count}`;
      return Response.json({ access_token: `token-${count}`, refresh_token: live, expires_in: 3600, scope: 'ads:read' });
    });
    try {
      const copied = login({ accessExpiresAt: inMinutes(10) });
      await store(copied);
      await load();
      const first = await readZernioLogin(db, activeWorkspaceId(), settings);

      // The copy, with the row of before.
      await store(copied);
      expect(await load()).toMatchObject({ source: 'reconnect' });
      const calls = zernio.mock.calls.length;
      for (let look = 0; look < 3; look++) await load();
      expect(zernio).toHaveBeenCalledTimes(calls);

      // The first install, at its next renewal.
      if (first.state !== 'connected') throw new Error('The first install has no login');
      await store({ ...first.login, accessExpiresAt: inMinutes(10) });
      expect(await load()).toMatchObject({ source: 'reconnect' });
      for (let look = 0; look < 3; look++) await load();
      expect(zernio).toHaveBeenCalledTimes(calls + 1);
    } finally {
      zernio.mockImplementation(async () => answer());
    }
  });

  it('is no reason to connect again when Zernio only does not answer', async () => {
    answer = () => new Response('busy', { status: 503 });
    await store(login({ accessExpiresAt: inMinutes(-5) }));
    expect(await load()).toMatchObject({ source: 'login' });
    expect(zernioApiKey(settings)).toBeUndefined();
    answer = renewed;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // After a try that gave nothing, nobody asks Zernio again for 30 seconds.
      vi.setSystemTime(Date.now() + 31_000);
      await load();
      expect(zernioApiKey(settings)).toBe('token-2');
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for the MADISON_SECRET_KEY of before when the owner does not open either: a key or a login would be refused', async () => {
    const other = { ...settings, MADISON_SECRET_KEY: 'cd'.repeat(32) };
    await store(login());
    expect(await loadZernioKey(() => db, other)).toEqual({ source: 'unreadable', last4: null, canStore: true });
    await claimInstall(db, { workspaceId: activeWorkspaceId(), zernioUserId: 'ana' }, settings);
    expect(await loadZernioKey(() => db, other)).toEqual({ source: 'unreadable', last4: null, canStore: true, needsOldSecret: true });
  });

  it('is the typed key as before, when there is no login', async () => {
    await storeZernioKey(db, TYPED, settings);
    expect(await load()).toMatchObject({ source: 'stored' });
    expect(zernioApiKey(settings)).toBe(TYPED);
    expect(zernio).not.toHaveBeenCalled();
  });

  it('is the key of the settings when there is one: the login is not read', async () => {
    await store(login());
    const withKey = { ...settings, ZERNIO_API_KEY: 'zk_of_the_settings_0123456789' };
    expect(await loadZernioKey(() => db, withKey)).toMatchObject({ source: 'env' });
    expect(zernioApiKey(withKey)).toBe('zk_of_the_settings_0123456789');
    expect(await readStoredZernioKey(() => db, withKey)).toBeNull();
  });

  it('never gives a token of the Zernio login as the key that is compared when a person logs in', async () => {
    await store(login());
    expect(await readTypedZernioKey(() => db, settings)).toBeNull();
  });
});

describe('a process of the web app', () => {
  it('takes the login after a typed key, renews its token while it runs, and takes a key again', async () => {
    vi.resetModules();
    const { takeAccountChanges } = await import('../take-account-changes');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await storeZernioKey(db, TYPED, settings);
      await takeAccountChanges();
      expect(zernioApiKey(settings)).toBe(TYPED);

      await store(login({ accessExpiresAt: inMinutes(60) }));
      noteZernioKeyChange();
      await takeAccountChanges();
      expect(zernioApiKey(settings)).toBe('token-1');

      // 45 minutes later, with no restart.
      vi.setSystemTime(Date.now() + 45 * MINUTE);
      await takeAccountChanges();
      expect(zernioApiKey(settings)).toBe('token-2');

      await loginTransaction(db)((tx) => removeZernioLogin(tx, activeWorkspaceId()));
      noteZernioKeyChange();
      await takeAccountChanges();
      expect(zernioApiKey(settings)).toBe(TYPED);
    } finally {
      vi.useRealTimers();
    }
  });
});
