import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// "Connect Zernio" of a hosted workspace: the start, the way back and the disconnect. Only an owner, from a page of this app; the way
// back works only in the browser, for the person and in the workspace of the start, once in time.

const h = vi.hoisted(() => ({
  role: 'owner' as string | null,
  stored: 'none' as string,
  login: undefined as undefined | { zernioWorkspaceId: string | null; scope: string },
  readOnlyChosen: false,
  closeBar: vi.fn(),
  tryRules: vi.fn(),
  inWorkspace: vi.fn(),
  requireStaffApi: vi.fn(),
  exchange: vi.fn(),
  identity: vi.fn(),
  connect: vi.fn(),
  never: vi.fn(),
  end: vi.fn(),
  disconnect: vi.fn(),
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@madison/core/madison/workspaces', () => ({
  withMadisonRequest: h.inWorkspace,
}));
vi.mock('@madison/core/db/client', () => ({
  getDb: () => ({}),
  withWorkspace: async (_workspaceId: string, run: (db: unknown) => Promise<unknown>) =>
    run({ select: () => ({ from: () => ({ where: () => ({ limit: async () => (h.role ? [{ role: h.role }] : []) }) }) }) }),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
vi.mock('@madison/core/madison/setup/cloud-keys', () => ({
  closeRightBar: h.closeBar,
  readCloudKeys: async () => ({ canStore: true, zernioLogin: { state: 'none', workspaceName: null, mayWrite: false, connectedBy: null } }),
  withLastCalls: async (_db: unknown, keys: unknown) => keys,
}));
vi.mock('@madison/core/madison', () => ({ tryFailedRulesAgain: h.tryRules }));
vi.mock('@madison/core/madison/zernio-login/login', async (importOriginal) => {
  const real = await importOriginal<typeof import('@madison/core/madison/zernio-login/login')>();
  return {
    ...real,
    readZernioLoginStatus: async () => ({
      state: h.stored,
      zernioWorkspaceId: h.login?.zernioWorkspaceId ?? null,
      mayWrite: h.login !== undefined && real.mayWrite(h.login),
      readOnlyChosen: h.readOnlyChosen,
    }),
    readZernioLogin: async () => ({ state: h.stored, ...(h.login ? { login: h.login } : {}) }),
  };
});
vi.mock('@madison/core/madison/zernio-login/identity', () => ({ readZernioIdentity: h.identity }));
vi.mock('@madison/core/madison/zernio-login/hosted-login', () => ({
  connectHostedLogin: h.connect,
  neverConnected: h.never,
  endZernioTokens: h.end,
  disconnectHostedLogin: h.disconnect,
}));
vi.mock('@madison/core/madison/zernio-login/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@madison/core/madison/zernio-login/client')>()),
  exchangeZernioCode: h.exchange,
}));

import { GET } from '../zernio-login/callback/route';
import { DELETE as CLOSE_BAR } from '../zernio-login/bar/route';
import { MembersError } from '@madison/core/madison/members/members';
import { DELETE, POST } from '../zernio-login/route';
import { landingOf, startZernioConnect } from '@/libs/setup/zernio-connect';

const SITE = 'https://madison.example';
const OWNER = { userId: 'user-1', email: 'owner@a.example', name: 'Owner', image: null, workspaceId: 'a' };
const TOKENS = {
  accessToken: 'made-up-access',
  refreshToken: 'made-up-refresh',
  accessExpiresAt: new Date('2026-12-22T01:00:00Z'),
  scope: 'ads:read',
};
const IDENTITY = { userId: 'z-1', workspace: { id: 'zw-1', name: 'Acme' } };
const SETTINGS = {
  MADISON_MODE: 'cloud',
  MADISON_SIGN_IN: 'both',
  BETTER_AUTH_URL: SITE,
  BETTER_AUTH_SECRET: 'a-test-secret-that-is-long-enough-for-better-auth-0123456789',
  GOOGLE_CLIENT_ID: 'google-client',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  TURNSTILE_SITE_KEY: 'turnstile-site',
  TURNSTILE_SECRET_KEY: 'turnstile-secret',
  ZERNIO_URL: 'https://zernio.test',
  ZERNIO_LOGIN_CLIENT_ID: 'cloud-client',
  ZERNIO_LOGIN_CLIENT_SECRET: 'cloud-secret',
};

const change = (method: 'POST' | 'DELETE', { body, origin = SITE as string | null } = {} as { body?: unknown; origin?: string | null }) =>
  new Request(`${SITE}/api/settings/zernio-login`, {
    method,
    headers: { host: 'madison.example', ...(origin ? { origin } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** The start: the address of Zernio's page, and the cookie of the browser. */
async function begin(
  from: 'setup' | 'settings' | 'monitoring' | 'rules' | 'chat' | 'brain' | 'accounts' = 'settings',
  wish?: 'connect' | 'allow' | 'read-only',
) {
  const response = await POST(change('POST', { body: { from, ...(wish ? { wish } : {}) } }));
  expect(response.status).toBe(200);
  const url = new URL(((await response.json()) as { url: string }).url);
  const cookie = response.headers.get('set-cookie')!;
  return { url, cookie, state: url.searchParams.get('state')! };
}
async function back(query: Record<string, string>, cookie = '') {
  const response = await GET(
    new Request(`${SITE}/api/settings/zernio-login/callback?${new URLSearchParams(query)}`, { headers: { cookie: cookie.split(';')[0]! } }),
  );
  expect(response.status).toBe(303);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  return { to: response.headers.get('location'), cookie: response.headers.get('set-cookie') };
}

beforeEach(() => {
  vi.resetAllMocks();
  h.role = 'owner';
  h.stored = 'none';
  h.login = undefined;
  h.readOnlyChosen = false;
  h.inWorkspace.mockImplementation((_workspaceId: string, run: () => Promise<unknown>) => run());
  for (const [name, value] of Object.entries(SETTINGS)) vi.stubEnv(name, value);
  h.requireStaffApi.mockResolvedValue(OWNER);
  h.exchange.mockResolvedValue({ ok: true, tokens: TOKENS });
  h.identity.mockResolvedValue(IDENTITY);
  h.connect.mockResolvedValue('stored');
  h.disconnect.mockResolvedValue('ended');
  h.tryRules.mockResolvedValue(undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the start', () => {
  it('gives the owner Zernio’s page, with its own way back, and keeps the rest in a cookie that no script reads', async () => {
    const { url, cookie } = await begin();
    expect(url.origin + url.pathname).toBe('https://zernio.test/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'cloud-client',
      redirect_uri: `${SITE}/api/settings/zernio-login/callback`,
      scope: 'accounts:read accounts:write ads:read ads:write email',
      code_challenge_method: 'S256',
    });
    expect(cookie).toMatch(/^madison_zernio_connect=.*; Path=\/api\/settings\/zernio-login; Max-Age=900; HttpOnly; SameSite=Lax; Secure$/);
    expect(url.toString()).not.toContain('cloud-secret');
  });

  it('asks Zernio only for reading on the way down, and on each way but "Allow changes" while “Read only” is chosen', async () => {
    const READS = 'accounts:read ads:read email';
    const ALL = 'accounts:read accounts:write ads:read ads:write email';
    const asked = async (wish: 'connect' | 'allow' | 'read-only') => (await begin('rules', wish)).url.searchParams.get('scope');
    expect([await asked('connect'), await asked('allow'), await asked('read-only')]).toEqual([ALL, ALL, READS]);
    h.readOnlyChosen = true;
    expect([await asked('connect'), await asked('allow'), await asked('read-only')]).toEqual([READS, ALL, READS]);
  });

  it('closes the bar of the right for this owner only from a page of this app, and answers with the state', async () => {
    const bar = (origin: string | null = SITE) =>
      CLOSE_BAR(
        new Request(`${SITE}/api/settings/zernio-login/bar`, {
          method: 'DELETE',
          headers: { host: 'madison.example', ...(origin ? { origin } : {}) },
        }),
      );
    const answer = await bar();
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ canChange: true, zernioLogin: { state: 'none' } });
    expect(h.closeBar).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'user-1');
    expect((await bar('https://other.example')).status).toBe(403);
    h.role = 'member';
    expect((await bar()).status).toBe(403);
    vi.stubEnv('MADISON_MODE', 'self-hosted');
    expect((await bar()).status).toBe(404);
    expect(h.closeBar).toHaveBeenCalledOnce();
  });

  it('refuses a member, another site and a made-up page, and starts nothing', async () => {
    expect((await POST(change('POST', { body: { from: '//other.example' } }))).status).toBe(400);
    expect((await POST(change('POST', { body: { from: 'setup', wish: 'sign-in' } }))).status).toBe(400);
    expect((await POST(change('POST', { body: { from: 'setup' }, origin: 'https://other.example' }))).status).toBe(403);
    expect((await DELETE(change('DELETE', { origin: null }))).status).toBe(403);
    h.role = 'member';
    expect((await POST(change('POST', { body: { from: 'setup' } }))).status).toBe(403);
    expect((await DELETE(change('DELETE'))).status).toBe(403);
    expect(h.disconnect).not.toHaveBeenCalled();
  });

  it('changes the workspace that the owner check was for, also when the session opens another one meanwhile', async () => {
    h.requireStaffApi.mockReset();
    h.requireStaffApi.mockResolvedValueOnce(OWNER).mockResolvedValue({ ...OWNER, workspaceId: 'b' });
    expect((await DELETE(change('DELETE'))).status).toBe(200);
    expect(h.disconnect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspaceId: 'a' }));
  });

  it('is there with Google only for a workspace that has a login already', async () => {
    vi.stubEnv('MADISON_SIGN_IN', 'google');
    expect((await POST(change('POST', { body: { from: 'setup' } }))).status).toBe(404);
    h.stored = 'reconnect';
    expect((await POST(change('POST', { body: { from: 'setup' } }))).status).toBe(200);
  });

  it('is not there on a self-hosted Madison', async () => {
    vi.stubEnv('MADISON_MODE', 'self-hosted');
    expect((await POST(change('POST', { body: { from: 'setup' } }))).status).toBe(404);
    expect((await DELETE(change('DELETE'))).status).toBe(404);
    expect((await GET(new Request(`${SITE}/api/settings/zernio-login/callback?code=c&state=s`))).status).toBe(404);
  });
});

describe('the way back', () => {
  it.each([
    ['setup', '/setup'],
    ['settings', '/settings'],
    ['monitoring', '/'],
    ['rules', '/rules'],
    ['chat', '/chat'],
    ['brain', '/brain'],
    ['accounts', '/ad-accounts'],
  ] as const)('stores the login and lands on the page of the start: %s', async (from, page) => {
    const { state, cookie } = await begin(from);
    const landed = await back({ code: 'code-1', state }, cookie);
    expect(landed.to).toBe(`${page}?zernio=stored`);
    expect(landed.cookie).toContain('Max-Age=0');
    expect(h.exchange).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ clientSecret: 'cloud-secret' }),
      expect.objectContaining({ code: 'code-1', codeVerifier: expect.stringMatching(/^[\w-]{64}$/) }),
    );
    expect(h.connect).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ workspaceId: 'a', userId: 'user-1', intent: 'connect', identity: IDENTITY }),
    );
  });

  it('reports the first connection of a workspace for the ads, once it is stored, and never without the settings', async () => {
    const sent = vi.fn<typeof fetch>(async () => new Response('{}', { status: 202 }));
    vi.stubGlobal('fetch', sent);
    h.never.mockResolvedValue(true);
    const connect = async () => {
      const { state, cookie } = await begin('setup');
      const headers = { cookie: `${cookie.split(';')[0]}; _zid=visitor-1; madison_ads=yes` };
      const query = new URLSearchParams({ code: 'code-1', state });
      return (await GET(new Request(`${SITE}/api/settings/zernio-login/callback?${query}`, { headers }))).headers.get('location');
    };
    try {
      await connect();
      expect(h.never).not.toHaveBeenCalled();
      vi.stubEnv('ZERNIO_TRACKING_KEY', 'made-up-key');
      vi.stubEnv('ZERNIO_TRACKING_PROFILE_ID', 'made-up-profile');
      h.connect.mockResolvedValue('no-ads');
      await connect();
      expect(sent).not.toHaveBeenCalled();
      h.connect.mockResolvedValue('stored');
      expect(await connect()).toBe('/setup?zernio=stored');
      expect(sent).toHaveBeenCalledOnce();
      expect(JSON.parse(String(sent.mock.calls[0]![1]?.body)).events[0].eventName).toBe('MadisonConnected');
      h.never.mockResolvedValue(false);
      await connect();
      expect(sent).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  const READ = 'accounts:read ads:read';
  const WRITE = `${READ} accounts:write ads:write`;
  it.each([
    ['the right to change ads', 'connected', 'zw-1', READ, WRITE, 'now-may-write', 1],
    ['the same rights', 'connected', 'zw-1', WRITE, WRITE, 'renewed', 1],
    ['no right to change ads again', 'connected', 'zw-1', READ, READ, 'still-read-only', 0],
    ['a login that ended', 'reconnect', 'zw-1', READ, READ, 'renewed', 0],
    ['a login that ended, now with the right', 'reconnect', 'zw-1', READ, WRITE, 'now-may-write', 1],
    ['a login that ended and had the right, now without it', 'reconnect', 'zw-1', WRITE, READ, 'now-read-only', 0],
    ['another Zernio workspace', 'connected', 'zw-2', READ, READ, 'stored', 0],
    ['a workspace that was not known', 'connected', null, READ, READ, 'stored', 0],
  ])('over a login of before: %s', async (_name, state, zernioWorkspaceId, had, gets, word, tries) => {
    h.stored = state;
    h.login = { zernioWorkspaceId, scope: had };
    h.exchange.mockResolvedValue({ ok: true, tokens: { ...TOKENS, scope: gets } });
    // Rules that cannot be tried again do not cost the connection.
    h.tryRules.mockRejectedValue(new Error('no database'));
    const start = await begin('setup');
    expect((await back({ code: 'code-1', state: start.state }, start.cookie)).to).toBe(`/setup?zernio=${word}`);
    expect(h.tryRules).toHaveBeenCalledTimes(tries);
    if (tries === 0) return;
    // In the workspace of the person, and with the new login: after it is stored.
    expect(h.inWorkspace).toHaveBeenCalledExactlyOnceWith('a', h.tryRules, process.env, 'user-1');
    expect(h.tryRules.mock.invocationCallOrder[0]!).toBeGreaterThan(h.connect.mock.invocationCallOrder[0]!);
  });

  it.each([
    ['down', 'read-only', 'connected', WRITE, false, READ, 'now-read-only'],
    ['down, after the login ended', 'read-only', 'reconnect', WRITE, false, READ, 'now-read-only'],
    ['down, and it could only read before', 'read-only', 'connected', READ, false, READ, 'renewed'],
    ['up', 'allow', 'connected', READ, true, WRITE, 'now-may-write'],
    ['up, and Zernio gave no more', 'allow', 'connected', READ, true, READ, 'still-read-only'],
    ['up after the login ended, and Zernio gave no more', 'allow', 'reconnect', READ, true, READ, 'still-read-only'],
    ['up after a login with the right ended, and Zernio gave less', 'allow', 'reconnect', WRITE, false, READ, 'now-read-only'],
    ['again after a login with the right ended, and Zernio gave less', 'connect', 'reconnect', WRITE, false, READ, 'now-read-only'],
    ['again, with “Read only” chosen', 'connect', 'connected', READ, true, READ, 'renewed'],
    ['again, with “Read only” chosen, after it ended', 'connect', 'reconnect', READ, true, READ, 'renewed'],
  ] as const)(
    '%s: what Zernio gave counts, and the wish is the one that was pressed',
    async (_name, wish, state, had, chosen, gets, word) => {
      h.stored = state;
      h.readOnlyChosen = chosen;
      h.login = { zernioWorkspaceId: 'zw-1', scope: had };
      h.exchange.mockResolvedValue({ ok: true, tokens: { ...TOKENS, scope: gets } });
      const start = await begin('settings', wish);
      expect((await back({ code: 'code-1', state: start.state }, start.cookie)).to).toBe(`/settings?zernio=${word}`);
      expect(h.connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ intent: wish }));
    },
  );

  it('says what came of it, in one of the fixed words', async () => {
    for (const outcome of ['kept', 'kept-may-write', 'kept-read-only', 'kept-key', 'no-ads']) {
      h.connect.mockResolvedValue(outcome);
      const { state, cookie } = await begin();
      expect((await back({ code: 'code-1', state }, cookie)).to).toBe(`/settings?zernio=${outcome}`);
    }
    const { state, cookie } = await begin();
    expect((await back({ error: 'access_denied', state }, cookie)).to).toBe('/settings?zernio=denied');
    expect((await back({ error: '"><script>', error_description: 'text of a stranger', state }, cookie)).to).toBe(
      '/settings?zernio=failed',
    );
    expect((await back({ state }, cookie)).to).toBe('/settings?zernio=failed');
  });

  it('works only with the cookie, the state, the person, the workspace and the time of the start', async () => {
    const { state, cookie } = await begin();
    const query = { code: 'code-1', state };
    const expired = '/settings?zernio=expired';
    expect((await back(query)).to).toBe(expired);
    // An old tab: the cookie of the newer start stays.
    const old = await back({ ...query, state: 'other' }, cookie);
    expect([old.to, old.cookie ?? '']).toEqual([expired, '']);
    const [name, value] = cookie.split(';')[0]!.split('=') as [string, string];
    const [payload, mac] = value.split('.') as [string, string];
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), workspaceId: 'b' })).toString(
      'base64url',
    );
    for (const bad of [`${forged}.${mac}`, `${payload}.${mac.slice(1)}`, payload, `${payload}.${mac}.x`, '%%%.%%%'])
      expect((await back(query, `${name}=${bad}`)).to).toBe(expired);
    for (const other of [{ userId: 'user-2' }, { workspaceId: 'b' }]) {
      h.requireStaffApi.mockResolvedValue({ ...OWNER, ...other });
      expect((await back(query, cookie)).to).toBe(expired);
    }
    h.requireStaffApi.mockResolvedValue(OWNER);
    vi.useFakeTimers({ now: Date.now() + 16 * 60_000, toFake: ['Date'] });
    expect((await back(query, cookie)).to).toBe(expired);
    expect(h.exchange).not.toHaveBeenCalled();
  });

  it('a person who is no owner any more, or logged out, stores nothing', async () => {
    const { state, cookie } = await begin();
    h.role = 'member';
    expect((await back({ code: 'code-1', state }, cookie)).to).toBe('/settings?zernio=not-owner');
    expect(h.exchange).not.toHaveBeenCalled();
    // Between the check and the moment that the login is stored.
    h.role = 'owner';
    h.connect.mockRejectedValueOnce(new MembersError('not-owner'));
    expect((await back({ code: 'code-1', state }, cookie)).to).toBe('/settings?zernio=not-owner');
    h.requireStaffApi.mockRejectedValue(new Error('logged out'));
    expect((await back({ code: 'code-1', state }, cookie)).to).toBe('/?error=signed_out&next=%2Fsettings');
    expect(h.exchange).toHaveBeenCalledOnce();
  });

  it('ends a login whose person Zernio does not name, and says whose side it was on', async () => {
    const { state, cookie } = await begin();
    const failed = '/settings?zernio=failed';
    h.identity.mockResolvedValue(null);
    expect((await back({ code: 'code-1', state }, cookie)).to).toBe(failed);
    expect(h.end).toHaveBeenCalledExactlyOnceWith(TOKENS, expect.anything());
    h.identity.mockResolvedValue(IDENTITY);
    // Zernio had given the access.
    h.connect.mockRejectedValue(new Error('no database'));
    expect((await back({ code: 'code-1', state }, cookie)).to).toBe('/settings?zernio=not-saved');
    h.exchange.mockResolvedValue({ ok: false, why: 'refused' });
    expect((await back({ code: 'code-1', state }, cookie)).to).toBe(failed);
  });
});

describe('the way back of a login that went on to connect the workspace', () => {
  const START = { client: { zernioUrl: 'https://zernio.test', clientId: 'cloud-client', clientSecret: 'cloud-secret' }, baseUrl: SITE };
  const goOn = (to = '/setup?welcome=new') => {
    const login = { zernioUserId: IDENTITY.userId, to };
    const who = { workspaceId: 'a', userId: 'user-1', from: 'setup' as const, login };
    const { url, cookie } = startZernioConnect({ ...START, secret: SETTINGS.BETTER_AUTH_SECRET }, who);
    return { cookie, state: new URL(url).searchParams.get('state')! };
  };
  const all = async (query: Record<string, string>, cookie: string) =>
    GET(
      new Request(`${SITE}/api/settings/zernio-login/callback?${new URLSearchParams(query)}`, {
        headers: { cookie: cookie.split(';')[0]! },
      }),
    );

  it.each(['stored', 'kept', 'kept-key'])('%s: opens the page of the login, with no word, and the browser is known', async (outcome) => {
    h.connect.mockResolvedValue(outcome);
    const { state, cookie } = goOn('/join?next=%2Frules');
    const response = await all({ code: 'code-1', state }, cookie);
    expect(response.headers.get('location')).toBe('/join?next=%2Frules');
    expect(response.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^madison_zernio_connect=; .*Max-Age=0/),
      expect.stringMatching(/^madison_zernio_known=1; Path=\/api\/auth; .*HttpOnly; SameSite=Lax; Secure$/),
    ]);
    // As a sign-in: it never moves a workspace, nor connects one that a person disconnected meanwhile.
    expect(h.connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspaceId: 'a', userId: 'user-1', intent: 'sign-in' }));
  });

  it('another Zernio account in the second answer connects nothing, its login ends, and the set-up says so', async () => {
    h.identity.mockResolvedValue({ ...IDENTITY, userId: 'z-2' });
    const { state, cookie } = goOn();
    expect((await back({ code: 'code-1', state }, cookie)).to).toBe('/setup?welcome=new&zernio=other-account');
    expect(h.connect).not.toHaveBeenCalled();
    expect(h.end).toHaveBeenCalledExactlyOnceWith(TOKENS, expect.anything());
  });

  it('a no at Zernio, no right to ads, or an error opens the set-up with the reason, and never goes to Zernio again', async () => {
    // An owner of before is not told that the workspace is new; a new person still is. The page that they asked for stays, and an invite comes first.
    for (const [to, landing] of [
      ['/join', '/setup?zernio=denied'],
      ['/join?next=%2Frules', '/setup?next=%2Frules&zernio=denied'],
      ['/join?invite=abc&next=%2Frules', '/join?invite=abc&next=%2Frules'],
      ['/setup?welcome=new', '/setup?welcome=new&zernio=denied'],
      // The page that they asked for stays in the address.
      ['/setup?next=%2Frules&welcome=new', '/setup?next=%2Frules&welcome=new&zernio=denied'],
    ] as const) {
      const refused = goOn(to);
      expect((await back({ error: 'access_denied', state: refused.state }, refused.cookie)).to).toBe(landing);
    }
    for (const outcome of ['no-ads', 'other-workspace'] as const) {
      h.connect.mockResolvedValue(outcome);
      const little = goOn();
      const landed = await back({ code: 'code-1', state: little.state }, little.cookie);
      expect(landed.to).toBe(`/setup?welcome=new&zernio=${outcome}`);
      expect(landed.cookie).not.toContain('madison_zernio_known=1');
    }
    h.connect.mockRejectedValue(new Error('no database'));
    const failed = goOn();
    expect((await back({ code: 'code-1', state: failed.state }, failed.cookie)).to).toBe('/setup?welcome=new&zernio=not-saved');
  });

  it('is of the person and the workspace of the login', async () => {
    const { state, cookie } = goOn();
    for (const other of [{ userId: 'user-2' }, { workspaceId: 'b' }]) {
      h.requireStaffApi.mockResolvedValue({ ...OWNER, ...other });
      expect((await back({ code: 'code-1', state }, cookie)).to).toBe('/settings?zernio=expired');
    }
    expect(h.exchange).not.toHaveBeenCalled();
  });

  it('leads only to a page of this app', () => {
    for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', '', `/${'a'.repeat(1600)}`])
      expect(landingOf(bad)).toBe('/');
    expect(landingOf('/join?next=%2Fchat')).toBe('/join?next=%2Fchat');
    // Too long for the cookie: the page that the person asked for goes, and what the login says stays.
    expect(landingOf(`/setup?next=${'a'.repeat(1600)}&welcome=new`)).toBe('/setup?welcome=new');
  });
});

describe('the disconnect', () => {
  it.each([
    ['ended', true],
    ['none', true],
    ['not-confirmed', false],
  ])('answers with what the workspace has now: %s', async (outcome, ended) => {
    h.disconnect.mockResolvedValue(outcome);
    const response = await DELETE(change('DELETE'));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ended, canChange: true, zernioLogin: { state: 'none' } });
    expect(h.disconnect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspaceId: 'a', userId: 'user-1' }));
  });
});
