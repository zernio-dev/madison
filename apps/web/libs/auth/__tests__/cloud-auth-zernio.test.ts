import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type Database,
  madisonAdoptedUsers,
  madisonAuthAccounts,
  madisonAuthSessions,
  madisonAuthUsers,
  madisonAuthVerifications,
  madisonMembers,
  madisonSignups,
  madisonWorkspaces,
} from '@madison/core/db';
import { readCaps } from '@madison/core/limits/policy';
import { logger } from '@madison/core/logger';
import { adoptWorkspace } from '@madison/core/madison/cloud/adopt';
import { checkInvite, createInvite, type MembersDb } from '@madison/core/madison/members/members';
import { ZERNIO_IDENTITY_SCOPES } from '@madison/core/madison/zernio-login/client';

const rules = vi.hoisted(() => ({ tryAgain: vi.fn(async () => {}), opened: [] as string[] }));
vi.mock('@madison/core/madison/setup/connect-ads', () => ({ tryFailedRulesAgain: rules.tryAgain }));
vi.mock('@madison/core/madison/workspaces', async (original) => ({
  ...(await original<object>()),
  withMadisonRequest: async (workspaceId: string, run: () => Promise<unknown>) => {
    rules.opened.push(workspaceId);
    return run();
  },
}));

import { createCloudAuth } from '../cloud-auth';
import type { CloudAuthConfig, CloudSignIn } from '../config';
import { cookieHeader, createTestDatabase, MADISON, ZERNIO } from './sign-in-harness';

// "Log in with Zernio" of a hosted Madison, from the button to the page after the callback, beside Google, alone, and off again.

const client = { zernioUrl: ZERNIO, clientId: 'cloud-client', clientSecret: 'cloud-secret' };
const configOf = (signIn: CloudSignIn, zernio: CloudAuthConfig['zernio'] = client): CloudAuthConfig => ({
  mode: 'cloud',
  signIn,
  zernio,
  secret: 'a-test-secret-that-is-long-enough-for-better-auth-0123456789',
  baseUrl: MADISON,
  googleClientId: 'google-client',
  googleClientSecret: 'google-secret',
  turnstileSecretKey: 'turnstile-secret',
  turnstileSiteKey: 'turnstile-site',
  caps: readCaps({}),
});

// Made-up people. A Zernio id is 24 characters 0-9 and a-f, as in the older Madison's rows.
type Person = { sub: string; email?: string; email_verified?: boolean; name?: string };
const ANA: Person = { sub: 'a'.repeat(24), email: 'Ana@Example.org', email_verified: true, name: 'Ana' };
const BEN: Person = { sub: 'b'.repeat(24), email: 'ben@example.org', email_verified: true, name: 'Ben' };
const googleOf = (person: Person) => ({ ...person, sub: `g-${person.name}` });

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const FULL = 'accounts:read accounts:write ads:read ads:write email';

/** Cloudflare, Google and Zernio, for one person. `calls` holds each path at Zernio, and what was revoked. */
function fakeServices(
  person: Person,
  zernio: { token?: number; tokenError?: string; userinfo?: number; scope?: string; events?: () => Promise<Response> } = {},
  hostname = 'localhost',
) {
  const calls: string[] = [];
  const revoked: string[] = [];
  /** What went to Zernio's conversions API. */
  const reported: { eventName: string; user: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const { origin, pathname } = new URL(request.url);
      if (pathname.endsWith('/siteverify')) return Response.json({ success: true, hostname, action: 'sign-in' });
      if (origin === 'https://oauth2.googleapis.com')
        return Response.json({
          access_token: 'g-access',
          id_token: `${base64url({ alg: 'RS256', kid: 'k1' })}.${base64url({ iss: 'https://accounts.google.com', aud: 'google-client', ...person })}.sig`,
          token_type: 'Bearer',
          expires_in: 3600,
          scope: 'openid email profile',
        });
      if (origin !== ZERNIO) return new Response('not found', { status: 404 });
      calls.push(pathname);
      if (pathname === '/api/oauth/token' && zernio.tokenError) return Response.json({ error: zernio.tokenError }, { status: 401 });
      if (pathname === '/api/oauth/token')
        return Response.json(
          { access_token: 'z-access', refresh_token: 'z-refresh', token_type: 'Bearer', expires_in: 3600, scope: zernio.scope ?? FULL },
          { status: zernio.token ?? 200 },
        );
      if (pathname === '/api/oauth/userinfo') return Response.json(person, { status: zernio.userinfo ?? 200 });
      if (pathname === '/v2/auth/verify')
        return Response.json({ user: { id: person.sub }, workspace: { id: 'c'.repeat(24), name: 'Acme' }, access: {} });
      if (pathname === '/v2/tracking/events') {
        reported.push(...((await request.json()) as { events: typeof reported }).events);
        return zernio.events ? zernio.events() : Response.json({}, { status: 202 });
      }
      if (pathname === '/api/oauth/revoke') {
        revoked.push(new URLSearchParams(await request.text()).get('token') ?? '');
        return Response.json({});
      }
      return new Response('not found', { status: 404 });
    }),
  );
  return { calls, revoked, reported };
}

type CloudAuth = ReturnType<typeof createCloudAuth>;
const bodyOf = (provider: 'google' | 'zernio') => ({
  provider,
  callbackURL: '/',
  newUserCallbackURL: '/setup',
  errorCallbackURL: '/',
});
const start = (auth: CloudAuth, body: Record<string, unknown>, cookie = '') =>
  auth.handler(
    new Request(`${MADISON}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: MADISON, 'x-captcha-response': 'ok', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    }),
  );

/** The whole login. `answer`: what Zernio or Google sends back in the address. */
async function signIn(
  auth: CloudAuth,
  provider: 'google' | 'zernio',
  person: Person,
  {
    answer = { code: 'code-1' },
    body = {},
    cookie = '',
    visitor = {},
    zernio = {},
  }: {
    answer?: Record<string, string>;
    body?: Record<string, unknown>;
    cookie?: string;
    /** What the browser sends on the way back beside the cookies of the login: the cookies of the website, and the country. */
    visitor?: { cookie?: string; country?: string };
    zernio?: Parameters<typeof fakeServices>[1];
  } = {},
) {
  const services = fakeServices(person, zernio);
  const started = await start(auth, { ...bodyOf(provider), ...body }, cookie);
  if (started.status !== 200) throw new Error(`The login did not start: ${started.status}`);
  const authorizeUrl = new URL(((await started.json()) as { url: string }).url);
  const callbackUrl = new URL(authorizeUrl.searchParams.get('redirect_uri')!);
  callbackUrl.search = new URLSearchParams({ ...answer, state: authorizeUrl.searchParams.get('state')! }).toString();
  const headers = {
    Cookie: [cookieHeader(started), visitor.cookie].filter(Boolean).join('; '),
    ...(visitor.country ? { 'cf-ipcountry': visitor.country } : {}),
  };
  const callback = await auth.handler(new Request(callbackUrl, { headers }));
  const location = new URL(callback.headers.get('location')!, MADISON);
  return {
    ...services,
    authorizeUrl,
    callbackUrl,
    callback,
    landing: `${location.pathname}${location.search}`,
    error: location.searchParams.get('error'),
    /** What the browser sends back with the next start: the join that it holds. */
    held:
      callback.headers
        .getSetCookie()
        .find((one) => one.startsWith('madison_zernio_join='))
        ?.split(';')[0] ?? '',
  };
}

/** The button of the page after `address_in_use`, in the browser that has the cookie `held`. */
const join = (auth: CloudAuth, person: Person, held: string) =>
  signIn(auth, 'google', googleOf(person), { cookie: held, body: { additionalData: { join: true } } });
const startJoin = (auth: CloudAuth, held: string) => start(auth, { ...bodyOf('google'), additionalData: { join: true } }, held);
const codeOf = async (response: Response) => ((await response.json()) as { code?: string }).code;

let db: Database;
const connected = vi.fn();
const added = vi.fn(async (_db: Database, _account: { userId: string; providerId: string }) => {});
const neverConnected = vi.fn(async () => true);
const partsOf = () => ({
  killSwitchOn: async () => false,
  membershipDb: async () => db,
  connectLogin: connected,
  isNeverConnected: neverConnected,
  addedSignIn: added,
});
const authOf = (signIn: CloudSignIn, zernio?: CloudAuthConfig['zernio']) => createCloudAuth(configOf(signIn, zernio), db, partsOf());

beforeAll(async () => {
  db = await createTestDatabase();
});
beforeEach(async () => {
  await db.delete(madisonAuthUsers);
  await db.delete(madisonWorkspaces);
  await db.delete(madisonSignups);
  await db.delete(madisonAuthVerifications);
  connected.mockReset().mockResolvedValue('stored');
  rules.tryAgain.mockReset().mockResolvedValue(undefined);
  rules.opened.length = 0;
  added.mockClear();
  neverConnected.mockReset().mockResolvedValue(true);
  vi.stubEnv('ZERNIO_URL', ZERNIO);
  vi.stubEnv('ZERNIO_LOGIN_CLIENT_ID', client.clientId);
  vi.stubEnv('ZERNIO_LOGIN_CLIENT_SECRET', client.clientSecret);
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const users = async () => (await db.select().from(madisonAuthUsers)).map(({ id, email }) => ({ id, email }));
const accounts = async (userId?: string) =>
  (await db.select().from(madisonAuthAccounts))
    .filter((row) => !userId || row.userId === userId)
    .map((row) => `${row.providerId}:${row.accountId}`)
    .sort();
const verified = async () => (await db.select().from(madisonAuthUsers)).map((user) => user.emailVerified);
const openWorkspaces = async () => (await db.select().from(madisonAuthSessions)).map((session) => session.activeOrganizationId);
const NOW = new Date();
const times = { createdAt: NOW, updatedAt: NOW };

/** A person of before: `ids` are their Zernio and Google accounts, and `adopted` is the workspace that they own. */
async function seed({ email, zernio, google, marked = true }: { email: string; zernio?: string; google?: string; marked?: boolean }) {
  await db.insert(madisonAuthUsers).values({ id: 'u-old', name: 'Old', email, emailVerified: true, ...times });
  for (const [providerId, accountId] of Object.entries({ zernio, google }))
    if (accountId)
      await db
        .insert(madisonAuthAccounts)
        // The older Madison kept Zernio's tokens in its row.
        .values({ id: `acc-${providerId}`, accountId, providerId, userId: 'u-old', accessToken: 'old-a', refreshToken: 'old-r', ...times });
  await db.insert(madisonWorkspaces).values({ id: 'adopted', name: 'Adopted', slug: 'adopted', ...times });
  await db.insert(madisonMembers).values({ id: 'm-old', organizationId: 'adopted', userId: 'u-old', role: 'owner', ...times });
  if (marked) await db.insert(madisonAdoptedUsers).values({ userId: 'u-old', email, ...times });
}

describe('what the ads bring', () => {
  const visitor = { cookie: '_zid=visitor-1; madison_ads=yes', country: 'DE' };
  const names = ({ reported }: { reported: { eventName: string }[] }) => reported.map((event) => event.eventName).sort();
  const turnOn = () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    vi.stubEnv('ZERNIO_TRACKING_KEY', 'made-up-key');
    vi.stubEnv('ZERNIO_TRACKING_PROFILE_ID', 'made-up-profile');
  };

  it('is a new account and its connection, each once, with no name and no email, for Zernio and for Google', async () => {
    turnOn();
    const auth = authOf('both');
    const first = await signIn(auth, 'zernio', ANA, { visitor });
    expect(names(first)).toEqual(['MadisonConnected', 'MadisonSignUp']);
    for (const event of first.reported) expect(event.user).toEqual({ visitorId: 'visitor-1', country: 'DE' });
    expect(JSON.stringify(first.reported)).not.toMatch(/\bAna\b|example\.org/i);
    neverConnected.mockResolvedValue(false);
    expect(names(await signIn(auth, 'zernio', ANA, { visitor }))).toEqual([]);
    expect(names(await signIn(auth, 'google', googleOf(BEN), { visitor }))).toEqual(['MadisonSignUp']);
  });

  it('is nothing without the settings, without the yes, and for a connection that was not stored', async () => {
    const auth = authOf('both');
    expect(names(await signIn(auth, 'zernio', ANA, { visitor }))).toEqual([]);
    turnOn();
    expect(names(await signIn(auth, 'zernio', BEN, { visitor: { ...visitor, cookie: '_zid=visitor-1' } }))).toEqual([]);
    connected.mockResolvedValue('no-ads');
    expect(names(await signIn(auth, 'zernio', ANA, { visitor }))).toEqual([]);
  });

  it('never holds a login: Zernio fails, or does not answer', async () => {
    turnOn();
    const auth = authOf('zernio');
    const failing = await signIn(auth, 'zernio', ANA, { visitor, zernio: { events: async () => new Response('', { status: 422 }) } });
    expect(failing.landing).toBe('/setup?welcome=new');
    const silent = await signIn(auth, 'zernio', BEN, { visitor, zernio: { events: () => new Promise(() => {}) } });
    expect(silent.landing).toBe('/setup?welcome=new');
    expect(names(silent)).toEqual(['MadisonConnected', 'MadisonSignUp']);
  });
});

describe('a new person', () => {
  it('gets one workspace, a set-up that says it is new, and their Zernio login in it; no token stays in the account row', async () => {
    const { authorizeUrl, landing, callback, revoked } = await signIn(authOf('both'), 'zernio', ANA);
    expect(landing).toBe('/setup?welcome=new');
    expect(authorizeUrl.origin + authorizeUrl.pathname).toBe(`${ZERNIO}/oauth/authorize`);
    expect(authorizeUrl.searchParams.get('redirect_uri')).toBe(`${MADISON}/api/auth/callback/zernio`);
    expect(authorizeUrl.searchParams.get('scope')).toBe(FULL);
    expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(await verified()).toEqual([false]);
    const [row] = await db.select().from(madisonAuthAccounts);
    expect(row).toMatchObject({ providerId: 'zernio', accountId: ANA.sub, accessToken: null, refreshToken: null, idToken: null });
    const [workspaceId] = await openWorkspaces();
    expect(connected).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        workspaceId,
        userId: row!.userId,
        intent: 'sign-in',
        tokens: expect.objectContaining({ refreshToken: 'z-refresh' }),
      }),
    );
    expect(revoked).toEqual([]);
    expect(callback.headers.getSetCookie().find((cookie) => cookie.startsWith('madison_zernio_known='))).toContain('HttpOnly');
    expect((await db.select().from(madisonSignups)).map((row) => row.googleSubject)).toEqual([`zernio:${ANA.sub}`]);
  });

  it('is refused at the address of a login that ended already, and the session of that login stays as it is', async () => {
    const auth = authOf('zernio');
    const { callback, callbackUrl } = await signIn(auth, 'zernio', ANA);
    const session = callback.headers.getSetCookie().find((cookie) => cookie.startsWith('better-auth.session_token='))!;
    // The browser sends it when Zernio leads back here, and for a tab that opens again: `Strict` would hold it back on the first way.
    expect(session).toMatch(/; Path=\/;.*SameSite=Lax/);
    const before = await db.select().from(madisonAuthSessions);
    expect(before).toHaveLength(1);
    const again = await auth.handler(new Request(callbackUrl, { headers: { Cookie: cookieHeader(callback) } }));
    expect(again.headers.get('location')).toBe('/?error=state_mismatch');
    expect(again.headers.getSetCookie().filter((cookie) => cookie.includes('session'))).toEqual([]);
    expect(await db.select().from(madisonAuthSessions)).toEqual(before);
    expect(await auth.api.getSession({ headers: new Headers({ Cookie: cookieHeader(callback) }) })).not.toBeNull();
  });

  it('opens the set-up of a new person with the page that they asked for', async () => {
    fakeServices(ANA);
    const auth = authOf('zernio');
    const started = await start(auth, { ...bodyOf('zernio'), newUserCallbackURL: '/setup?next=%2Frules' });
    const asked = new URL(((await started.json()) as { url: string }).url);
    const back = new URL(asked.searchParams.get('redirect_uri')!);
    back.search = new URLSearchParams({ code: 'code-1', state: asked.searchParams.get('state')! }).toString();
    const answer = await auth.handler(new Request(back, { headers: { Cookie: cookieHeader(started) } }));
    expect(answer.headers.get('location')).toBe('/setup?next=%2Frules&welcome=new');
  });

  it('is refused in another browser than the one that began it, with no session, and the login page keeps where the person wanted to go', async () => {
    const auth = authOf('zernio');
    const wanted = '/?invite=abc&next=%2Frules';
    const back = async (browser: 'the same' | 'another') => {
      fakeServices(ANA);
      const started = await start(auth, {
        ...bodyOf('zernio'),
        callbackURL: '/join?next=%2Frules',
        newUserCallbackURL: '/join?next=%2Frules',
        errorCallbackURL: wanted,
      });
      const asked = new URL(((await started.json()) as { url: string }).url);
      const address = new URL(asked.searchParams.get('redirect_uri')!);
      address.search = new URLSearchParams({ code: 'code-1', state: asked.searchParams.get('state')! }).toString();
      return auth.handler(new Request(address, { headers: browser === 'the same' ? { Cookie: cookieHeader(started) } : {} }));
    };
    const refused = await back('another');
    expect(refused.headers.get('location')).toBe(`${wanted}&error=state_mismatch`);
    expect(refused.headers.getSetCookie().filter((cookie) => cookie.includes('session'))).toEqual([]);
    expect(await db.select().from(madisonAuthSessions)).toEqual([]);
    expect(await users()).toEqual([]);
    // They press the button there: that login is a new one, of this browser.
    expect((await back('the same')).headers.get('location')).toMatch(/^\/(setup|join)/);
    expect(await db.select().from(madisonAuthSessions)).toHaveLength(1);
  });

  it('has half an hour at Zernio, in the browser and in the database, and the cookie of an ended session changes nothing', async () => {
    const auth = authOf('zernio');
    const old = cookieHeader((await signIn(auth, 'zernio', BEN)).callback)
      .split('; ')
      .find((cookie) => cookie.startsWith('better-auth.session_token='))!;
    expect(old).toBeDefined();
    await db.delete(madisonAuthSessions);
    fakeServices(ANA);
    /** Starts a login, and comes back from Zernio after so many minutes. */
    const backAfter = async (minutes: number) => {
      const started = await start(auth, bodyOf('zernio'), old);
      expect(started.headers.getSetCookie().find((cookie) => cookie.startsWith('better-auth.state='))).toContain('Max-Age=1800');
      const [kept] = await db.select().from(madisonAuthVerifications);
      expect(Math.round((kept!.expiresAt.getTime() - Date.now()) / 60_000)).toBe(30);
      const asked = new URL(((await started.json()) as { url: string }).url);
      const back = new URL(asked.searchParams.get('redirect_uri')!);
      back.search = new URLSearchParams({ code: 'code-1', state: asked.searchParams.get('state')! }).toString();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + minutes * 60_000);
      const answer = await auth.handler(new Request(back, { headers: { Cookie: `${old}; ${cookieHeader(started)}` } }));
      clock.mockRestore();
      return answer.headers.get('location');
    };
    expect(await backAfter(31)).toBe('/?error=state_mismatch');
    expect(await backAfter(29)).toBe('/setup?welcome=new');
  });

  it('cannot name the scopes, the provider or a way of their own', async () => {
    fakeServices(ANA);
    for (const body of [{ scopes: ['admin'] }, { provider: 'github' }, { idToken: { token: 'x' } }])
      expect((await start(authOf('both'), { ...bodyOf('zernio'), ...body })).status).toBe(400);
  });
});

describe('a browser that another person used before', () => {
  const KNOWN = 'x=1; madison_zernio_known=1';
  const little = { cookie: KNOWN, zernio: { scope: ZERNIO_IDENTITY_SCOPES } };
  const setCookie = (response: Response, name: string) => response.headers.getSetCookie().find((one) => one.startsWith(`${name}=`));
  /** Whether the answer of the login sends the person on to Zernio, for what, and what the cookie of that way holds. */
  const onward = (callback: Response) => {
    const to = new URL(callback.headers.get('location')!, MADISON);
    const sealed = setCookie(callback, 'madison_zernio_connect')?.split(';')[0]!.split('=')[1]!.split('.')[0];
    return {
      zernio: to.origin === ZERNIO,
      scope: to.searchParams.get('scope'),
      redirect: to.searchParams.get('redirect_uri'),
      holds: sealed ? (JSON.parse(Buffer.from(sealed, 'base64url').toString()) as Record<string, unknown>) : null,
    };
  };

  it('two rounds: a new person is asked who they are, and goes on by themselves to the full login, as that person only', async () => {
    const { authorizeUrl, callback, revoked } = await signIn(authOf('zernio'), 'zernio', ANA, little);
    expect(authorizeUrl.searchParams.get('scope')).toBe(ZERNIO_IDENTITY_SCOPES);
    const next = onward(callback);
    expect(next).toMatchObject({ zernio: true, scope: FULL, redirect: `${MADISON}/api/settings/zernio-login/callback` });
    const [workspaceId] = await openWorkspaces();
    const [user] = await users();
    expect(next.holds).toMatchObject({
      workspaceId,
      userId: user!.id,
      from: 'setup',
      login: { zernioUserId: ANA.sub, to: '/setup?welcome=new' },
    });
    // The person is logged in already, the first login has ended at Zernio, and the next one asks for everything at once: no loop.
    expect(setCookie(callback, 'better-auth.session_token')).toBeDefined();
    expect(revoked).toEqual(['z-refresh']);
    expect(connected).not.toHaveBeenCalled();
    expect(setCookie(callback, 'madison_zernio_known')).toContain('Max-Age=0');
  });

  it('two rounds: an owner whose workspace was never connected lands where the login leads', async () => {
    await seed({ email: 'ana@example.org', zernio: ANA.sub });
    const { callback } = await signIn(authOf('both'), 'zernio', ANA, { ...little, body: { callbackURL: '/join?next=%2Frules' } });
    expect(onward(callback)).toMatchObject({ zernio: true, holds: { workspaceId: 'adopted', login: { to: '/join?next=%2Frules' } } });
  });

  it('one round: an owner whose full login gives no access to ads reads why in the set-up, which keeps the page they asked for', async () => {
    await seed({ email: 'ana@example.org', zernio: ANA.sub });
    connected.mockResolvedValue('no-ads');
    const { landing } = await signIn(authOf('both'), 'zernio', ANA, { body: { callbackURL: '/join?next=%2Frules' } });
    expect(landing).toBe('/setup?next=%2Frules&zernio=no-ads');
  });

  it('one round: an owner whose workspace is connected, or was disconnected on purpose', async () => {
    await seed({ email: 'ana@example.org', zernio: ANA.sub });
    neverConnected.mockResolvedValue(false);
    connected.mockResolvedValue('no-ads');
    const { landing, callback } = await signIn(authOf('both'), 'zernio', ANA, little);
    expect([landing, onward(callback).holds]).toEqual(['/', null]);
    expect(setCookie(callback, 'madison_zernio_known')).toMatch(/^madison_zernio_known=1;/);
  });

  it.each(['kept-read-only', 'kept-may-write'] as const)(
    'one round: the owner who gave another right than Madison keeps reads it where they land (%s)',
    async (kept) => {
      await seed({ email: 'ana@example.org', zernio: ANA.sub });
      neverConnected.mockResolvedValue(false);
      connected.mockResolvedValue(kept);
      const { landing, callback } = await signIn(authOf('both'), 'zernio', ANA);
      expect(landing).toBe(`/?zernio=${kept}`);
      expect(setCookie(callback, 'madison_zernio_known')).toMatch(/^madison_zernio_known=1;/);
      expect(rules.tryAgain).not.toHaveBeenCalled();
      // The page of an invite goes on as it is.
      const invited = await signIn(authOf('both'), 'zernio', ANA, { body: { callbackURL: '/join?next=%2Frules' } });
      expect(invited.landing).toBe('/join?next=%2Frules');
    },
  );

  it('one round: a login that brings the right to change ads tries the alerts at once, and one that only reads does not', async () => {
    await seed({ email: 'ana@example.org', zernio: ANA.sub });
    neverConnected.mockResolvedValue(false);
    // Alerts that cannot be tried now do not cost the login.
    rules.tryAgain.mockRejectedValue(new Error('no database'));
    const { landing, callback } = await signIn(authOf('both'), 'zernio', ANA);
    expect(landing).toBe('/');
    expect(setCookie(callback, 'better-auth.session_token')).toBeDefined();
    expect(rules.opened).toEqual(['adopted']);
    expect(rules.tryAgain).toHaveBeenCalledOnce();
    // After the login is stored.
    expect(rules.tryAgain.mock.invocationCallOrder[0]!).toBeGreaterThan(connected.mock.invocationCallOrder[0]!);
    await signIn(authOf('both'), 'zernio', ANA, { zernio: { scope: 'accounts:read ads:read email' } });
    connected.mockResolvedValue('kept');
    await signIn(authOf('both'), 'zernio', ANA);
    expect(rules.tryAgain).toHaveBeenCalledOnce();
  });

  it('one round: a workspace that nobody can say it of', async () => {
    neverConnected.mockRejectedValue(new Error('no database'));
    expect(onward((await signIn(authOf('both'), 'zernio', ANA, little)).callback).holds).toBeNull();
  });

  it('one round: a member, whose workspace is connected by its owner', async () => {
    await seed({ email: 'ana@example.org', zernio: ANA.sub });
    await db.update(madisonMembers).set({ role: 'member' }).where(eq(madisonMembers.id, 'm-old'));
    const { landing, callback, revoked } = await signIn(authOf('both'), 'zernio', ANA, little);
    expect([landing, onward(callback).holds, revoked]).toEqual(['/', null, ['z-refresh']]);
    expect(neverConnected).not.toHaveBeenCalled();
  });

  it('one round: an invited person who has a workspace of their own', async () => {
    await seed({ email: 'ana@example.org', zernio: ANA.sub });
    connected.mockResolvedValue('no-ads');
    const auth = createCloudAuth(configOf('zernio'), db, {
      ...partsOf(),
      checkInvite: async () => undefined,
    });
    const { authorizeUrl, landing, callback } = await signIn(auth, 'zernio', ANA, {
      ...little,
      body: { additionalData: { invite: 'i'.repeat(43) }, callbackURL: `/join?invite=${'i'.repeat(43)}` },
    });
    expect(authorizeUrl.searchParams.get('scope')).toBe(ZERNIO_IDENTITY_SCOPES);
    expect([landing, onward(callback).holds]).toEqual([`/join?invite=${'i'.repeat(43)}`, null]);
  });

  it('is not known any more after a logout: the next person is asked for the full login at once', async () => {
    const auth = authOf('both');
    fakeServices(ANA);
    const out = await auth.handler(
      new Request(`${MADISON}/api/auth/sign-out`, {
        method: 'POST',
        headers: { Origin: MADISON, 'Content-Type': 'application/json' },
        body: '{}',
      }),
    );
    expect(out.status).toBe(200);
    expect(await out.json()).toEqual({ success: true });
    expect(setCookie(out, 'madison_zernio_known')).toMatch(/^madison_zernio_known=; Path=\/api\/auth; Max-Age=0;/);
  });

  it('is still known after a logout that is refused, as a form of another site', async () => {
    const auth = authOf('both');
    const out = await auth.handler(
      new Request(`${MADISON}/api/auth/sign-out`, {
        method: 'POST',
        headers: { Origin: 'https://other.example', 'Content-Type': 'text/plain' },
        body: '{}',
      }),
    );
    expect(out.status).toBe(415);
    expect(out.headers.getSetCookie()).toEqual([]);
  });
});

describe('a fresh browser, one round, when the login does not connect the workspace', () => {
  it.each([
    ['they left the right to ads out', () => connected.mockResolvedValue('no-ads'), 'no-ads'],
    ['it could not be stored', () => connected.mockRejectedValue(new Error('no database')), 'not-saved'],
  ])('%s: the set-up says so, nothing goes on, and the next login asks for everything', async (_name, given, word) => {
    given();
    const { landing, callback } = await signIn(authOf('zernio'), 'zernio', ANA);
    expect(landing).toBe(`/setup?welcome=new&zernio=${word}`);
    expect(callback.headers.getSetCookie().find((one) => one.startsWith('madison_zernio_known='))).toContain('Max-Age=0');
  });
});

describe('a login that does not end in a workspace leaves no live login', () => {
  it.each([
    ['an address that Zernio has not verified', { ...ANA, email_verified: false }, 'zernio_email_not_verified'],
    ['no address', { sub: ANA.sub, name: 'Ana' }, 'zernio_email_not_shared'],
    ['a disposable address', { ...ANA, email: 'ana@mailinator.com' }, 'disposable_email'],
  ])('%s', async (_name, person, code) => {
    const { error, revoked } = await signIn(authOf('both'), 'zernio', person);
    expect(error).toBe(code);
    expect(revoked).toEqual(['z-refresh']);
    expect(await users()).toEqual([]);
    expect(await openWorkspaces()).toEqual([]);
    expect(connected).not.toHaveBeenCalled();
  });

  it('a person on the waitlist', async () => {
    const config = configOf('zernio');
    const auth = createCloudAuth({ ...config, caps: { ...config.caps, signUpsPerDay: 0 } }, db, partsOf());
    const { error, revoked } = await signIn(auth, 'zernio', ANA);
    expect([error, revoked]).toEqual(['waitlisted', ['z-refresh']]);
  });

  it('a failure of Zernio itself is no "no" of the person: the page says whose side it is on, and the log has the code', async () => {
    const log = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const { error } = await signIn(authOf('zernio'), 'zernio', ANA, { answer: { error: 'temporarily_unavailable' } });
    expect(error).toBe('zernio_not_finished');
    expect(log).toHaveBeenCalledWith(expect.any(String), { route: 'login', code: 'temporarily_unavailable' });
    // Zernio did not take the way in which Madison asked: that is not Zernio's fault, and a minute changes nothing.
    expect((await signIn(authOf('zernio'), 'zernio', ANA, { answer: { error: 'invalid_request' } })).error).toBe('login_refused');
    expect((await signIn(authOf('zernio'), 'zernio', ANA, { answer: { error: 'invalid_scope' } })).error).toBe('login_refused');
    expect((await signIn(authOf('zernio'), 'zernio', ANA, { zernio: { tokenError: 'invalid_client' } })).error).toBe('login_refused');
    log.mockRestore();
  });

  it('a person who says no at Zernio: no token was made', async () => {
    const { error, calls } = await signIn(authOf('zernio'), 'zernio', ANA, { answer: { error: 'access_denied' } });
    expect(error).toBe('access_denied');
    expect(calls).toEqual([]);
  });

  it('Zernio does not take the code, or does not say who it is', async () => {
    expect((await signIn(authOf('zernio'), 'zernio', ANA, { zernio: { token: 500 } })).error).not.toBeNull();
    const nobody = await signIn(authOf('zernio'), 'zernio', ANA, { zernio: { userinfo: 500 } });
    expect(nobody.error).not.toBeNull();
    expect(nobody.revoked).toEqual(['z-refresh']);
    expect(await users()).toEqual([]);
  });

  it('a member: the connection of the workspace is its owner’s', async () => {
    await seed({ email: 'ana@example.org', zernio: ANA.sub });
    await db.update(madisonMembers).set({ role: 'member' }).where(eq(madisonMembers.id, 'm-old'));
    const { error, revoked } = await signIn(authOf('zernio'), 'zernio', ANA);
    expect([error, revoked]).toEqual([null, ['z-refresh']]);
    expect(await openWorkspaces()).toEqual(['adopted']);
    expect(connected).not.toHaveBeenCalled();
  });

  it('a store that fails does not undo the login', async () => {
    connected.mockRejectedValue(new Error('no database'));
    expect((await signIn(authOf('zernio'), 'zernio', ANA)).error).toBeNull();
    expect(await openWorkspaces()).toHaveLength(1);
  });
});

describe('a person whom the older Madison no longer let in', () => {
  it('stops the adoption, and with their rows gone they get a workspace of their own, never a session in the adopted one', async () => {
    const add = async (id: string, { sub, email }: Person) => {
      await db.insert(madisonAuthUsers).values({ id, name: id, email: email!.toLowerCase(), emailVerified: true, ...times });
      await db.insert(madisonAuthAccounts).values({ id: `acc-${id}`, accountId: sub, providerId: 'zernio', userId: id, ...times });
    };
    await add('u-ana', ANA);
    await add('u-ben', BEN);
    const adopt = () =>
      db.transaction((tx) =>
        adoptWorkspace(tx as unknown as Database, {
          workspaceId: 'older',
          name: 'Older',
          ownerEmail: BEN.email!,
          allowedEmails: [BEN.email!],
        }),
      );
    await expect(adopt()).rejects.toThrow(/^1 of the 2 users are not on the list/);
    expect(await db.select().from(madisonWorkspaces)).toEqual([]);

    await db.delete(madisonAuthUsers).where(eq(madisonAuthUsers.id, 'u-ana'));
    expect(await accounts()).toEqual([`zernio:${BEN.sub}`]);
    expect(await adopt()).toMatchObject({ members: 1 });
    expect((await signIn(authOf('both'), 'zernio', ANA)).error).toBeNull();
    expect(await openWorkspaces()).toHaveLength(1);
    expect(await openWorkspaces()).not.toContain('older');
    await signIn(authOf('both'), 'zernio', BEN);
    expect(await openWorkspaces()).toContain('older');
  });
});

describe('a person of an adopted older Madison', () => {
  const mail = 'ana@example.org';
  const same = { landing: '/', error: null };

  it.each([
    ['their old Zernio row, with the same id', { zernio: ANA.sub }, ANA],
    ['the old Zernio row and a Google row', { zernio: ANA.sub, google: 'g-Ana' }, ANA],
    ['the old Zernio row, and a changed address at Zernio', { zernio: ANA.sub }, { ...ANA, email: 'ana.new@example.org' }],
  ])('keeps their user and workspace: %s', async (_name, rows, person) => {
    await seed({ email: mail, ...rows });
    const { landing, error } = await signIn(authOf('both'), 'zernio', person);
    expect({ landing, error }).toEqual(same);
    expect(await users()).toEqual([{ id: 'u-old', email: person.email!.toLowerCase() }]);
    expect(await openWorkspaces()).toEqual(['adopted']);
    expect(await accounts()).toEqual([...('google' in rows ? ['google:g-Ana'] : []), `zernio:${ANA.sub}`]);
    // A new address starts without the mark; the same one keeps it.
    expect(await verified()).toEqual([person.email === ANA.email]);
    expect(connected).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspaceId: 'adopted', userId: 'u-old' }));
    // For the audit log. The rows that it writes: app/api/settings/__tests__/zernio-login-isolation.test.ts.
    expect(added).not.toHaveBeenCalled();
    // The tokens of before stay as they are.
    const [old] = await db
      .select()
      .from(madisonAuthAccounts)
      .where(sql`id like 'acc-%'`);
    expect(old).toMatchObject({ accessToken: 'old-a', refreshToken: 'old-r' });
  });

  it('an audit log that cannot be written does not undo the login', async () => {
    await seed({ email: mail, google: 'g-Ana' });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    added.mockRejectedValueOnce(new Error('no database'));
    const { held } = await signIn(authOf('both'), 'zernio', ANA);
    const { landing, error } = await join(authOf('both'), ANA, held);
    expect({ landing, error }).toEqual(same);
    expect(String(log.mock.calls)).toContain('not in the audit log');
  });

  it('refuses another Zernio account at the same address, and says nothing of whose it is', async () => {
    await seed({ email: mail, zernio: 'd'.repeat(24) });
    const { landing, error, revoked } = await signIn(authOf('both'), 'zernio', ANA);
    expect([error, revoked]).toEqual(['address_in_use', ['z-refresh']]);
    expect(decodeURIComponent(landing)).not.toMatch(/u-old|Adopted|d{24}/);
    expect(await accounts()).toEqual([`zernio:${'d'.repeat(24)}`]);
    expect(await openWorkspaces()).toEqual([]);
  });

  it('refuses a new address at Zernio that is another person’s here, and changes nothing', async () => {
    await seed({ email: mail, zernio: ANA.sub });
    await db.insert(madisonAuthUsers).values({ id: 'u-ben', name: 'Ben', email: BEN.email!, emailVerified: true, ...times });
    const { error, revoked } = await signIn(authOf('both'), 'zernio', { ...ANA, email: BEN.email });
    expect([error, revoked]).toEqual(['other_zernio_account', ['z-refresh']]);
    expect(await users()).toEqual(
      expect.arrayContaining([
        { id: 'u-old', email: mail },
        { id: 'u-ben', email: BEN.email },
      ]),
    );
    expect(await openWorkspaces()).toEqual([]);
  });

  it('a person whose Zernio address is unknown here is a new person, and the old workspace stays as it is', async () => {
    await seed({ email: mail, google: 'g-Ana' });
    const { landing } = await signIn(authOf('both'), 'zernio', BEN);
    expect(landing).toBe('/setup?welcome=new');
    expect(await users()).toHaveLength(2);
    expect(await accounts('u-old')).toEqual(['google:g-Ana']);
  });
});

describe('a Zernio login that meets the address of a user', () => {
  const rows = () =>
    db
      .select()
      .from(madisonAuthVerifications)
      .where(sql`identifier like 'zernio-join:%'`);

  it.each(['both', 'zernio'] as const)('%s: joins them after one login with Google in the same browser, once', async (mode) => {
    await signIn(authOf('google'), 'google', googleOf(ANA));
    const [first] = await openWorkspaces();
    const auth = authOf(mode);
    const met = await signIn(auth, 'zernio', ANA);
    expect([met.landing, met.revoked]).toEqual(['/?error=address_in_use', ['z-refresh']]);
    expect([await accounts(), await openWorkspaces()]).toEqual([['google:g-Ana'], [first]]);
    // The cookie is for this browser alone, and the table does not have its token.
    const [cookie] = met.callback.headers.getSetCookie().filter((one) => one.startsWith('madison_zernio_join='));
    expect(cookie).toMatch(/; Path=\/; Max-Age=600; HttpOnly; SameSite=Lax$/);
    expect(JSON.stringify(await rows())).not.toContain(met.held.split('=')[1]);

    expect((await join(auth, ANA, met.held)).landing).toBe('/');
    expect(await accounts()).toEqual(['google:g-Ana', `zernio:${ANA.sub}`]);
    expect(await openWorkspaces()).toEqual([first, first]);
    expect(added.mock.calls.at(-1)?.[1]).toMatchObject({ providerId: 'zernio' });
    expect(await rows()).toEqual([]);
    fakeServices(googleOf(ANA));
    expect(await codeOf(await startJoin(authOf('both'), met.held))).toBe('join_ended');
    // From now on Zernio alone is enough.
    expect((await signIn(auth, 'zernio', ANA)).landing).toBe('/');
    expect(await openWorkspaces()).toEqual([first, first, first]);
  });

  it('is not joined by a login with Google that did not ask for it, nor in another browser', async () => {
    await signIn(authOf('google'), 'google', googleOf(ANA));
    const { held } = await signIn(authOf('both'), 'zernio', ANA);
    expect((await signIn(authOf('both'), 'google', googleOf(ANA), { cookie: held })).landing).toBe('/');
    for (const cookie of ['', 'madison_zernio_join=x', `madison_zernio_join=${'A'.repeat(43)}`])
      expect(await codeOf(await startJoin(authOf('both'), cookie))).toBe('join_ended');
    expect(await accounts()).toEqual(['google:g-Ana']);
  });

  it('is not joined by another Google account: no user is made, and the right one can still do it', async () => {
    await signIn(authOf('google'), 'google', googleOf(ANA));
    const { held } = await signIn(authOf('both'), 'zernio', ANA);
    expect((await join(authOf('both'), BEN, held)).error).toBe('join_other_google');
    expect(await users()).toHaveLength(1);
    await signIn(authOf('both'), 'google', googleOf(BEN));
    const open = await openWorkspaces();
    expect((await join(authOf('both'), BEN, held)).error).toBe('join_other_google');
    expect(await openWorkspaces()).toEqual(open);
    expect(await accounts()).toEqual(['google:g-Ana', 'google:g-Ben']);
    expect((await join(authOf('both'), ANA, held)).landing).toBe('/');
  });

  it('is over after ten minutes, also when the time ends on the way through Google', async () => {
    await signIn(authOf('google'), 'google', googleOf(ANA));
    const { held } = await signIn(authOf('both'), 'zernio', ANA);
    const [row] = await rows();
    expect(row!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);
    fakeServices(googleOf(ANA));
    const started = await startJoin(authOf('both'), held);
    await db
      .update(madisonAuthVerifications)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(madisonAuthVerifications.id, row!.id));
    const url = new URL(((await started.json()) as { url: string }).url);
    const callback = await authOf('both').handler(
      new Request(`${MADISON}/api/auth/callback/google?code=c&state=${url.searchParams.get('state')}`, {
        headers: { Cookie: cookieHeader(started) },
      }),
    );
    expect(callback.headers.get('location')).toContain('error=join_ended');
    expect(await codeOf(await startJoin(authOf('both'), held))).toBe('join_ended');
    expect(await accounts()).toEqual(['google:g-Ana']);
  });

  it('on https the cookie is of this very host, and no other name counts', async () => {
    await seed({ email: 'ana@example.org', google: 'g-Ana' });
    const site = 'https://madison.example';
    const auth = createCloudAuth({ ...configOf('both'), baseUrl: site }, db, partsOf());
    fakeServices(ANA, {}, 'madison.example');
    const post = (body: Record<string, unknown>, cookie = '') =>
      auth.handler(
        new Request(`${site}/api/auth/sign-in/social`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: site, 'x-captcha-response': 'ok', Cookie: cookie },
          body: JSON.stringify(body),
        }),
      );
    const started = await post(bodyOf('zernio'));
    const state = new URL(((await started.json()) as { url: string }).url).searchParams.get('state');
    const callback = await auth.handler(
      new Request(`${site}/api/auth/callback/zernio?code=c&state=${state}`, { headers: { Cookie: cookieHeader(started) } }),
    );
    const cookie = callback.headers.getSetCookie().find((one) => one.includes('madison_zernio_join='));
    expect(cookie).toMatch(/^__Host-madison_zernio_join=[\w-]{43}; Path=\/; Max-Age=600; HttpOnly; SameSite=Lax; Secure$/);
    const held = cookie!.split(';')[0]!;
    const join = { ...bodyOf('google'), additionalData: { join: true } };
    expect(await codeOf(await post(join, held.replace('__Host-', '')))).toBe('join_ended');
    expect((await post(join, held)).status).toBe(200);
  });

  it('zernio: a user of an older Madison with no Google login keeps their one login, and the page says so', async () => {
    await seed({ email: 'ana@example.org', zernio: 'd'.repeat(24) });
    const auth = authOf('zernio');
    // Nobody has only Google, and the join that the page asks for still starts.
    const { held } = await signIn(auth, 'zernio', ANA);
    expect((await join(auth, ANA, held)).error).toBe('account_not_linked');
    expect(await accounts()).toEqual([`zernio:${'d'.repeat(24)}`]);
    expect(await openWorkspaces()).toEqual([]);
  });

  it('a user whose Zernio login is another one keeps it', async () => {
    await seed({ email: 'ana@example.org', google: 'g-Ana', zernio: 'd'.repeat(24) });
    const { held } = await signIn(authOf('both'), 'zernio', ANA);
    expect((await join(authOf('both'), ANA, held)).error).toBe('other_zernio_account');
    expect(await accounts()).toEqual(['google:g-Ana', `zernio:${'d'.repeat(24)}`]);
  });

  it('a start that asks to join takes no other provider and no other value', async () => {
    fakeServices(ANA);
    for (const [provider, additionalData] of [
      ['zernio', { join: true }],
      ['google', { join: 'yes' }],
      ['google', { join: true, more: 1 }],
    ] as const)
      expect((await start(authOf('both'), { ...bodyOf(provider), additionalData })).status).toBe(400);
  });
});

describe('an invite', () => {
  const inWorkspace = <T>(workspaceId: string, run: (tx: MembersDb) => Promise<T>): Promise<T> =>
    db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.workspace_id', ${workspaceId}, true)`);
      return run(tx as unknown as MembersDb);
    });

  it.each([
    ['the invited address is asked on /join, with no new workspace', BEN, { error: null, open: [null] }],
    ['another address is refused', ANA, { error: 'invite_other_email', open: [] }],
  ])('%s', async (_name, person, expected) => {
    await seed({ email: 'owner@example.org', google: 'g-owner' });
    const { token } = await inWorkspace('adopted', (tx) =>
      createInvite(tx, { workspaceId: 'adopted', inviterId: 'u-old', email: BEN.email!, level: 'chat' }, new Date()),
    );
    const auth = createCloudAuth(configOf('zernio'), db, {
      ...partsOf(),
      checkInvite: (inviteId, invited) => checkInvite(db, { inviteId, person: invited }),
    });
    const { authorizeUrl, error, revoked } = await signIn(auth, 'zernio', person, { body: { additionalData: { invite: token } } });
    expect(authorizeUrl.searchParams.get('scope')).toBe(ZERNIO_IDENTITY_SCOPES);
    expect({ error, open: await openWorkspaces() }).toEqual(expected);
    // An invited person brings no login: the connection is the owner's.
    expect(revoked).toEqual(['z-refresh']);
    expect(connected).not.toHaveBeenCalled();
  });
});

describe('the switch', () => {
  it('google: Zernio has no start and no callback, with or without a client', async () => {
    for (const zernio of [null, client]) {
      const auth = authOf('google', zernio);
      fakeServices(ANA);
      expect((await start(auth, bodyOf('zernio'))).status).toBe(400);
      const callback = await auth.handler(new Request(`${MADISON}/api/auth/callback/zernio?code=c&state=s`));
      expect(callback.headers.get('location') ?? '/?error=').toContain('/?error=');
      expect(callback.headers.get('set-cookie') ?? '').not.toContain('session_token=');
      expect((await signIn(auth, 'google', googleOf(BEN))).error).toBeNull();
      await db.delete(madisonAuthUsers);
      await db.delete(madisonWorkspaces);
      await db.delete(madisonSignups);
    }
  });

  it('zernio: Google has no start and no callback', async () => {
    const auth = authOf('zernio');
    fakeServices(googleOf(ANA));
    expect((await start(auth, bodyOf('google'))).status).toBe(400);
    const callback = await auth.handler(new Request(`${MADISON}/api/auth/callback/google?code=c&state=s`));
    expect(callback.headers.get('location') ?? '/?error=').toContain('/?error=');
    expect(callback.headers.get('set-cookie') ?? '').not.toContain('session_token=');
    expect(await users()).toEqual([]);
  });

  it('a login with Zernio that was open when it was turned off opens nothing', async () => {
    fakeServices(ANA);
    const started = await start(authOf('both'), bodyOf('zernio'));
    const url = new URL(((await started.json()) as { url: string }).url);
    const callback = await authOf('google').handler(
      new Request(`${MADISON}/api/auth/callback/zernio?code=code-1&state=${url.searchParams.get('state')}`, {
        headers: { Cookie: cookieHeader(started) },
      }),
    );
    expect(callback.headers.get('location') ?? '/?error=').toContain('/?error=');
    expect(callback.headers.get('set-cookie') ?? '').not.toContain('session_token=');
    expect(await openWorkspaces()).toEqual([]);
  });

  it('on, then alone, then back: one person keeps one user and one workspace, and each session goes on', async () => {
    await signIn(authOf('google', null), 'google', googleOf(ANA));
    const [first] = await openWorkspaces();
    const { held } = await signIn(authOf('both'), 'zernio', ANA);
    await join(authOf('both'), ANA, held);
    await signIn(authOf('zernio'), 'zernio', ANA);
    await signIn(authOf('google'), 'google', googleOf(ANA));
    expect(await openWorkspaces()).toEqual([first, first, first, first]);
    expect(await users()).toHaveLength(1);
    expect(await accounts()).toEqual(['google:g-Ana', `zernio:${ANA.sub}`]);
    expect(await db.select().from(madisonSignups)).toHaveLength(1);
  });

  it.each(['both', 'google'] as const)(
    '%s: a Google account with the address of a person who came with Zernio opens nothing',
    async (mode) => {
      await signIn(authOf('both'), 'zernio', ANA);
      const before = [await openWorkspaces(), await accounts()];
      const { error } = await signIn(authOf(mode), 'google', googleOf(ANA));
      expect(error).toBe('account_not_linked');
      expect([await openWorkspaces(), await accounts()]).toEqual(before);
      // The person themselves goes on with Zernio.
      expect((await signIn(authOf('both'), 'zernio', ANA)).landing).toBe('/');
    },
  );

  it('zernio: a user with a Google login and no Zernio login still comes in with Google, and nobody else', async () => {
    await signIn(authOf('google'), 'google', googleOf(ANA));
    const [first] = await openWorkspaces();
    const auth = authOf('zernio');
    expect((await signIn(auth, 'google', googleOf(ANA))).landing).toBe('/');
    expect(await openWorkspaces()).toEqual([first, first]);
    // Another Google account makes no user, and no account row.
    expect((await signIn(auth, 'google', googleOf(BEN))).error).toBe('google_not_known');
    expect([await users(), await accounts()]).toEqual([[expect.anything()], ['google:g-Ana']]);
    // Another person is still on the old way, so Google starts; Ana, who has a Zernio login by now, uses that.
    await signIn(authOf('both'), 'google', googleOf(BEN));
    const { held } = await signIn(auth, 'zernio', ANA);
    expect((await join(auth, ANA, held)).landing).toBe('/');
    const open = await openWorkspaces();
    expect((await signIn(auth, 'google', googleOf(ANA))).error).toBe('google_moved');
    expect(await openWorkspaces()).toEqual(open);
    // The last one joins, and Google is closed.
    await join(auth, BEN, (await signIn(auth, 'zernio', BEN)).held);
    fakeServices(googleOf(ANA));
    expect((await start(auth, bodyOf('google'))).status).toBe(400);
  });
});
