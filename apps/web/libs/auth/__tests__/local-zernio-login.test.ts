import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type Database,
  madisonAppKeys,
  madisonAudit,
  madisonAuthSessions,
  madisonAuthUsers,
  madisonOwnRules,
  madisonSecrets,
} from '@madison/core/db';
import { activeWorkspaceId } from '@madison/core/madison/active-workspace';
import { createAppKey } from '@madison/core/madison/app-keys/app-keys';
import type { InstallLook } from '@madison/core/madison/zernio-login/install-owner';
import { loginTransaction } from '@madison/core/madison/zernio-login/install-token';
import { readZernioLogin, storeZernioLogin, type ZernioLogin } from '@madison/core/madison/zernio-login/login';
import { setStoredZernioKey, zernioApiKey } from '@madison/core/zernio-api';

import { cookieHeader, createTestDatabase } from './sign-in-harness';

// "Log in with Zernio" of a self-hosted Madison: the real routes on the real tables, with a made-up Zernio that keeps its clients,
// codes and tokens, as the real one does.
const h = vi.hoisted(() => ({
  db: undefined as unknown,
  headers: {} as Record<string, string>,
  log: vi.fn(),
  failsWithLogin: false,
  accounts: null as [] | null,
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers(h.headers), cookies: async () => ({ set: () => {} }) }));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => h.db }));
vi.mock('@madison/core/logger', () => ({ logger: { info: h.log, warn: h.log, error: h.log, debug: h.log } }));
vi.mock('@madison/core/madison/active-workspace', async (original) => {
  const real = await original<typeof import('@madison/core/madison/active-workspace')>();
  const activeCompanyConfig = () => (h.accounts ? { ...real.activeCompanyConfig(), accounts: h.accounts } : real.activeCompanyConfig());
  return { ...real, activeCompanyConfig };
});
// The look at the stored credential fails from the moment that a login is stored: a database that stops right after the switch.
vi.mock('@madison/core/madison/secrets/zernio-key', async (original) => {
  const real = await original<typeof import('@madison/core/madison/secrets/zernio-key')>();
  const loadZernioKey: typeof real.loadZernioKey = async (...given) => {
    const status = await real.loadZernioKey(...given);
    if (h.failsWithLogin && status.source === 'login') throw new Error('the database stopped');
    return status;
  };
  return { ...real, loadZernioKey };
});
vi.mock('@madison/core/madison/services/agent-client', () => ({ tellAgentZernioKeyChanged: async () => true }));

/** The address of this Madison: its port is the one that it listens on. */
let HOST: string;
const SITE = 'https://zernio.test';
const SECRET = 'ab'.repeat(32);
let CALLBACK: string;
const FULL = 'accounts:read accounts:write ads:read ads:write email';
const READ_ONLY = 'accounts:read ads:read email';
const ANAS_KEY = 'zk_typed_by_ana_who_is_the_owner';
const BENS_KEY = 'zk_typed_by_ben_of_another_account';

type Person = { id: string; workspace: string };
const FULL_KEY = { permission: 'read-write', scope: 'full', disabledResourceGroups: [] as string[], restricted: false };
const ANA: Person = { id: 'ana', workspace: 'w1' };
const BEN: Person = { id: 'ben', workspace: 'w1' };

let db: Database;
let server: Server;
let auth: typeof import('../index');

/** The made-up Zernio. */
const zernio = {
  clients: new Set<string>(),
  codes: new Map<string, { person: Person; scope: string; client: string; challenge: string; redirectUri: string }>(),
  /** Access and refresh tokens, by their text. */
  tokens: new Map<string, { person: Person; scope: string; grant: string }>(),
  keys: new Map<string, Person>(),
  /** What a key may do, when it is not a full one. */
  limits: new Map<string, Partial<typeof FULL_KEY>>(),
  registrations: [] as Record<string, unknown>[],
  down: false,
  count: 0,
  /** Runs once, before Zernio answers whose this token or key is. */
  meanwhile: null as { asked: string; run: () => Promise<unknown> } | null,
};
const grants = () => new Set([...zernio.tokens.values()].map(({ grant, person }) => `${person.id}:${grant}`)).size;
const owned = (request: Request): { person: Person } | undefined => {
  const text = request.headers.get('authorization')?.replace('Bearer ', '') ?? '';
  const key = zernio.keys.get(text);
  return key ? { person: key } : text.startsWith('access') ? zernio.tokens.get(text) : undefined;
};
const invalid = (error: string) => Response.json({ error }, { status: 400 });

async function answer(request: Request): Promise<Response> {
  if (zernio.down) throw new Error('offline');
  const { pathname } = new URL(request.url);
  if (pathname === '/api/oauth/register') {
    const body = (await request.json()) as Record<string, unknown>;
    zernio.registrations.push(body);
    const clientId = `client-${++zernio.count}`;
    zernio.clients.add(clientId);
    return Response.json({ client_id: clientId }, { status: 201 });
  }
  if (pathname === '/api/oauth/token' || pathname === '/api/oauth/revoke') {
    expect(request.headers.has('authorization')).toBe(false);
    const form = new URLSearchParams(await request.text());
    if (!zernio.clients.has(form.get('client_id') ?? '')) return invalid('invalid_client');
    if (pathname === '/api/oauth/revoke') {
      const grant = zernio.tokens.get(form.get('token') ?? '')?.grant;
      for (const [text, token] of zernio.tokens) if (token.grant === grant) zernio.tokens.delete(text);
      return Response.json({});
    }
    const code = zernio.codes.get(form.get('code') ?? '');
    const challenge = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    if (!code || code.client !== form.get('client_id') || code.redirectUri !== form.get('redirect_uri') || code.challenge !== challenge)
      return invalid('invalid_grant');
    zernio.codes.delete(form.get('code')!);
    const grant = `g${++zernio.count}`;
    const { person, scope } = code;
    for (const kind of ['access', 'refresh']) zernio.tokens.set(`${kind}-${grant}`, { person, scope, grant });
    return Response.json({ access_token: `access-${grant}`, refresh_token: `refresh-${grant}`, expires_in: 3600, scope });
  }
  if (pathname === '/v2/auth/verify' && zernio.meanwhile && request.headers.get('authorization') === `Bearer ${zernio.meanwhile.asked}`) {
    const { run } = zernio.meanwhile;
    zernio.meanwhile = null;
    await run();
  }
  const who = owned(request);
  if (!who) return Response.json({ error: 'no' }, { status: 401 });
  const { id, workspace } = who.person;
  const typed = request.headers.get('authorization')!.replace('Bearer ', '');
  const { restricted, ...about } = { ...FULL_KEY, ...zernio.limits.get(typed) };
  if (pathname === '/api/oauth/userinfo')
    return Response.json({ sub: id, name: `${id} Example`, email: `${id}@mail.test`, email_verified: true });
  if (pathname === '/v2/auth/verify')
    return Response.json({
      user: { id },
      workspace: { id: workspace, name: `Workspace ${workspace}` },
      key: zernio.keys.has(typed) ? about : null,
      access: { restricted },
    });
  if (pathname === '/api/v1/users/me') return Response.json({ _id: id, name: `${id} Example` });
  if (pathname === '/v2/account-health') return Response.json({ data: [] });
  if (/^\/v2\/accounts\/[^/]+\/health$/.test(pathname)) return Response.json({ error: { code: 'resource_not_found' } }, { status: 404 });
  return new Response('not found', { status: 404 });
}

/** The app as it starts: a restart keeps the database and nothing else. */
async function start(settings: Record<string, string> = {}) {
  vi.resetModules();
  setStoredZernioKey(null);
  for (const [name, value] of Object.entries({
    MADISON_AUTH: 'local',
    BETTER_AUTH_SECRET: 's'.repeat(40),
    MADISON_SECRET_KEY: SECRET,
    ZERNIO_API_KEY: '',
    ZERNIO_RULES_API_KEY: '',
    ZERNIO_STAFF_API_KEY: '',
    ZERNIO_URL: SITE,
    ...settings,
  }))
    vi.stubEnv(name, value);
  auth = await import('../index');
}

beforeAll(async () => {
  db = await createTestDatabase();
  h.db = db;
  server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  HOST = `127.0.0.1:${port}`;
  CALLBACK = `http://${HOST}/api/auth/zernio/callback`;
  vi.stubEnv('PORT', String(port));
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  server.close();
});
beforeEach(async () => {
  await db.delete(madisonAuthUsers);
  await db.delete(madisonSecrets);
  await db.delete(madisonAudit);
  await db.delete(madisonOwnRules);
  h.accounts = null;
  Object.assign(zernio, { registrations: [], down: false, meanwhile: null });
  for (const store of [zernio.clients, zernio.codes, zernio.tokens, zernio.keys, zernio.limits]) store.clear();
  zernio.keys.set(ANAS_KEY, ANA).set(BENS_KEY, BEN);
  h.log.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => answer(new Request(input, init))),
  );
  await start();
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  auth.getAuth().handler(
    new Request(`http://${HOST}/api/auth${path}`, {
      method: 'POST',
      headers: { host: HOST, origin: `http://${HOST}`, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
  );
const press = (from = 'sign-in', cookie = '') => post('/zernio/start', { from }, cookie ? { cookie } : {});
const typeKey = (key: string) => post('/sign-in/local', { key });

type Consent = { person: Person; scope?: string };
/** Zernio's page: the person says yes, and it sends the browser back with a code. Gives the address of the way back. */
function sayYes(url: string, { person, scope }: Consent): URL {
  const asked = new URL(url).searchParams;
  const code = `code-${++zernio.count}`;
  zernio.codes.set(code, {
    person,
    scope: scope ?? asked.get('scope')!,
    client: asked.get('client_id')!,
    challenge: asked.get('code_challenge')!,
    redirectUri: asked.get('redirect_uri')!,
  });
  const back = new URL(asked.get('redirect_uri')!);
  back.search = new URLSearchParams({ code, state: asked.get('state')!, iss: SITE }).toString();
  return back;
}
const comeBack = (to: URL | string, cookie: string) =>
  auth.getAuth().handler(new Request(to, { headers: { host: HOST, ...(cookie ? { cookie } : {}) } }));
const landing = (response: Response) => response.headers.get('location');

/** The cookies that a browser keeps: not the ones that the answer takes away. */
const kept = (response: Response) =>
  cookieHeader(response)
    .split('; ')
    .filter((cookie) => !cookie.endsWith('='))
    .join('; ');

async function connect(consent: Consent, { from = 'sign-in', session = '' }: { from?: string; session?: string } = {}) {
  const started = await press(from, session);
  expect(started.status).toBe(200);
  const { url } = (await started.json()) as { url: string };
  const cookie = [session, cookieHeader(started)].filter(Boolean).join('; ');
  const response = await comeBack(sayYes(url, consent), cookie);
  return { response, url: new URL(url), to: landing(response), session: kept(response) };
}

const call = (cookie: string) => {
  h.headers = { cookie, host: HOST };
  return auth.requireStaffApi();
};
const stored = () => readZernioLogin(db, activeWorkspaceId(), { MADISON_SECRET_KEY: SECRET });
async function changeLogin(change: Partial<ZernioLogin>): Promise<void> {
  const before = await stored();
  if (!('login' in before)) throw new Error('no login');
  const after = { ...before.login, ...change };
  await loginTransaction(db)((tx) => storeZernioLogin(tx, activeWorkspaceId(), after, { MADISON_SECRET_KEY: SECRET }));
}
/** What the PUT of Settings does with a typed key. `seen`: what the request saw first. */
async function changeKey(key: string, seen?: InstallLook): Promise<string> {
  const { switchToKey } = await import('@madison/core/madison/zernio-login/install-switch');
  const { lookAtInstall } = await import('@madison/core/madison/zernio-login/install-owner');
  const settings = { MADISON_SECRET_KEY: SECRET, ZERNIO_URL: SITE };
  return switchToKey(db, { key }, { canStore: true, settings, seen: seen ?? (await lookAtInstall(db)) });
}
const now = () => new Date().toISOString();
/** The login ended at Zernio, and Madison knows it. */
const endLogin = () => changeLogin({ reconnectSince: now() });
const rows = async () => (await db.select().from(madisonSecrets)).map(({ name }) => name).sort();
const users = () => db.select().from(madisonAuthUsers);
const inUse = () => zernioApiKey({});

describe('the first person at a new install', () => {
  it('one login does both: it connects the install with PKCE and no secret, and the person is the owner and is in', async () => {
    const { to, url, session } = await connect({ person: ANA });
    expect(to).toBe('/');
    expect(url.origin + url.pathname).toBe(`${SITE}/oauth/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      redirect_uri: CALLBACK,
      scope: FULL,
      code_challenge_method: 'S256',
    });
    expect(zernio.registrations).toHaveLength(1);
    expect(zernio.registrations[0]).toMatchObject({ token_endpoint_auth_method: 'none' });
    await expect(call(session)).resolves.toMatchObject({ email: 'local-owner', name: 'ana Example' });
    expect(await rows()).toEqual(['zernio-install-client', 'zernio-login', 'zernio-owner']);
    expect(JSON.stringify(await db.select().from(madisonSecrets))).not.toMatch(/access-|refresh-|"ana"/);
    expect(inUse()).toMatch(/^access-/);
  });

  it('comes back after a restart with the same client, and no second registration', async () => {
    await connect({ person: ANA });
    await start();
    const { to, session } = await connect({ person: ANA });
    expect(to).toBe('/');
    await expect(call(session)).resolves.toBeTruthy();
    expect(zernio.registrations).toHaveLength(1);
    expect(await users()).toHaveLength(1);
  });

  it('is one person, also when two come back at the same moment: the other one gets nothing', async () => {
    const both = await Promise.all([press(), press()]);
    const people = [ANA, BEN];
    const answers = await Promise.all(
      both.map(async (started, index) => {
        const { url } = (await started.json()) as { url: string };
        return comeBack(sayYes(url, { person: people[index]! }), cookieHeader(started));
      }),
    );
    expect(answers.map(landing).sort()).toEqual(['/', '/?error=not_owner_account']);
    expect(await users()).toHaveLength(1);
    expect(await db.select().from(madisonAuthSessions)).toHaveLength(1);
    // The login of the refused person ended at Zernio.
    expect(grants()).toBe(1);
  });

  it('is not the owner yet when they gave no access to ads, and can try again', async () => {
    expect((await connect({ person: BEN, scope: 'accounts:read email' })).to).toBe('/?error=login_no_ads');
    expect(await rows()).toEqual(['zernio-install-client']);
    expect([grants(), (await users()).length]).toEqual([0, 0]);
    expect((await connect({ person: ANA })).to).toBe('/');
  });

  it('gets a new client when Zernio forgot the one of this install, before anybody is sent to its page', async () => {
    await connect({ person: ANA });
    zernio.clients.clear();
    const { to, url } = await connect({ person: ANA });
    expect(to).toBe('/');
    expect(zernio.clients.has(url.searchParams.get('client_id')!)).toBe(true);
    expect(zernio.registrations).toHaveLength(2);
  });
});

describe('another Zernio account', () => {
  it('does not get in, on any page, and its login ends at Zernio', async () => {
    await connect({ person: ANA });
    const before = await stored();
    const { to, session } = await connect({ person: BEN });
    expect(to).toBe('/?error=not_owner_account');
    await expect(call(session)).rejects.toMatchObject({ status: 401 });
    expect(await stored()).toEqual(before);
    expect(grants()).toBe(1);
  });

  it('does not get in after the login of the owner ended, nor with a key of its own', async () => {
    await connect({ person: ANA });
    await endLogin();
    expect((await connect({ person: BEN })).to).toBe('/?error=not_owner_account');
    const typed = await typeKey(BENS_KEY);
    expect(typed.status).toBe(403);
    expect(await typed.json()).toMatchObject({ code: 'not_owner_account' });
    // The owner connects again, with nothing lost.
    expect((await connect({ person: ANA })).to).toBe('/');
    expect(await stored()).toMatchObject({ state: 'connected' });
  });

  it('does not get in with its own key in the settings of an install that has an owner; the key of the owner does', async () => {
    await connect({ person: ANA });
    await start({ ZERNIO_API_KEY: BENS_KEY });
    const refused = await typeKey(BENS_KEY);
    expect(refused.status).toBe(403);
    expect(refused.headers.getSetCookie()).toEqual([]);
    expect(await refused.json()).toMatchObject({ code: 'settings_key_not_owner' });
    // The key that may write is the one that logs in, and the same rule is for it.
    await start({ ZERNIO_API_KEY: ANAS_KEY, ZERNIO_RULES_API_KEY: BENS_KEY });
    expect((await typeKey(BENS_KEY)).status).toBe(403);
    await start({ ZERNIO_API_KEY: ANAS_KEY });
    zernio.down = true;
    const unknown = await typeKey(ANAS_KEY);
    expect([unknown.status, unknown.headers.getSetCookie()]).toEqual([503, []]);
    zernio.down = false;
    expect((await typeKey(ANAS_KEY)).status).toBe(200);
  });
  it('does not take over an install of an API key', async () => {
    await typeKey(ANAS_KEY);
    expect((await connect({ person: BEN })).to).toBe('/?error=not_owner_account');
    expect(await rows()).toEqual(['zernio-api-key', 'zernio-install-client']);
  });

  it('does not take another Zernio workspace when a key of the settings made rules before anybody logged in', async () => {
    const rules = { workspaceId: activeWorkspaceId(), customerId: '123', ruleChecks: { r1: 'cpc-drift' } };
    await db.insert(madisonOwnRules).values(rules);
    expect((await connect({ person: BEN })).to).toBe('/?error=other_zernio_workspace');
    expect((await typeKey(ANAS_KEY)).status).toBe(403);
    expect(grants()).toBe(0);
    expect(await rows()).toEqual(['zernio-install-client']);
  });

  it('does not take over an install with data and nothing that names its owner', async () => {
    await db.insert(madisonAuthUsers).values({ id: 'old', name: 'Old', email: 'old@mail.test', emailVerified: true });
    expect((await connect({ person: BEN })).to).toBe('/?error=owner_not_known');
    expect(grants()).toBe(0);
  });
});

describe('the owner who only logs in', () => {
  it('is asked for no access to ads, and the login in use stays', async () => {
    await connect({ person: ANA });
    const before = await stored();
    const { to, url, session } = await connect({ person: { ...ANA, workspace: 'w9' } });
    expect(to).toBe('/');
    expect(url.searchParams.get('scope')).toBe('accounts:read email');
    await expect(call(session)).resolves.toBeTruthy();
    expect(await stored()).toEqual(before);
    expect(grants()).toBe(1);
  });

  // Zernio ends each login of the person that waits for a lost answer when another one of theirs is revoked.
  it('ends nothing at Zernio while the login in use waits for an answer', async () => {
    await connect({ person: ANA });
    await changeLogin({ failure: { at: now(), why: 'unavailable' } });
    expect((await connect({ person: ANA })).to).toBe('/');
    expect(grants()).toBe(2);
    expect((await connect({ person: BEN })).to).toBe('/?error=not_owner_account');
    expect(grants()).toBe(2);
  });

  it('may do it with an API key of the same account: the login stays in use', async () => {
    await connect({ person: ANA });
    const answer = await typeKey(ANAS_KEY);
    expect(answer.status).toBe(200);
    await expect(call(cookieHeader(answer))).resolves.toBeTruthy();
    expect(await rows()).not.toContain('zernio-api-key');
    const other = await typeKey(BENS_KEY);
    expect(other.status).toBe(403);
  });

  it('may do it with their login on an install of an API key, which stays in use', async () => {
    await typeKey(ANAS_KEY);
    expect((await connect({ person: ANA })).to).toBe('/');
    // The key says who the owner is, so it can be replaced as before there was a login.
    expect(await rows()).toEqual(['zernio-api-key', 'zernio-install-client']);
    expect(inUse()).toBe(ANAS_KEY);
  });

  it.each([
    ['may only read', { permission: 'read' }, 'not_a_full_key'],
    ['is for some profiles', { scope: 'profiles' }, 'not_a_full_key'],
    ['has a part of Zernio turned off', { disabledResourceGroups: ['ads'] }, 'not_a_full_key'],
    ['was of a person who left the team', { restricted: true }, 'not_a_full_key'],
  ])('does not get in with a key that %s: the login may do more', async (_name, limits, code) => {
    await connect({ person: ANA });
    zernio.limits.set(ANAS_KEY, limits);
    const refused = await typeKey(ANAS_KEY);
    expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([403, code]);
    expect(refused.headers.getSetCookie()).toEqual([]);
    // After the login ended the key would open a session too.
    await endLogin();
    const later = await typeKey(ANAS_KEY);
    expect([later.status, ((await later.json()) as { code: string }).code]).toEqual([403, code]);
    expect(await rows()).not.toContain('zernio-api-key');
  });

  it('does not get in with a key of another workspace, or with a token that some app has', async () => {
    await connect({ person: ANA });
    zernio.keys.set('zk_ana_in_another_workspace_01', { ...ANA, workspace: 'w2' });
    expect(await (await typeKey('zk_ana_in_another_workspace_01')).json()).toMatchObject({ code: 'other_zernio_workspace' });
    zernio.tokens.set('access-of-another-app', { person: ANA, scope: 'posts:read', grant: 'app' });
    expect(await (await typeKey('access-of-another-app')).json()).toMatchObject({ code: 'wrong_key' });
    expect(await (await typeKey('zk_with_a_mistake_in_it_0001')).json()).toMatchObject({ code: 'wrong_key' });
    await endLogin();
    expect((await typeKey('access-of-another-app')).status).toBe(403);
    expect(await (await typeKey('zk_ana_in_another_workspace_01')).json()).toMatchObject({ code: 'other_zernio_workspace' });
    expect(await rows()).not.toContain('zernio-api-key');
  });
});

it('leads back to the login page when the database does not answer on the way back from Zernio', async () => {
  const started = await press();
  const { url } = (await started.json()) as { url: string };
  const select = vi.spyOn(db, 'select').mockImplementation(() => {
    throw new Error('no database');
  });
  try {
    expect(landing(await comeBack(sayYes(url, { person: ANA }), cookieHeader(started)))).toBe('/?error=local_sign_in_failed');
  } finally {
    select.mockRestore();
  }
});

describe('a key of the owner who connected with their login', () => {
  const codeOf = async (answer: Response) => [answer.status, ((await answer.json()) as { code?: string }).code];

  it('that logged in before still does after five wrong keys, and is looked at each time', async () => {
    await connect({ person: ANA });
    expect((await typeKey(ANAS_KEY)).status).toBe(200);
    for (let n = 0; n < 5; n++) expect((await typeKey(`zk_a_wrong_key_number_000${n}`)).status).toBe(403);
    expect(await codeOf(await typeKey('zk_a_wrong_key_number_0009'))).toEqual([429, 'too_many_tries']);
    expect((await typeKey(ANAS_KEY)).status).toBe(200);
    zernio.keys.delete(ANAS_KEY);
    expect((await codeOf(await typeKey(ANAS_KEY)))[0]).toBe(429);
  });

  it('does not log in any more once Zernio refuses it, and the login does', async () => {
    const { session } = await connect({ person: ANA });
    await expect(call(session)).resolves.toBeTruthy();
    await changeKey(ANAS_KEY);
    expect((await typeKey(ANAS_KEY)).status).toBe(200);
    zernio.keys.delete(ANAS_KEY);
    expect(await codeOf(await typeKey(ANAS_KEY))).toEqual([403, 'key_ended']);
    expect((await connect({ person: ANA })).to).toBe('/');
    // No answer of Zernio is no refusal.
    zernio.down = true;
    expect((await typeKey(ANAS_KEY)).status).toBe(200);
  });

  it('opens no session when another key took its place meanwhile', async () => {
    await connect({ person: ANA });
    await changeKey(ANAS_KEY);
    await typeKey(ANAS_KEY);
    await db.delete(madisonAuthSessions);
    const next = 'zk_a_new_key_of_ana_0001';
    zernio.keys.set(next, ANA);
    zernio.meanwhile = { asked: ANAS_KEY, run: () => changeKey(next) };
    expect((await typeKey(ANAS_KEY)).status).toBe(503);
    expect(await db.select().from(madisonAuthSessions)).toHaveLength(0);
    expect((await typeKey(next)).status).toBe(200);
  });
});

describe('a key of the settings for the rules only, next to a login', () => {
  it('opens a session only when it may do what the login may do', async () => {
    await connect({ person: ANA });
    await start({ ZERNIO_RULES_API_KEY: ANAS_KEY });
    zernio.limits.set(ANAS_KEY, { permission: 'read' });
    expect(await (await typeKey(ANAS_KEY)).json()).toMatchObject({ code: 'not_a_full_key' });
    zernio.limits.clear();
    expect((await typeKey(ANAS_KEY)).status).toBe(200);
  });
});

describe('another person takes over with scripts/new-owner', () => {
  const NEW_OWNER = readFileSync(new URL('../../../../../scripts/new-owner.sql', import.meta.url), 'utf8');
  const client = () => (db as unknown as { $client: { exec: (sql: string) => Promise<unknown> } }).$client;
  const newOwner = () => client().exec(NEW_OWNER);

  it('takes the next account that connects as the owner, once, and the data is there', async () => {
    const old = await connect({ person: ANA });
    const [ana] = await users();
    await createAppKey(db as never, { workspaceId: 'w', userId: ana!.id, name: 'Laptop' });
    await newOwner();
    expect(await db.select().from(madisonAppKeys)).toEqual([]);
    await start();
    await expect(call(old.session)).rejects.toMatchObject({ status: 401 });
    expect(await rows()).toEqual(['zernio-install-client', 'zernio-owner-open']);
    const { to, session } = await connect({ person: BEN });
    expect(to).toBe('/');
    await expect(call(session)).resolves.toMatchObject({ name: 'ben Example' });
    // One user as before, so every chat and report of this user is the new owner's.
    expect((await users()).map(({ id }) => id)).toEqual([ana!.id]);
    expect(await rows()).toEqual(['zernio-install-client', 'zernio-login', 'zernio-owner']);
    expect((await connect({ person: ANA })).to).toBe('/?error=not_owner_account');
    expect((await typeKey(ANAS_KEY)).status).toBe(403);
  });

  it('takes a typed key of the old owner away too, and a key of the new one', async () => {
    await typeKey(ANAS_KEY);
    await newOwner();
    await start();
    expect((await typeKey(BENS_KEY)).status).toBe(200);
    expect(await rows()).toEqual(['zernio-api-key']);
    expect(inUse()).toBe(BENS_KEY);
    expect((await typeKey(ANAS_KEY)).status).toBe(403);
    expect((await connect({ person: ANA })).to).toBe('/?error=not_owner_account');
  });

  it('does not stay open behind a key of the settings', async () => {
    await connect({ person: ANA });
    await newOwner();
    await start({ ZERNIO_API_KEY: BENS_KEY });
    expect((await typeKey(BENS_KEY)).status).toBe(200);
    expect(await rows()).toEqual(['zernio-install-client']);
    await start();
    expect((await connect({ person: ANA })).to).toBe('/?error=owner_not_known');
  });

  it('gives no session to a login that the old owner began before, and ends one that slipped through', async () => {
    await connect({ person: ANA });
    // At Zernio's page while the command runs: the start only asked who the person is, since a Zernio login was in use.
    const started = await press();
    const { url } = (await started.json()) as { url: string };
    await newOwner();
    const late = await comeBack(sayYes(url, { person: ANA }), cookieHeader(started));
    expect(landing(late)).toBe('/?error=login_timed_out');
    expect(cookieHeader(late)).not.toContain('session');
    expect(await rows()).toContain('zernio-owner-open');
    // A session that was written at the moment of the command.
    const [ana] = await users();
    const now = new Date();
    const slipped = {
      id: 'slipped',
      token: 'slipped',
      userId: ana!.id,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
    };
    for (const takeOver of [() => connect({ person: BEN }), async () => typeKey(BENS_KEY)]) {
      await db.insert(madisonAuthSessions).values(slipped);
      // A key of an app too: the user stays the same one, so it would go on for the new owner.
      await createAppKey(db as never, { workspaceId: 'w', userId: ana!.id, name: 'Slipped' });
      await takeOver();
      expect(await db.select().from(madisonAppKeys)).toEqual([]);
      expect((await db.select().from(madisonAuthSessions)).map(({ id }) => id)).not.toContain('slipped');
      expect(await db.select().from(madisonAuthSessions)).toHaveLength(1);
      await newOwner();
    }
  });

  it('does not give the install back to a login that the old owner began before', async () => {
    await connect({ person: ANA });
    await endLogin();
    // The login ended, so this press connects the install.
    const started = await press();
    const { url } = (await started.json()) as { url: string };
    await newOwner();
    expect(landing(await comeBack(sayYes(url, { person: ANA }), cookieHeader(started)))).toBe('/?error=login_timed_out');
    expect(await rows()).toEqual(['zernio-install-client', 'zernio-owner-open']);
    expect((await connect({ person: BEN })).to).toBe('/');
  });

  it('does not give it back to a switch to the login that runs at that moment, and leaves no trace of the old owner', async () => {
    const waits = ['zernio-install-client', 'zernio-owner-open'];
    const { session } = await connect({ person: ANA });
    const first = inUse()!;
    // Zernio is asked about the login in use when the owner is written down already.
    zernio.meanwhile = { asked: inUse()!, run: newOwner };
    expect((await connect({ person: ANA }, { from: 'settings', session })).to).toBe('/settings?zernio=local_sign_in_failed');
    expect(await rows()).toEqual(waits);

    // From a typed key: the owner was not written down before.
    const withKey = cookieHeader(await typeKey(ANAS_KEY));
    zernio.meanwhile = { asked: ANAS_KEY, run: newOwner };
    expect((await connect({ person: ANA }, { from: 'settings', session: withKey })).to).toBe('/settings?zernio=login_timed_out');
    expect(await rows()).toEqual(waits);
    // The command cannot end the login of the old owner at Zernio. Every login after it is ended.
    expect([...zernio.tokens.keys()].filter((text) => text.startsWith('access-'))).toEqual([first]);
    expect((await connect({ person: ANA })).to).toBe('/');
    await newOwner();
    expect((await connect({ person: BEN })).to).toBe('/');
    expect((await connect({ person: ANA })).to).toBe('/?error=not_owner_account');
  });

  it('does not give it back to a press or a key of the old owner that Madison still works on when the command runs', async () => {
    await connect({ person: ANA });
    await endLogin();
    // The press asks Zernio whether it still knows this install.
    vi.mocked(fetch).mockImplementationOnce(async (input, init) => {
      await newOwner();
      return answer(new Request(input, init));
    });
    expect((await connect({ person: ANA })).to).toBe('/?error=login_timed_out');
    expect(await rows()).toEqual(['zernio-install-client', 'zernio-owner-open']);

    // A press between two runs of the command counts for the first one only.
    const started = await press();
    const { url } = (await started.json()) as { url: string };
    await newOwner();
    expect(landing(await comeBack(sayYes(url, { person: ANA }), cookieHeader(started)))).toBe('/?error=login_timed_out');

    // A key in Settings: the command ran after the request came and before the key is looked at, or while Zernio is asked.
    await connect({ person: ANA });
    const { lookAtInstall } = await import('@madison/core/madison/zernio-login/install-owner');
    const seen = await lookAtInstall(db);
    await newOwner();
    await expect(changeKey(ANAS_KEY, seen)).rejects.toMatchObject({ status: 409 });
    await connect({ person: ANA });
    zernio.meanwhile = { asked: ANAS_KEY, run: newOwner };
    await expect(changeKey(ANAS_KEY)).rejects.toMatchObject({ status: 409 });
    expect(await rows()).toEqual(['zernio-install-client', 'zernio-owner-open']);
  });

  it('takes no switch of a session that ended while Zernio gave its login', async () => {
    const session = cookieHeader(await typeKey(ANAS_KEY));
    const started = await press('settings', session);
    const { url } = (await started.json()) as { url: string };
    // The new owner came between the look at the session and the answer of Zernio, which then knows their key no more.
    vi.mocked(fetch).mockImplementationOnce(async (input, init) => {
      await newOwner();
      expect((await typeKey(BENS_KEY)).status).toBe(200);
      zernio.keys.delete(BENS_KEY);
      return answer(new Request(input, init));
    });
    const late = await comeBack(sayYes(url, { person: ANA }), [session, cookieHeader(started)].join('; '));
    expect(landing(late)).toBe('/settings?zernio=login_timed_out');
    expect(inUse()).toBe(BENS_KEY);
    expect(await rows()).not.toContain('zernio-login');
  });

  it('keeps the key of the new owner when a slow change of the old one ends after it', async () => {
    await typeKey(ANAS_KEY);
    zernio.keys.set('zernio-key-of-ana-number-2', ANA);
    vi.mocked(fetch).mockImplementationOnce(async (input, init) => {
      await newOwner();
      expect((await typeKey(BENS_KEY)).status).toBe(200);
      return answer(new Request(input, init));
    });
    await expect(changeKey('zernio-key-of-ana-number-2')).rejects.toMatchObject({ status: 409 });
    expect(await rows()).toEqual(['zernio-api-key']);
    expect((await typeKey(BENS_KEY)).status).toBe(200);
  });

  it('still waits after a login with the key of the settings that began before the command', async () => {
    await connect({ person: ANA });
    await start({ ZERNIO_API_KEY: ANAS_KEY });
    zernio.meanwhile = { asked: ANAS_KEY, run: newOwner };
    const late = await typeKey(ANAS_KEY);
    expect(late.status).toBe(503);
    expect(cookieHeader(late)).not.toContain('session');
    expect(await db.select().from(madisonAuthSessions)).toHaveLength(0);
    expect(await rows()).toContain('zernio-owner-open');
    await start();
    expect((await connect({ person: BEN })).to).toBe('/');
  });

  it.each([
    ['the command runs', null],
    ['the command runs and the new owner logs in', BENS_KEY],
  ])('opens no session when %s right after the check of the person', async (_what, newKey) => {
    await typeKey(ANAS_KEY);
    // The name of the owner is asked last.
    vi.mocked(fetch).mockImplementationOnce(async (input, init) => {
      await newOwner();
      if (newKey) expect((await typeKey(newKey)).status).toBe(200);
      return answer(new Request(input, init));
    });
    expect((await typeKey(ANAS_KEY)).status).toBe(503);
    expect(await db.select().from(madisonAuthSessions)).toHaveLength(newKey ? 1 : 0);
  });

  it('still sees that Madison runs with another company folder, and opens the folder of the data', async () => {
    await connect({ person: ANA });
    await db.update(madisonSecrets).set({ workspaceId: 'folder-a' });
    await newOwner();
    await newOwner();
    expect((await db.select().from(madisonSecrets)).filter(({ name }) => name === 'zernio-owner-open')).toMatchObject([
      { workspaceId: 'folder-a' },
    ]);
    expect((await connect({ person: BEN })).to).toBe('/?error=other_company_folder');
    expect(await (await typeKey(BENS_KEY)).json()).toMatchObject({ code: 'other_company_folder' });
    // Back in the right folder.
    await db.delete(madisonSecrets).where(eq(madisonSecrets.workspaceId, activeWorkspaceId()));
    await db.update(madisonSecrets).set({ workspaceId: activeWorkspaceId() });
    expect((await connect({ person: BEN })).to).toBe('/');
  });

  it('changes nothing in the database of a hosted Madison', async () => {
    const { session } = await connect({ person: ANA });
    const before = await rows();
    await client().exec('CREATE ROLE madison_tenant');
    try {
      await expect(newOwner()).rejects.toThrow('hosted Madison');
    } finally {
      await client().exec('ROLLBACK; DROP ROLE madison_tenant');
    }
    expect(await rows()).toEqual(before);
    await expect(call(session)).resolves.toBeTruthy();
  });

  it('can run twice, and before anybody connected', async () => {
    await newOwner();
    await newOwner();
    expect((await connect({ person: BEN })).to).toBe('/');
    expect(await rows()).toEqual(['zernio-install-client', 'zernio-login', 'zernio-owner']);
  });
});

describe('the switch in Settings', () => {
  const keyIn = async () => cookieHeader(await typeKey(ANAS_KEY));

  it('goes from the key to the login: the key is gone, and every other browser is logged out', async () => {
    const other = await keyIn();
    const session = await keyIn();
    const { to } = await connect({ person: ANA }, { from: 'settings', session });
    expect(to).toBe('/settings?zernio=connected');
    expect(await rows()).toEqual(['zernio-install-client', 'zernio-login', 'zernio-owner']);
    expect(inUse()).toMatch(/^access-/);
    await expect(call(session)).resolves.toBeTruthy();
    await expect(call(other)).rejects.toMatchObject({ status: 401 });
  });

  it.each([
    ['another workspace', { person: { ...ANA, workspace: 'w2' } }, 'other_zernio_workspace'],
    ['read only access', { person: ANA, scope: READ_ONLY }, 'login_kept'],
  ])('keeps the key when the login has %s', async (_name, consent, code) => {
    const session = await keyIn();
    const { to } = await connect(consent, { from: 'settings', session });
    expect(to).toBe(`/settings?zernio=${code}`);
    expect(inUse()).toBe(ANAS_KEY);
    expect(await rows()).toContain('zernio-api-key');
    expect(grants()).toBe(0);
  });

  it('goes from the login to a key of the same account: the login ends here and at Zernio, and the key logs in', async () => {
    await connect({ person: ANA });
    await expect(changeKey(BENS_KEY)).rejects.toMatchObject({ status: 403 });
    zernio.keys.set('zk_ana_in_another_workspace_01', { ...ANA, workspace: 'w2' });
    await expect(changeKey('zk_ana_in_another_workspace_01')).rejects.toMatchObject({ status: 403 });
    expect(inUse()).toMatch(/^access-/);
    await changeKey(ANAS_KEY);
    expect(await rows()).toEqual(['zernio-api-key', 'zernio-install-client', 'zernio-owner']);
    expect(inUse()).toBe(ANAS_KEY);
    expect(grants()).toBe(0);
    expect((await typeKey(ANAS_KEY)).status).toBe(200);
  });

  it('keeps its Zernio workspace from key to key, and when Zernio refuses the key that is on file', async () => {
    const session = await keyIn();
    const elsewhere = 'zk_ana_in_another_workspace_01';
    zernio.keys.set(elsewhere, { ...ANA, workspace: 'w2' });
    await expect(changeKey(elsewhere)).rejects.toMatchObject({ status: 403, details: { reason: 'other_workspace' } });
    expect(inUse()).toBe(ANAS_KEY);
    zernio.keys.delete(ANAS_KEY);
    await expect(changeKey(elsewhere)).rejects.toMatchObject({ details: { reason: 'other_workspace' } });
    const other = await connect({ person: { ...ANA, workspace: 'w2' } }, { from: 'settings', session });
    expect(other.to).toBe('/settings?zernio=other_zernio_workspace');
    expect(grants()).toBe(0);
    zernio.keys.set('zk_a_new_key_of_ana_0001', ANA);
    await changeKey('zk_a_new_key_of_ana_0001');
    expect(inUse()).toBe('zk_a_new_key_of_ana_0001');
  });

  it('takes any Zernio workspace while there is no ad account and no rule', async () => {
    h.accounts = [];
    const session = await keyIn();
    const { to } = await connect({ person: { ...ANA, workspace: 'w2' } }, { from: 'settings', session });
    expect(to).toBe('/settings?zernio=connected');
    await changeKey(ANAS_KEY);
    expect(inUse()).toBe(ANAS_KEY);
  });

  it('makes nobody the owner when the login is not kept', async () => {
    const session = await keyIn();
    // Another account does not replace the key either: the browser was logged in at Zernio as somebody else.
    expect((await connect({ person: BEN }, { from: 'settings', session })).to).toBe('/settings?zernio=not_owner_account');
    expect((await connect({ person: ANA, scope: READ_ONLY }, { from: 'settings', session })).to).toBe('/settings?zernio=login_kept');
    expect(await rows()).toEqual(['zernio-api-key', 'zernio-install-client']);
    expect((await connect({ person: ANA }, { from: 'settings', session })).to).toBe('/settings?zernio=connected');
  });

  it('keeps a login that may change ads, unless this install cannot renew it any more', async () => {
    const { session } = await connect({ person: ANA });
    const again = () => connect({ person: ANA, scope: READ_ONLY }, { from: 'settings', session });
    expect((await again()).to).toBe('/settings?zernio=login_kept');
    await changeLogin({ failure: { at: now(), why: 'client' } });
    expect((await again()).to).toBe('/settings?zernio=connected');
    expect(await stored()).toMatchObject({ login: { scope: READ_ONLY, failure: null } });
  });

  it('takes a read only login when Zernio refuses what is in use', async () => {
    const session = await keyIn();
    const readOnly = () => connect({ person: ANA, scope: READ_ONLY }, { from: 'settings', session });
    zernio.keys.delete(ANAS_KEY);
    expect((await readOnly()).to).toBe('/settings?zernio=connected');
    expect((await connect({ person: ANA }, { from: 'settings', session })).to).toBe('/settings?zernio=connected');
    // The person took Madison's access away at Zernio.
    zernio.tokens.clear();
    expect((await readOnly()).to).toBe('/settings?zernio=connected');
    expect(await stored()).toMatchObject({ login: { scope: READ_ONLY } });
  });

  it('stays made when the database stops to answer right after it', async () => {
    const session = await keyIn();
    h.failsWithLogin = true;
    const { to } = await connect({ person: ANA }, { from: 'settings', session });
    h.failsWithLogin = false;
    expect(to).toBe('/settings?zernio=connected');
    expect(await rows()).toEqual(['zernio-install-client', 'zernio-login', 'zernio-owner']);
    expect(grants()).toBe(1);
  });

  it('leaves one of the two, and never none, when a login and a key come at the same moment', async () => {
    const { session } = await connect({ person: ANA });
    for (let round = 0; round < 5; round++) {
      // One of them can come too late, and says so.
      await Promise.allSettled([connect({ person: ANA }, { from: 'settings', session }), changeKey(ANAS_KEY)]);
      const left = (await rows()).filter((name) => name === 'zernio-login' || name === 'zernio-api-key');
      expect(left, `round ${round}`).toHaveLength(1);
    }
  });

  it('needs a session at the start and on the way back', async () => {
    expect((await press('settings')).status).toBe(401);
    const session = await keyIn();
    const started = await press('settings', session);
    const { url } = (await started.json()) as { url: string };
    const response = await comeBack(sayYes(url, { person: ANA }), cookieHeader(started));
    expect(landing(response)).toBe('/?error=signed_out&next=%2Fsettings');
    expect(inUse()).toBe(ANAS_KEY);
  });
});

describe('the page that the person asked for before the login', () => {
  const from = async (next: unknown) => {
    const started = await post('/zernio/start', { from: 'sign-in', next });
    const { url } = (await started.json()) as { url: string };
    return { to: sayYes(url, { person: ANA }), cookie: cookieHeader(started) };
  };

  it('opens after the login, and stays in the address after a refusal', async () => {
    const { to, cookie } = await from('/settings?tab=x');
    const state = to.searchParams.get('state')!;
    const refused = await comeBack(`${CALLBACK}?${new URLSearchParams({ error: 'access_denied', state })}`, cookie);
    expect(landing(refused)).toBe('/?error=access_denied&next=%2Fsettings%3Ftab%3Dx');
    expect(landing(await comeBack(to, cookie))).toBe('/settings?tab=x');
  });

  it('is never another site: the login then opens the first page', async () => {
    for (const next of ['https://other.site', '//other.site', '/app//other.site', '/app/\\other.site']) {
      const { to, cookie } = await from(next);
      expect([next, landing(await comeBack(to, cookie))]).toEqual([next, '/']);
    }
  });
});

describe('the way back from Zernio', () => {
  const begin = async () => {
    const started = await press();
    const { url } = (await started.json()) as { url: string };
    return { cookie: cookieHeader(started), to: sayYes(url, { person: ANA }) };
  };

  it('is refused in another browser, with another state, with a changed cookie, and after 15 minutes', async () => {
    const { cookie, to } = await begin();
    const other = new URL(to);
    other.searchParams.set('state', 'x'.repeat(43));
    for (const [address, sent] of [
      [to, ''],
      [other, cookie],
      [to, `${cookie.slice(0, -3)}abc`],
    ] as const)
      expect(landing(await comeBack(address, sent))).toBe('/?error=login_timed_out');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 16 * 60_000 });
    try {
      expect(landing(await comeBack(to, cookie))).toBe('/?error=login_timed_out');
    } finally {
      vi.useRealTimers();
    }
    expect(await users()).toEqual([]);
    expect(zernio.tokens.size).toBe(0);
  });

  it('is refused when Madison got a key in its settings meanwhile', async () => {
    const { to, cookie } = await begin();
    await start({ ZERNIO_API_KEY: ANAS_KEY });
    expect(landing(await comeBack(to, cookie))).toBe('/?error=zernio_key_in_settings');
    expect(await rows()).toEqual(['zernio-install-client']);
  });

  it('works once, and takes its cookie away', async () => {
    const { cookie, to } = await begin();
    const first = await comeBack(to, cookie);
    expect(landing(first)).toBe('/');
    expect(first.headers.getSetCookie().find((one) => one.startsWith('madison.zernio-login='))).toMatch(/Max-Age=0/);
    expect(landing(await comeBack(to, cookie))).toBe('/?error=login_timed_out');
  });

  it('says that the person said no at Zernio', async () => {
    const { cookie, to } = await begin();
    const state = to.searchParams.get('state')!;
    const response = await comeBack(`${CALLBACK}?${new URLSearchParams({ error: 'access_denied', state })}`, cookie);
    expect(landing(response)).toBe('/?error=access_denied');
  });

  it.each([
    ['temporarily_unavailable', 'zernio_not_finished'],
    ['invalid_scope', 'login_refused'],
  ])('says whose side it was on when Zernio sends the person back with %s', async (error, code) => {
    const { cookie, to } = await begin();
    const state = to.searchParams.get('state')!;
    const response = await comeBack(`${CALLBACK}?${new URLSearchParams({ error, state })}`, cookie);
    expect(landing(response)).toBe(`/?error=${code}`);
  });

  it('says to try again when Zernio does not know its client any more, and the next login works', async () => {
    const { cookie, to } = await begin();
    const state = to.searchParams.get('state')!;
    zernio.clients.clear();
    const response = await comeBack(`${CALLBACK}?${new URLSearchParams({ code: 'code-1', state })}`, cookie);
    expect(landing(response)).toBe('/?error=zernio_not_finished');
    const again = await begin();
    expect(landing(await comeBack(again.to, again.cookie))).toBe('/');
    expect(zernio.registrations).toHaveLength(2);
  });

  it('sends nobody to another site: the texts of the address choose no page', async () => {
    const response = await comeBack(`${CALLBACK}?error=https://evil.test&state=x&from=//evil.test`, '');
    expect(landing(response)).toBe('/?error=login_timed_out');
  });
});

describe('the button', () => {
  it('works from a page of this Madison at this computer only', async () => {
    const other = { host: 'madison.example.com', origin: 'http://madison.example.com' };
    const refused = [
      await post('/zernio/start', { from: 'sign-in' }, other),
      await post('/zernio/start', { from: 'sign-in' }, { origin: 'http://127.0.0.1:4000' }),
      await post('/zernio/start', { from: 'sign-in' }, { 'x-forwarded-for': '203.0.113.9' }),
    ];
    expect(refused.map(({ status }) => status)).toEqual([403, 403, 403]);
    expect(zernio.registrations).toEqual([]);
    const callback = await auth.getAuth().handler(new Request(`${CALLBACK}?code=a&state=b`, { headers: { host: 'madison.example.com' } }));
    expect(callback.status).toBe(403);
  });

  it('sends the code only to the port that Madison listens on, and not to [::1]', async () => {
    const at = (host: string) =>
      auth.getAuth().handler(
        new Request(`http://${host}/api/auth/zernio/start`, {
          method: 'POST',
          headers: { host, origin: `http://${host}`, 'content-type': 'application/json' },
          body: JSON.stringify({ from: 'sign-in' }),
        }),
      );
    const port = HOST.split(':')[1];
    for (const host of ['127.0.0.1:9999', 'localhost:9999', '127.0.0.1', `[::1]:${port}`]) {
      const refused = await at(host);
      expect([host, refused.status, ((await refused.json()) as { code: string }).code]).toEqual([host, 403, 'other_local_address']);
    }
    expect((await at(`localhost:${port}`)).status).toBe(200);
    expect(JSON.stringify(zernio.registrations)).not.toContain('::1');
  });

  it('says that Zernio does not answer, and registers later', async () => {
    zernio.down = true;
    const answered = await press();
    expect(answered.status).toBe(503);
    expect(await answered.json()).toMatchObject({ code: 'key_not_checked' });
    zernio.down = false;
    expect((await connect({ person: ANA })).to).toBe('/');
  });

  it('is not there with a key in the settings, which wins, and says what is missing to store a login', async () => {
    await start({ ZERNIO_API_KEY: ANAS_KEY });
    expect(await (await press()).json()).toMatchObject({ code: 'zernio_key_in_settings' });
    await start({ MADISON_SECRET_KEY: '' });
    expect(await (await press()).json()).toMatchObject({ code: 'login_not_stored' });
  });

  it('writes no token, code or key anywhere', async () => {
    await connect({ person: ANA });
    await connect({ person: BEN });
    expect(JSON.stringify(h.log.mock.calls)).not.toMatch(/access-|refresh-|code-|zk_/);
  });
});
