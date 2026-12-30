import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// What a person reads when Zernio refuses the login of an ad platform by rights: at the start of the login, and on the way back from it.
// The routes, the stored Zernio login and the role of the person are real, on the real migrations and under row-level security.

const h = vi.hoisted(() => ({ db: null as unknown, open: null as unknown as AsyncLocalStorage<unknown>, staff: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('next/headers', () => ({ cookies: async () => ({ has: () => false }) }));
vi.mock('@madison/core/madison/workspace-active', () => ({ requireActiveWorkspace: async () => {} }));
vi.mock('@/libs/auth', async (actual) => ({ ...(await actual<typeof import('@/libs/auth')>()), requireStaffApi: h.staff }));
vi.mock('@madison/core/db/client', async (actual) => {
  const { sql } = await import('drizzle-orm');
  type Handle = { execute: (query: unknown) => Promise<unknown>; transaction: (run: (tx: Handle) => Promise<unknown>) => Promise<unknown> };
  const inWorkspace = (workspaceId: string, run: (db: unknown) => Promise<unknown>) => {
    const joined = h.open.getStore();
    if (joined) return run(joined);
    return (h.db as Handle).transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.workspace_id', ${workspaceId}, true)`);
      return h.open.run(tx, () => run(tx));
    });
  };
  return {
    ...(await actual<typeof import('@madison/core/db/client')>()),
    getDb: () => h.open.getStore() ?? h.db,
    inWorkspaceTransaction: () => h.open.getStore() !== undefined,
    withRequestWorkspace: (workspaceId: string, run: () => Promise<unknown>) => inWorkspace(workspaceId, run),
    withWorkspace: inWorkspace,
  };
});

import { tenantStatements } from '@madison/core/db/roles';
import { installWorkspaceId } from '@madison/core/madison/active-workspace';
import { saveReadOnlyChoice } from '@madison/core/madison/repositories/read-only-choice.repository';
import { loadZernioKey } from '@madison/core/madison/secrets/zernio-key';
import type { MadisonDb } from '@madison/core/madison/types';
import { type ZernioLogin, storeZernioLogin } from '@madison/core/madison/zernio-login/login';
import type { LockingDb } from '@madison/core/madison/zernio-login/lock';

import { GET, POST } from '../connect/route';

const TO_ALLOW = 'To allow changes, choose “Read and write” for “Ads” and “Accounts and profiles” in Zernio.';
const NO_RIGHT = 'Zernio did not allow this for your Zernio login. Ask an owner of your Zernio workspace.';
const CHOSEN = 'Madison can still only view your ads, because the owner chose “View only” in Settings.';
const READS = 'accounts:read ads:read email';
const WRITES = 'accounts:read accounts:write ads:read ads:write email';
const ID = 'd'.repeat(24);
const SECRET = 'a-test-secret-of-at-least-32-characters-0000';

const client = new PGlite();
const db = drizzle(client, { casing: 'snake_case' });

/** The calls that the fake Zernio got, and how it answers the start of a login. */
let asked: string[];
let refusesStart: boolean;
let hasProfile: boolean;
/** What happens while Zernio is asked for the login. */
let meanwhileAsked: () => Promise<unknown>;
const refused = (code: string) => Response.json({ error: { code, type: 'x', message: 'Words of Zernio' } }, { status: 403 });
const list = (data: object[]) => Response.json({ data, pagination: { nextCursor: null, hasMore: false } });
const fakeZernio = async (input: RequestInfo | URL, init?: RequestInit) => {
  const call = `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`;
  asked.push(call);
  const connection = { id: ID, status: 'awaiting_authorization', authUrl: 'https://login.example/start' };
  switch (call) {
    case 'GET /v2/account-health':
      return list([]);
    case 'GET /v2/profiles':
      return list(hasProfile ? [{ id: 'p', isDefault: true }] : []);
    case 'POST /v2/profiles':
      return refused('insufficient_permissions');
    case 'POST /v2/connections':
      await meanwhileAsked();
      return refusesStart ? refused('insufficient_permissions') : Response.json(connection);
    case `GET /v2/connections/${ID}`:
      return Response.json({ ...connection, status: 'failed', error: { code: 'access_denied', message: 'Words of Zernio' } });
  }
  throw new Error(`no fake for ${call}`);
};

async function asAdmin<T>(run: () => Promise<T>): Promise<T> {
  await client.query('reset role');
  try {
    return await run();
  } finally {
    await client.query('set role madison_app');
  }
}
const inWorkspace = (workspaceId: string, run: (tx: LockingDb & MadisonDb) => Promise<unknown>) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.workspace_id', ${workspaceId}, true)`);
    await run(tx as unknown as LockingDb & MadisonDb);
  });
/** The Zernio login of the workspace, with these rights. */
const logIn = (workspaceId: string, scope: string) =>
  inWorkspace(workspaceId, (tx) => {
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    const login: ZernioLogin = {
      consent: 'consent-1',
      clientId: 'madison',
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      accessExpiresAt: at(60),
      refreshedAt: at(0),
      scope,
      zernioUserId: 'a'.repeat(24),
      zernioWorkspaceId: 'zw-1',
      zernioWorkspaceName: 'Acme',
      connectedBy: 'ada',
      connectedAt: at(0),
      reconnectSince: null,
      failure: null,
      renewingUntil: null,
    };
    return storeZernioLogin(tx, workspaceId, login, process.env);
  });
const chooseViewOnly = (workspaceId: string) =>
  inWorkspace(workspaceId, (tx) => saveReadOnlyChoice(tx, workspaceId, { since: '2026-12-21T12:00:00.000Z', zernioWorkspaceId: 'zw-1' }));

beforeAll(async () => {
  h.db = db;
  h.open = new AsyncLocalStorage();
  await client.exec(`create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;`);
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../../../../../packages/core/drizzle', import.meta.url)) });
  await client.exec(`grant select, insert, update, delete on all tables in schema public to madison_app;`);
  await client.exec(`grant usage, select on all sequences in schema public to madison_app;`);
  for (const statement of tenantStatements([])) await client.exec(statement);
  await client.exec(`
    insert into madison_workspaces (id, name, slug, created_at, updated_at)
      select w, w, w, now(), now() from unnest(array['hosted', '${installWorkspaceId()}']) w;
    insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at)
      values ('ada', 'Ada', 'ada@example.org', true, now(), now());
    insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values ('m', 'hosted', 'ada', 'owner', now(), now());`);
  await client.query('set role madison_app');
}, 60_000);
beforeEach(async () => {
  asked = [];
  refusesStart = true;
  hasProfile = true;
  meanwhileAsked = async () => {};
  vi.stubGlobal('fetch', vi.fn(fakeZernio));
  vi.stubEnv('MADISON_SECRET_KEY', 'ab'.repeat(32));
  vi.stubEnv('ZERNIO_URL', 'https://zernio.test');
  vi.stubEnv('ZERNIO_API_KEY', '');
  await asAdmin(() =>
    client.exec(`delete from madison_secrets; delete from madison_state; update madison_members set role = 'owner' where user_id = 'ada';`),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** The two moments of a refusal, as the page gets them: the text, and the way on. At the start, `reason` tells the page what to say first. */
function person(site: string) {
  const host = new URL(site).host;
  const start = (from: 'setup' | 'accounts') =>
    POST(
      new Request(`${site}/api/setup/connect`, {
        method: 'POST',
        headers: { host, origin: site },
        body: JSON.stringify({ platform: 'google', from }),
      }),
    );
  return {
    async starts(from: 'setup' | 'accounts') {
      const response = await start(from);
      const { error, details } = await response.json();
      return { status: response.status, text: error, page: details?.zernioPage, reason: details?.reason };
    },
    async comesBack(from: 'setup' | 'accounts', meanwhile = async () => {}) {
      refusesStart = false;
      const started = await start(from);
      const { state } = await started.json();
      await meanwhile();
      const cookie = started.headers.get('set-cookie')?.split(';')[0] ?? '';
      const { status, message, zernioPage } = await (
        await GET(new Request(`${site}/api/setup/connect?state=${state}`, { headers: { host, cookie } }))
      ).json();
      return { status, text: message, page: zernioPage };
    },
  };
}

const FROM = ['setup', 'accounts'] as const;

describe.each(FROM)('hosted, from %s', (from) => {
  const ada = person('https://app.example.org');
  beforeEach(() => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('BETTER_AUTH_URL', 'https://app.example.org');
    vi.stubEnv('BETTER_AUTH_SECRET', SECRET);
    for (const name of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'TURNSTILE_SECRET_KEY', 'TURNSTILE_SITE_KEY']) vi.stubEnv(name, 'test');
    h.staff.mockResolvedValue({ workspaceId: 'hosted', userId: 'ada', email: 'ada@example.org' });
  });

  it.each([
    ['may only read', READS, TO_ALLOW, 'allow'],
    ['may write in ads only', `${READS} ads:write`, TO_ALLOW, 'allow'],
    ['may write in accounts only', `${READS} accounts:write`, TO_ALLOW, 'allow'],
    ['may write', WRITES, NO_RIGHT, 'rights'],
  ])('an owner whose Zernio login %s', async (_name, scope, text, page) => {
    await logIn('hosted', scope);
    expect(await ada.starts(from)).toEqual({ status: 409, text, page, reason: 'by_rights' });
    // Zernio decides: it was asked for the login, and nothing after its answer.
    expect(asked).toEqual(['GET /v2/account-health', 'GET /v2/profiles', 'POST /v2/connections']);
    asked = [];
    expect(await ada.comesBack(from)).toEqual({ status: 'failed', text, page });
    expect(asked.slice(3)).toEqual([`GET /v2/connections/${ID}`]);
  });

  it('an owner who chose “View only” reads whose choice it is', async () => {
    await logIn('hosted', READS);
    await chooseViewOnly('hosted');
    const said = { text: `${CHOSEN} ${TO_ALLOW}`, page: 'allow' };
    expect(await ada.starts(from)).toEqual({ status: 409, ...said, reason: 'by_rights' });
    expect(await ada.comesBack(from)).toEqual({ status: 'failed', ...said });
  });

  it.each([
    ['may only read', READS],
    ['may write', WRITES],
  ])('a person who is a member now, back with a login that %s, reads whom to ask and gets no button', async (_name, scope) => {
    await logIn('hosted', scope);
    const back = await ada.comesBack(from, () =>
      asAdmin(async () => void (await client.exec(`update madison_members set role = 'member' where user_id = 'ada'`))),
    );
    expect(back).toEqual({ status: 'failed', text: NO_RIGHT, page: undefined });
  });

  it('a person who is made a member while the login starts reads whom to ask, and the page still knows that it is by rights', async () => {
    await logIn('hosted', READS);
    // In the transaction of the request, which holds the only connection of this database.
    const inRequest = () => h.open.getStore() as { execute: (query: unknown) => Promise<unknown> };
    meanwhileAsked = () => inRequest().execute(sql`update madison_members set role = 'member' where user_id = 'ada'`);
    expect(await ada.starts(from)).toEqual({ status: 409, text: NO_RIGHT, page: undefined, reason: 'by_rights' });
  });

  it('a workspace with no profile: a login that may only read is told so, and one that may write to make the profile', async () => {
    hasProfile = false;
    await logIn('hosted', READS);
    expect(await ada.starts(from)).toEqual({ status: 409, text: TO_ALLOW, page: 'allow', reason: 'by_rights' });
    await logIn('hosted', WRITES);
    expect(await ada.starts(from)).toMatchObject({
      text: expect.stringMatching(/^Your Zernio workspace has no profile\./),
      page: 'profiles',
      reason: undefined,
    });
  });
});

describe.each(FROM)('self-hosted, from %s', (from) => {
  const owner = person('http://127.0.0.1:3000');
  // Its database is its own, with no row-level security.
  afterEach(async () => void (await client.query('set role madison_app')));
  beforeEach(async () => {
    await client.query('reset role');
    vi.stubEnv('MADISON_MODE', '');
    vi.stubEnv('MADISON_AUTH', 'local');
    h.staff.mockResolvedValue({ workspaceId: installWorkspaceId(), userId: 'ada', email: 'ada@example.org' });
  });

  it.each([
    ['may only read', READS, TO_ALLOW, 'settingsAllow'],
    ['may write', WRITES, NO_RIGHT, 'settingsRights'],
  ])('its owner, whose Zernio login %s', async (_name, scope, text, page) => {
    await logIn(installWorkspaceId(), scope);
    await loadZernioKey(() => db as unknown as MadisonDb, process.env);
    expect(await owner.starts(from)).toEqual({ status: 409, text, page, reason: 'by_rights' });
    expect(await owner.comesBack(from)).toEqual({ status: 'failed', text, page });
  });

  it.each([
    ['alone', null],
    ['beside a stored login that may only read, which Madison does not use then', READS],
  ])('a key says nothing of its rights: first what to choose, then whom to ask; %s', async (_name, scope) => {
    if (scope) await logIn(installWorkspaceId(), scope);
    vi.stubEnv('ZERNIO_API_KEY', 'a-made-up-key');
    const said = { text: `${TO_ALLOW} ${NO_RIGHT}`, page: 'settingsRights' };
    expect(await owner.starts(from)).toEqual({ status: 409, ...said, reason: 'by_rights' });
    expect(await owner.comesBack(from)).toEqual({ status: 'failed', ...said });
  });

  it('a login that cannot be read now is not known either', async () => {
    await logIn(installWorkspaceId(), READS);
    await loadZernioKey(() => db as unknown as MadisonDb, process.env);
    vi.stubEnv('MADISON_SECRET_KEY', 'cd'.repeat(32));
    expect(await owner.starts(from)).toEqual({ status: 409, text: `${TO_ALLOW} ${NO_RIGHT}`, page: 'settingsRights', reason: 'by_rights' });
  });
});
