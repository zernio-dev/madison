import { createServer, type Server } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type Database,
  madisonAppKeys,
  madisonAudit,
  madisonAuthSessions,
  madisonAuthUsers,
  madisonChatReports,
  madisonChatRoutines,
  madisonChatSessions,
  madisonSecrets,
} from '@madison/core/db';
import { createAppKey } from '@madison/core/madison/app-keys/app-keys';
import { setStoredZernioKey } from '@madison/core/zernio-api';

import { cookieHeader, createTestDatabase } from './sign-in-harness';

// The real config, getAuth, requireStaffApi and requireStaff on the test database, in local mode, with a made-up Zernio.
const h = vi.hoisted(() => ({ db: undefined as unknown, headers: {} as Record<string, string>, log: vi.fn() }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(h.headers), cookies: async () => ({ set: () => {} }) }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => h.db }));
vi.mock('@madison/core/logger', () => ({ logger: { info: h.log, warn: h.log, error: h.log, debug: h.log } }));
vi.mock('@madison/core/madison/services/agent-client', () => ({ tellAgentZernioKeyChanged: async () => true }));

const HOST = '127.0.0.1:3000';
const KEY = 'zk_typed_by_the_owner_0123456789';
const OTHER_KEY = 'zk_a_key_of_another_workspace_99';
const SECRET = 'ab'.repeat(32);

let db: Database;
let server: Server;
let auth: typeof import('../index');
const terminal = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
const logs = vi.spyOn(console, 'log').mockImplementation(() => {});

/** What Zernio answers. `keys` are the keys that it knows; `me` is what `GET /api/v1/users/me` says. */
const zernio = {
  keys: new Set<string>(),
  me: { status: 200, body: { _id: 'u1', name: 'Ana Example', isRoot: true } as unknown },
  /** The keys may not read accounts. */
  limited: false,
  /** What `GET /v2/auth/verify` says: whose key it is. Null: nothing. */
  verify: null as unknown,
  calls: [] as string[],
};
const fakeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init);
  const { pathname } = new URL(request.url);
  zernio.calls.push(pathname);
  if (!zernio.keys.has(request.headers.get('authorization')?.replace('Bearer ', '') ?? ''))
    return Response.json({ error: 'no' }, { status: 401 });
  if (pathname === '/v2/account-health' && zernio.limited)
    return Response.json({ error: { code: 'insufficient_permissions', message: 'No' } }, { status: 403 });
  if (pathname === '/v2/account-health') return Response.json({ data: [] });
  if (pathname === '/v2/auth/verify' && zernio.verify) return Response.json(zernio.verify);
  if (pathname === '/api/v1/users/me') return Response.json(zernio.me.body, { status: zernio.me.status });
  return new Response('not found', { status: 404 });
});

/** The app as it starts with these settings: `getAuth` keeps its instance, so each start gets its own module. */
async function start(env: Record<string, string> = {}) {
  vi.resetModules();
  for (const [name, value] of Object.entries({
    MADISON_AUTH: 'local',
    BETTER_AUTH_SECRET: 's'.repeat(40),
    MADISON_SECRET_KEY: SECRET,
    ZERNIO_API_KEY: '',
    ZERNIO_RULES_API_KEY: '',
    ZERNIO_STAFF_API_KEY: '',
    ZERNIO_URL: '',
    ...env,
  })) {
    vi.stubEnv(name, value);
  }
  auth = await import('../index');
}

beforeAll(async () => {
  db = await createTestDatabase();
  h.db = db;
  // A server on loopback only, as `next start -H 127.0.0.1` is; Next sets PORT to its port.
  server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  vi.stubEnv('PORT', String((server.address() as { port: number }).port));
});

afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
});

beforeEach(async () => {
  await db.delete(madisonAuthUsers);
  await db.delete(madisonSecrets);
  await db.delete(madisonAudit);
  await db.delete(madisonChatReports);
  await db.delete(madisonChatRoutines);
  await db.delete(madisonChatSessions);
  setStoredZernioKey(null);
  (globalThis as { __madisonOwnerEmail?: unknown }).__madisonOwnerEmail = undefined;
  zernio.keys = new Set([KEY, OTHER_KEY]);
  zernio.verify = null;
  zernio.me = { status: 200, body: { _id: 'u1', name: 'Ana Example', isRoot: true } };
  zernio.limited = false;
  zernio.calls = [];
  vi.stubGlobal('fetch', fakeFetch);
  fakeFetch.mockClear();
  h.log.mockClear();
  for (const spy of [terminal, errors, warnings, logs]) spy.mockClear();
  await start();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function post(path: string, headers: Record<string, string> = {}, body: unknown = {}) {
  const host = headers.host ?? HOST;
  return auth.getAuth().handler(
    new Request(`http://${HOST}/api/auth${path}`, {
      method: 'POST',
      headers: { host, origin: `http://${host}`, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
  );
}

const signInWith = (key: string, headers: Record<string, string> = {}) => post('/sign-in/local', headers, { key });
const users = () => db.select().from(madisonAuthUsers);
const secrets = () => db.select().from(madisonSecrets);

const callAs = (cookie: string, host = HOST) => {
  h.headers = { cookie, host };
  return auth.requireStaffApi();
};

const openAs = (cookie: string, host = HOST, page?: string) => {
  h.headers = { cookie, host, ...(page ? { 'x-madison-page': page } : {}) };
  return auth.requireStaff();
};

/** Everything that the process wrote anywhere while a key was typed: the key is in none of it. */
function everythingWritten(): string {
  return JSON.stringify([terminal, errors, warnings, logs, h.log].map((spy) => spy.mock.calls));
}

describe('the first run', () => {
  it('takes the key that Zernio knows, stores it sealed, and makes the one owner with the name of the person of the key', async () => {
    const answer = await signInWith(KEY);
    expect(answer.status).toBe(200);
    expect(zernio.calls).toEqual(['/v2/account-health', '/v2/auth/verify', '/api/v1/users/me']);
    expect(await users()).toMatchObject([{ email: 'local-owner', name: 'Ana Example', emailVerified: true }]);
    const stored = await secrets();
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(KEY);
    await expect(callAs(cookieHeader(answer))).resolves.toMatchObject({ email: 'local-owner', name: 'Ana Example', workspaceId: 'zernio' });
    await expect(openAs(cookieHeader(answer))).resolves.toMatchObject({ email: 'local-owner' });
  });

  it.each([
    ['Zernio answers with an error', () => (zernio.me = { status: 500, body: { error: 'down' } })],
    ['the answer is not a user', () => (zernio.me = { status: 200, body: { name: 1 } })],
    ['the user has no name', () => (zernio.me = { status: 200, body: { name: ' ' } })],
    ['the key may not read the user', () => (zernio.me = { status: 403, body: { error: 'no' } })],
  ])('names the owner "Owner" when %s, and still logs in', async (_name, set) => {
    set();
    expect((await signInWith(KEY)).status).toBe(200);
    expect(await users()).toMatchObject([{ name: 'Owner' }]);
  });

  it('uses the start of the email when Zernio gives an email and no name', async () => {
    zernio.me = { status: 200, body: { name: '', email: 'pat.example@mail.test' } };
    await signInWith(KEY);
    expect(await users()).toMatchObject([{ name: 'pat.example' }]);
  });

  it('says of a key that may not read accounts that it may not do everything, and never counts it as a wrong one', async () => {
    zernio.limited = true;
    await start({ MADISON_COMPANY_CONFIG: JSON.stringify({ workspace: { id: 'zernio', name: 'Acme' }, accounts: [] }) });
    for (let time = 0; time < 7; time++) {
      const answer = await signInWith(KEY);
      expect(answer.status).toBe(403);
      expect(await answer.json()).toMatchObject({ code: 'not_a_full_key' });
    }
    expect(await secrets()).toEqual([]);
    zernio.limited = false;
    expect((await signInWith(KEY)).status).toBe(200);
  });

  it('refuses a key that Zernio does not know, and stores and creates nothing', async () => {
    const answer = await signInWith('zk_made_up_by_somebody_0123456789');
    expect(answer.status).toBe(403);
    expect(await answer.json()).toMatchObject({ code: 'wrong_key' });
    expect(answer.headers.getSetCookie()).toEqual([]);
    expect(await users()).toEqual([]);
    expect(await secrets()).toEqual([]);
  });

  it('says so, and stores nothing, when Zernio does not answer', async () => {
    fakeFetch.mockRejectedValueOnce(new Error(`offline ${KEY}`));
    const answer = await signInWith(KEY);
    expect(answer.status).toBe(503);
    expect(await answer.json()).toMatchObject({ code: 'key_not_checked' });
    expect(await users()).toEqual([]);
    expect(await secrets()).toEqual([]);
  });

  it('says what is missing when Madison cannot store a key', async () => {
    await start({ MADISON_SECRET_KEY: '' });
    const answer = await signInWith(KEY);
    expect(answer.status).toBe(503);
    expect(JSON.stringify(await answer.json())).toContain('MADISON_SECRET_KEY');
    expect(await users()).toEqual([]);
  });

  it('makes one owner and stores one key when two first runs come at once', async () => {
    const answers = await Promise.all([signInWith(KEY), signInWith(KEY)]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(await users()).toHaveLength(1);
    expect(await secrets()).toHaveLength(1);
    expect(await db.select().from(madisonAuthSessions)).toHaveLength(2);
  });

  it('is not a first run when a key is stored that Madison cannot read, also with no user: the stored key stays', async () => {
    await signInWith(KEY);
    await db.delete(madisonAuthUsers);
    const before = await secrets();
    await start({ MADISON_SECRET_KEY: 'cd'.repeat(32) });
    zernio.calls = [];
    const answer = await signInWith(OTHER_KEY);
    expect(answer.status).toBe(403);
    expect(await answer.json()).toMatchObject({ code: 'no_key_on_file' });
    expect(zernio.calls).toEqual([]);
    expect(await users()).toEqual([]);
    expect(await secrets()).toEqual(before);
  });

  it('is not a first run when a user of an older install is there: a key that Zernio knows takes nothing over', async () => {
    const now = new Date();
    await db
      .insert(madisonAuthUsers)
      .values({ id: 'old-owner', name: 'Pat', email: 'pat@example.com', emailVerified: true, createdAt: now, updatedAt: now });
    const answer = await signInWith(KEY);
    expect(answer.status).toBe(403);
    expect(await answer.json()).toMatchObject({ code: 'no_key_on_file' });
    expect(zernio.calls).toEqual([]);
    expect(await secrets()).toEqual([]);
    expect(await users()).toHaveLength(1);
  });

  it('refuses a body with no key, with no key in the answer', async () => {
    const answer = await post('/sign-in/local', {}, { code: 'abc' });
    expect(answer.status).toBe(400);
    expect(await users()).toEqual([]);
  });
});

describe('the next logins', () => {
  beforeEach(async () => {
    expect((await signInWith(KEY)).status).toBe(200);
    zernio.calls = [];
    fakeFetch.mockClear();
  });

  it('let the owner in with the same key, with no check of the key at Zernio (only the name is read again), and make no second user', async () => {
    const answer = await signInWith(KEY, { host: 'localhost:3000' });
    expect(answer.status).toBe(200);
    expect(zernio.calls).toEqual(['/api/v1/users/me']);
    await expect(openAs(cookieHeader(answer), 'localhost:3000')).resolves.toMatchObject({ email: 'local-owner' });
    expect(await users()).toHaveLength(1);
    expect(await db.select().from(madisonAuthSessions)).toHaveLength(2);
  });

  it('refuse a wrong key, also one that Zernio knows, and make no user and no session', async () => {
    for (const key of [OTHER_KEY, `${KEY}x`, KEY.slice(0, -1), 'a'.repeat(5000)]) {
      const answer = await signInWith(key);
      expect([400, 403]).toContain(answer.status);
      expect(answer.headers.getSetCookie()).toEqual([]);
    }
    expect(zernio.calls).toEqual([]);
    expect(await users()).toHaveLength(1);
    expect(await db.select().from(madisonAuthSessions)).toHaveLength(1);
    expect(JSON.stringify(await secrets())).not.toContain(OTHER_KEY);
  });

  it('take the key with spaces around it, as the page does not send them', async () => {
    expect((await signInWith(`  ${KEY}\n`)).status).toBe(200);
  });

  it('answer "too many tries" to wrong keys for a minute after five, and always let the right key in', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (let wrong = 0; wrong < 5; wrong++) expect((await signInWith(`${OTHER_KEY}${wrong}`)).status).toBe(403);
      const limited = await signInWith(OTHER_KEY);
      expect(limited.status).toBe(429);
      expect(await limited.json()).toMatchObject({ code: 'too_many_tries' });
      expect(limited.headers.getSetCookie()).toEqual([]);
      // A program that sends wrong keys cannot lock the owner out.
      expect((await signInWith(KEY)).status).toBe(200);
      vi.setSystemTime(Date.now() + 60 * 1000 + 1);
      expect((await signInWith(OTHER_KEY)).status).toBe(403);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts a burst of wrong keys that come at once: no more than five get the answer "wrong key"', async () => {
    const answers = await Promise.all(Array.from({ length: 20 }, (_, index) => signInWith(`${OTHER_KEY}${index}`)));
    const statuses = answers.map((answer) => answer.status);
    expect(statuses.filter((status) => status === 403)).toHaveLength(5);
    expect(statuses.filter((status) => status === 429)).toHaveLength(15);
  });

  it('do not count right keys against the limit', async () => {
    for (let right = 0; right < 8; right++) expect((await signInWith(KEY)).status).toBe(200);
  });

  it('follow a key that the owner replaced: the new one logs in, the old one does not', async () => {
    const { storeZernioKey } = await import('@madison/core/madison/secrets/zernio-key');
    await storeZernioKey(db as never, OTHER_KEY, { MADISON_SECRET_KEY: SECRET });
    expect((await signInWith(KEY)).status).toBe(403);
    expect((await signInWith(OTHER_KEY)).status).toBe(200);
  });

  it('refuse everyone when the key on file cannot be read, and neither make a second owner nor replace the key', async () => {
    const before = await secrets();
    await start({ MADISON_SECRET_KEY: 'cd'.repeat(32) });
    const answer = await signInWith(OTHER_KEY);
    expect(answer.status).toBe(403);
    expect(await answer.json()).toMatchObject({ code: 'no_key_on_file' });
    expect(answer.headers.getSetCookie()).toEqual([]);
    expect(zernio.calls).toEqual([]);
    expect(await users()).toHaveLength(1);
    expect(await secrets()).toEqual(before);
  });

  it('refuse a key of another workspace when the stored key is gone, and make no second owner', async () => {
    await db.delete(madisonSecrets);
    const answer = await signInWith(OTHER_KEY);
    expect(answer.status).toBe(403);
    expect(await answer.json()).toMatchObject({ code: 'no_key_on_file' });
    expect(await users()).toHaveLength(1);
    expect(await secrets()).toEqual([]);
  });

  it('say that the data is of another company folder when only another workspace has a stored key', async () => {
    // The database of an earlier Madison, kept with its .env, and a new company folder with another workspace.id.
    await db.update(madisonSecrets).set({ workspaceId: 'old-bikes' });
    const before = await secrets();
    zernio.calls = [];
    const answer = await signInWith(KEY);
    expect(answer.status).toBe(403);
    const body = (await answer.json()) as { code: string; message: string };
    expect(body.code).toBe('other_company_folder');
    expect(body.message).toContain('Copy the company folder of the Madison that made it here');
    expect(body.message).not.toContain('old-bikes');
    expect(h.log).toHaveBeenCalledWith(expect.stringContaining('"old-bikes"'));
    expect(answer.headers.getSetCookie()).toEqual([]);
    expect(zernio.calls).toEqual([]);
    expect(await users()).toHaveLength(1);
    expect(await secrets()).toEqual(before);
  });

  it('say, when another key is typed, that Madison uses another one, and the way in without it', async () => {
    const { message } = (await (await signInWith(OTHER_KEY)).json()) as { message: string };
    expect(message).toBe('This key was not accepted: Madison uses another one. Go back and log in with Zernio.');
  });
});

describe('with ZERNIO_API_KEY in the settings (headless)', () => {
  beforeEach(() => start({ ZERNIO_API_KEY: KEY }));

  it('asks for that key, stores nothing, calls Zernio only for the name, and makes the owner at the first login', async () => {
    expect((await signInWith(OTHER_KEY)).status).toBe(403);
    expect(await users()).toEqual([]);
    const answer = await signInWith(KEY);
    expect(answer.status).toBe(200);
    expect(zernio.calls).toEqual(['/api/v1/users/me']);
    expect(await users()).toMatchObject([{ email: 'local-owner', name: 'Ana Example' }]);
    expect(await secrets()).toEqual([]);
    await expect(callAs(cookieHeader(answer))).resolves.toMatchObject({ email: 'local-owner' });
    expect((await signInWith(KEY)).status).toBe(200);
    expect(await users()).toHaveLength(1);
  });

  it('lets nobody in without that key, even when it is the first run', async () => {
    expect((await post('/sign-in/local', {}, { key: '' })).status).toBe(403);
    expect((await post('/sign-in/local', {}, { key: '   ' })).status).toBe(403);
    expect(await users()).toEqual([]);
  });

  it('wins over a key that was stored before', async () => {
    await start();
    await signInWith(OTHER_KEY);
    await start({ ZERNIO_API_KEY: KEY });
    expect((await signInWith(OTHER_KEY)).status).toBe(403);
    expect((await signInWith(KEY)).status).toBe(200);
  });
});

describe('with ZERNIO_RULES_API_KEY in the settings (the key that may write)', () => {
  const READ_ONLY = 'zk_read_only_key_for_the_reads_0123';

  it('logs in with that key and not with the read-only one, so a session never has more power than the key typed', async () => {
    zernio.keys.add(READ_ONLY);
    await start({ ZERNIO_API_KEY: READ_ONLY, ZERNIO_RULES_API_KEY: KEY });
    const refused = await signInWith(READ_ONLY);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'not_the_key_in_env' });
    expect(await users()).toEqual([]);
    const answer = await signInWith(KEY);
    expect(answer.status).toBe(200);
    expect(zernio.calls).toEqual(['/api/v1/users/me']);
    expect(await secrets()).toEqual([]);
    await expect(callAs(cookieHeader(answer))).resolves.toMatchObject({ email: 'local-owner' });
  });

  it('wins over a stored key, and works with no ZERNIO_API_KEY at all', async () => {
    await signInWith(OTHER_KEY);
    await start({ ZERNIO_RULES_API_KEY: KEY });
    expect((await signInWith(OTHER_KEY)).status).toBe(403);
    expect((await signInWith(KEY)).status).toBe(200);
    expect(await users()).toHaveLength(1);
  });

  it('is the key of the settings that is read, trimmed: an empty one is none', async () => {
    const { signInKeyOfSettings } = await import('../local-auth');
    expect(signInKeyOfSettings({ ZERNIO_RULES_API_KEY: ' a ', ZERNIO_API_KEY: 'b' })).toBe('a');
    expect(signInKeyOfSettings({ ZERNIO_RULES_API_KEY: ' ', ZERNIO_API_KEY: 'b' })).toBe('b');
    expect(signInKeyOfSettings({ ZERNIO_STAFF_API_KEY: 'c' })).toBe('c');
    expect(signInKeyOfSettings({})).toBeUndefined();
  });
});

describe('logging out', () => {
  it('ends the session, and the same Zernio key logs in again, with the stored key and the owner as they were', async () => {
    const first = await signInWith(KEY);
    expect(first.status).toBe(200);
    // What the browser does: POST /api/auth/sign-out with its cookie, from the page's own origin.
    const out = await post('/sign-out', { cookie: cookieHeader(first) });
    expect(out.status).toBe(200);
    await expect(callAs(cookieHeader(first))).rejects.toMatchObject({ status: 401 });
    await expect(openAs(cookieHeader(first))).rejects.toThrow('redirect /?error=signed_out');
    // The browser still has the cookie, so the gate let it through: the page's own check keeps where the person was, and only that.
    await expect(openAs(cookieHeader(first), HOST, '/settings?tab=x')).rejects.toThrow(
      /^redirect \/\?error=signed_out&next=%2Fsettings%3Ftab%3Dx$/,
    );
    await expect(openAs(cookieHeader(first), HOST, '//other.site')).rejects.toThrow(/^redirect \/\?error=signed_out$/);
    expect(await db.select().from(madisonAuthSessions)).toEqual([]);
    const again = await signInWith(KEY);
    expect(again.status).toBe(200);
    await expect(callAs(cookieHeader(again))).resolves.toMatchObject({ email: 'local-owner', name: 'Ana Example' });
    expect(await users()).toHaveLength(1);
    expect(await secrets()).toHaveLength(1);
    // A wrong key still does not get in after a logout.
    expect((await signInWith(OTHER_KEY)).status).toBe(403);
  });

  it('is refused at another host, like every route of /api/auth', async () => {
    const first = await signInWith(KEY);
    const out = await post('/sign-out', { cookie: cookieHeader(first), host: 'madison.example.com' });
    expect(out.status).toBe(403);
    await expect(callAs(cookieHeader(first))).resolves.toMatchObject({ email: 'local-owner' });
  });
});

describe('changing the Zernio key in Settings, end to end', () => {
  it('signs every other session out, and from then on the new key logs in and the old one does not', async () => {
    const first = await signInWith(KEY);
    const other = await signInWith(KEY);
    zernio.verify = {
      user: { id: 'u1' },
      workspace: { id: 'zw-1', name: 'Acme' },
      key: { permission: 'read-write', scope: 'full', disabledResourceGroups: [] },
      access: { restricted: false },
    };
    // What the page's PUT does: Zernio accepts the new key, which is stored in place of the one before; then the other sessions end.
    const { switchToKey } = await import('@madison/core/madison/zernio-login/install-switch');
    const { lookAtInstall } = await import('@madison/core/madison/zernio-login/install-owner');
    await switchToKey(db, { key: OTHER_KEY }, { canStore: true, settings: { MADISON_SECRET_KEY: SECRET }, seen: await lookAtInstall(db) });
    h.headers = { cookie: cookieHeader(first), host: HOST };
    // An app's key too: a page that the old key opened could have made it.
    await createAppKey(db as never, { workspaceId: 'w', userId: (await users())[0]!.id, name: 'Laptop' });
    await auth.endOtherSessions();
    expect(await db.select().from(madisonAppKeys)).toEqual([]);
    await expect(callAs(cookieHeader(first))).resolves.toMatchObject({ email: 'local-owner' });
    await expect(callAs(cookieHeader(other))).rejects.toMatchObject({ status: 401 });
    // Logged out and back in with the new key.
    await post('/sign-out', { cookie: cookieHeader(first) });
    const refused = await signInWith(KEY);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'not_the_key_on_file' });
    const again = await signInWith(OTHER_KEY);
    expect(again.status).toBe(200);
    await expect(callAs(cookieHeader(again))).resolves.toMatchObject({ email: 'local-owner' });
    expect(await users()).toHaveLength(1);
    expect(JSON.stringify(await secrets())).not.toContain(OTHER_KEY);
  });
});

describe('the email that the account area shows', () => {
  it('is the email that Zernio gives for the key, never the internal id, and is asked once for ten minutes', async () => {
    zernio.me = { status: 200, body: { name: 'Ana Example', email: 'ana@example.com' } };
    await signInWith(KEY);
    zernio.calls = [];
    expect(await auth.ownerEmail()).toBe('ana@example.com');
    expect(zernio.calls).toEqual(['/api/v1/users/me']);
    expect(await auth.ownerEmail()).not.toBe('local-owner');
  });

  it('is null when Zernio gives no email (it often does not for an API key), and when there is no key', async () => {
    await signInWith(KEY);
    expect(await auth.ownerEmail()).toBeNull();
    setStoredZernioKey(null);
    await start();
    expect(await auth.ownerEmail()).toBeNull();
  });

  it('is not the email of the key before: a new key is asked again', async () => {
    zernio.me = { status: 200, body: { name: 'Ana Example', email: 'ana@example.com' } };
    await signInWith(KEY);
    expect(await auth.ownerEmail()).toBe('ana@example.com');
    const { storeZernioKey } = await import('@madison/core/madison/secrets/zernio-key');
    zernio.me = { status: 200, body: { name: 'Pat Example', email: 'pat@example.com' } };
    await storeZernioKey(db, OTHER_KEY, { MADISON_SECRET_KEY: SECRET });
    expect(await auth.ownerEmail()).toBe('pat@example.com');
  });

  it('does not make every page wait for a Zernio that does not answer: it asks again after 30 seconds', async () => {
    zernio.me = { status: 500, body: { error: 'down' } };
    await signInWith(KEY);
    zernio.calls = [];
    expect(await auth.ownerEmail()).toBeNull();
    expect(await auth.ownerEmail()).toBeNull();
    expect(zernio.calls).toEqual(['/api/v1/users/me']);
    zernio.me = { status: 200, body: { name: 'Ana Example', email: 'ana@example.com' } };
    const { readOwnerEmail } = await import('../owner-email');
    expect(await readOwnerEmail(KEY, Date.now() + 31 * 1000)).toBe('ana@example.com');
  });

  it('keeps what it knew when Zernio does not answer', async () => {
    zernio.me = { status: 200, body: { name: 'Ana Example', email: 'ana@example.com' } };
    await signInWith(KEY);
    expect(await auth.ownerEmail()).toBe('ana@example.com');
    zernio.me = { status: 500, body: { error: 'down' } };
    const { readOwnerEmail } = await import('../owner-email');
    expect(await readOwnerEmail(KEY, Date.now() + 11 * 60 * 1000)).toBe('ana@example.com');
  });
});

describe('ending the other sessions after a key change', () => {
  it('keeps the session of this request and ends every other one', async () => {
    const first = await signInWith(KEY);
    const second = await signInWith(KEY);
    const third = await signInWith(KEY);
    expect(await db.select().from(madisonAuthSessions)).toHaveLength(3);
    h.headers = { cookie: cookieHeader(second), host: HOST };
    await auth.endOtherSessions();
    expect(await db.select().from(madisonAuthSessions)).toHaveLength(1);
    await expect(callAs(cookieHeader(second))).resolves.toMatchObject({ email: 'local-owner' });
    await expect(callAs(cookieHeader(first))).rejects.toMatchObject({ status: 401 });
    await expect(callAs(cookieHeader(third))).rejects.toMatchObject({ status: 401 });
  });

  it('ends them all when the request has no session', async () => {
    await signInWith(KEY);
    h.headers = { cookie: '', host: HOST };
    await auth.endOtherSessions();
    expect(await db.select().from(madisonAuthSessions)).toEqual([]);
  });
});

describe('where it answers', () => {
  it.each([
    ['another host', { host: 'madison.example.com' }],
    ['a network address', { host: '192.168.1.5:3000' }],
    ['a tunnel', { 'x-forwarded-for': '203.0.113.9' }],
    ['a proxy with https', { 'x-forwarded-proto': 'https' }],
    ['a proxy that names the visitor', { 'tailscale-user-login': 'ana@example.com' }],
    ['another site (an Origin that is not the Host)', { origin: 'https://evil.example' }],
    ['another port of this computer', { origin: 'http://127.0.0.1:4000' }],
  ])('refuses %s, and checks, stores and creates nothing', async (_name, headers) => {
    const answer = await signInWith(KEY, headers as Record<string, string>);
    expect(answer.status).toBe(403);
    expect(await answer.json()).toMatchObject({ code: 'not_local' });
    expect(answer.headers.getSetCookie()).toEqual([]);
    expect(zernio.calls).toEqual([]);
    expect(await users()).toEqual([]);
    expect(await secrets()).toEqual([]);
  });

  it('refuses every /api/auth route that is not local, not only the login', async () => {
    for (const path of ['/get-session', '/sign-out', '/list-sessions']) {
      const answer = await auth
        .getAuth()
        .handler(new Request(`http://${HOST}/api/auth${path}`, { headers: { host: 'madison.example.com' } }));
      expect(answer.status, path).toBe(403);
    }
  });

  it('refuses a wrong key at another host with the same answer as a right one, so a guess learns nothing', async () => {
    await signInWith(KEY);
    const [right, wrong] = await Promise.all([
      signInWith(KEY, { host: 'madison.example.com' }),
      signInWith(OTHER_KEY, { host: 'madison.example.com' }),
    ]);
    expect([right.status, wrong.status]).toEqual([403, 403]);
    expect(await right.json()).toEqual(await wrong.json());
  });

  it('refuses the owner’s own session at another host', async () => {
    const cookie = cookieHeader(await signInWith(KEY));
    await expect(callAs(cookie, 'madison.example.com')).rejects.toMatchObject({ status: 403 });
    await expect(openAs(cookie, 'madison.example.com')).rejects.toThrow('redirect /?error=not_local');
  });

  it('refuses everything when the app does not know that it listens on loopback only', async () => {
    const cookie = cookieHeader(await signInWith(KEY));
    const port = process.env.PORT!;
    vi.stubEnv('PORT', '');
    expect(await (await signInWith(KEY)).json()).toMatchObject({ code: 'open_to_network' });
    await expect(callAs(cookie)).rejects.toMatchObject({ status: 403 });
    vi.stubEnv('PORT', port);
  });

  it('prints no login link in the terminal: there is none', async () => {
    await signInWith(KEY);
    expect(terminal).not.toHaveBeenCalled();
  });
});

describe('the key is nowhere but in the request that typed it', () => {
  it('is in no answer, cookie, log line or terminal line, whether it is right, wrong or refused', async () => {
    const seen: string[] = [];
    const take = async (answer: Response) =>
      seen.push(await answer.text(), ...answer.headers.getSetCookie(), JSON.stringify([...answer.headers]));
    await take(await signInWith('zk_made_up_by_somebody_0123456789'));
    fakeFetch.mockRejectedValueOnce(new Error(`offline ${KEY}`));
    await take(await signInWith(KEY));
    await take(await signInWith(KEY));
    await take(await signInWith(KEY));
    await take(await signInWith(OTHER_KEY));
    await take(await post('/sign-in/local', {}, { key: 5 }));
    await take(await signInWith(KEY, { host: 'madison.example.com' }));
    for (const secret of [KEY, OTHER_KEY, 'zk_made_up_by_somebody_0123456789']) {
      expect(seen.join('\n')).not.toContain(secret);
      expect(everythingWritten()).not.toContain(secret);
    }
  });

  it('is not in the session, the user or the database, in clear', async () => {
    await signInWith(KEY);
    expect(JSON.stringify([await users(), await db.select().from(madisonAuthSessions), await secrets()])).not.toContain(KEY);
  });
});

describe('who is the owner', () => {
  it('makes its own user for an older Madison when the key is in the settings, and the old user has no way in', async () => {
    const now = new Date();
    await db
      .insert(madisonAuthUsers)
      .values({ id: 'old-owner', name: 'Pat', email: 'pat@example.com', emailVerified: true, createdAt: now, updatedAt: now });
    await db.insert(madisonChatSessions).values({ id: 'a'.repeat(24), userEmail: 'pat@example.com', workspaceId: 'zernio' });
    await db
      .insert(madisonChatRoutines)
      .values({ id: 'b'.repeat(24), name: 'Daily', prompt: 'Look', userEmail: 'pat@example.com', workspaceId: 'zernio' });
    await db.insert(madisonChatReports).values({
      id: 'c'.repeat(24),
      sessionId: 'a'.repeat(24),
      title: 'R',
      blocks: [],
      createdByEmail: 'pat@example.com',
      workspaceId: 'zernio',
    });
    await start({ ZERNIO_API_KEY: KEY });
    const answer = await signInWith(KEY);
    expect(answer.status).toBe(200);
    expect((await users()).map(({ email }) => email).sort()).toEqual(['local-owner', 'pat@example.com']);
    // The agent actions check the email of the chat against the staff rule, so the old work moves to the owner.
    expect((await db.select().from(madisonChatSessions)).map((row) => row.userEmail)).toEqual(['local-owner']);
    expect((await db.select().from(madisonChatRoutines)).map((row) => row.userEmail)).toEqual(['local-owner']);
    expect((await db.select().from(madisonChatReports)).map((row) => row.createdByEmail)).toEqual(['local-owner']);
    await expect(callAs(cookieHeader(answer))).resolves.toMatchObject({ email: 'local-owner' });
  });

  it('moves old work to the owner at a later login too, so a failed move is done the next time', async () => {
    expect((await signInWith(KEY)).status).toBe(200);
    await db.insert(madisonChatSessions).values({ id: 'd'.repeat(24), userEmail: 'pat@example.com', workspaceId: 'zernio' });
    expect((await signInWith(KEY)).status).toBe(200);
    expect((await db.select().from(madisonChatSessions)).map((row) => row.userEmail)).toEqual(['local-owner']);
  });

  it('asks for a login without a session', async () => {
    await expect(callAs('')).rejects.toMatchObject({ status: 401, message: 'Log in first' });
    await expect(openAs('')).rejects.toThrow('redirect /?error=signed_out');
  });

  it('needs no owner email in the settings, and does not look at one', async () => {
    await start({ MADISON_OWNER_EMAIL: 'pat@example.com' });
    expect((await signInWith(KEY)).status).toBe(200);
    expect(await users()).toMatchObject([{ email: 'local-owner' }]);
  });

  it('needs a secret for its sessions', async () => {
    await start({ BETTER_AUTH_SECRET: 'short' });
    expect(() => auth.getAuth()).toThrow('check BETTER_AUTH_SECRET');
  });

  it('sets a cookie that a browser sends back over plain http', async () => {
    const cookies = (await signInWith(KEY)).headers.getSetCookie();
    expect(cookies.join()).toContain('better-auth.session_token=');
    expect(cookies.join()).not.toMatch(/;\s*Secure/i);
  });

  it('has no Log in with Zernio', async () => {
    expect((await post('/sign-in/social', {}, { provider: 'zernio', callbackURL: '/' })).status).toBe(404);
  });
});

describe('Log in with Zernio', () => {
  it.each(['', 'zernio', 'LOCAL'])('has no local login (MADISON_AUTH %j)', async (mode) => {
    await start({
      MADISON_AUTH: mode,
      ZERNIO_URL: 'https://zernio.com',
      ZERNIO_OAUTH_CLIENT_ID: 'id',
      ZERNIO_OAUTH_CLIENT_SECRET: 'secret',
      BETTER_AUTH_URL: `http://${HOST}`,
    });
    expect((await post('/sign-in/local', {}, { key: KEY })).status).toBe(404);
    expect(await users()).toEqual([]);
    expect(zernio.calls).toEqual([]);
  });
});

describe('the name of the owner', () => {
  const name = async () => (await users())[0]?.name;

  it('is read again at every login, and a changed name shows in the session', async () => {
    await signInWith(KEY);
    expect(await name()).toBe('Ana Example');
    zernio.me = { status: 200, body: { name: 'Ana Renamed' } };
    const answer = await signInWith(KEY);
    expect(await name()).toBe('Ana Renamed');
    await expect(callAs(cookieHeader(answer))).resolves.toMatchObject({ name: 'Ana Renamed' });
    await expect(openAs(cookieHeader(answer))).resolves.toMatchObject({ name: 'Ana Renamed' });
  });

  it('replaces a name that an older version took from a profile', async () => {
    await signInWith(KEY);
    await db.update(madisonAuthUsers).set({ name: 'A Brand Profile' });
    await signInWith(KEY);
    expect(await name()).toBe('Ana Example');
  });

  it.each([
    ['Zernio answers with an error', () => (zernio.me = { status: 500, body: { error: 'down' } })],
    ['Zernio gives no name', () => (zernio.me = { status: 200, body: { name: ' ' } })],
  ])('stays the same when %s at a later login, which still works', async (_name, set) => {
    await signInWith(KEY);
    set();
    expect((await signInWith(KEY)).status).toBe(200);
    expect(await name()).toBe('Ana Example');
  });

  it('has the profile picture of the person, from the first login on, and follows Zernio at the next ones, also to none', async () => {
    const picture = (url: string | null) => (zernio.me = { status: 200, body: { name: 'Ana Example', ...(url ? { image: url } : {}) } });
    const image = async () => (await users())[0]?.image ?? null;
    picture('https://pics.example.test/one.png');
    await signInWith(KEY);
    expect(await image()).toBe('https://pics.example.test/one.png');
    picture('https://pics.example.test/two.png');
    const answer = await signInWith(KEY);
    expect(await image()).toBe('https://pics.example.test/two.png');
    await expect(callAs(cookieHeader(answer))).resolves.toMatchObject({ image: 'https://pics.example.test/two.png' });
    // No answer keeps it; an answer without one takes it away; a picture that is no https address is none.
    zernio.me = { status: 500, body: {} };
    await signInWith(KEY);
    expect(await image()).toBe('https://pics.example.test/two.png');
    picture(null);
    await signInWith(KEY);
    expect(await image()).toBeNull();
    picture('http://pics.example.test/plain.png');
    await signInWith(KEY);
    expect(await image()).toBeNull();
  });

  it('is changed by the new key, when the key is changed in the settings, and not by a key that is no longer on file', async () => {
    await signInWith(KEY);
    await start({ ZERNIO_API_KEY: OTHER_KEY });
    const { refreshOwnerName } = await import('../local-auth');
    zernio.me = { status: 200, body: { name: 'Bo Example' } };
    expect(await refreshOwnerName(db, OTHER_KEY)).toBe('Bo Example');
    expect(await name()).toBe('Bo Example');
    // A login with the old key that was still waiting for Zernio when the key changed must not undo it.
    zernio.me = { status: 200, body: { name: 'Ana Example' } };
    expect(await refreshOwnerName(db, KEY)).toBeNull();
    expect(await name()).toBe('Bo Example');
  });

  it('is left alone, and nothing throws, when Zernio does not answer or there is no owner', async () => {
    await signInWith(KEY);
    const { refreshOwnerName } = await import('../local-auth');
    zernio.me = { status: 500, body: {} };
    expect(await refreshOwnerName(db, KEY)).toBeNull();
    await db.delete(madisonAuthUsers);
    zernio.me = { status: 200, body: { name: 'Bo Example' } };
    expect(await refreshOwnerName(db, KEY)).toBe('Bo Example');
    expect(await users()).toEqual([]);
  });

  it('does not make a login wait long when Zernio is slow', async () => {
    await signInWith(KEY);
    fakeFetch.mockImplementationOnce(
      (_input, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))),
    );
    const started = Date.now();
    expect((await signInWith(KEY)).status).toBe(200);
    expect(Date.now() - started).toBeLessThan(3500);
    expect(await name()).toBe('Ana Example');
  });

  it('is asked with the key in the header only, and the key is in no log', async () => {
    await signInWith(KEY);
    await signInWith(KEY);
    const calls = fakeFetch.mock.calls.filter(([input]) => new URL(String(input)).pathname === '/api/v1/users/me');
    expect(calls).toHaveLength(1 + 1);
    for (const [input] of calls) expect(String(input)).not.toContain(KEY);
    expect(everythingWritten()).not.toContain(KEY);
  });
});
