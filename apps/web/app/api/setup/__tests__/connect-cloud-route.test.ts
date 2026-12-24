import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  startAdsLogin: vi.fn(),
  readAdsLogin: vi.fn(),
  role: 'owner' as string | null,
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', async (actual) => ({
  ...(await actual<typeof import('@/libs/auth')>()),
  requireStaffApi: h.requireStaffApi,
}));
vi.mock('@madison/core/db/client', async (actual) => ({
  ...(await actual<typeof import('@madison/core/db/client')>()),
  withWorkspace: async (_id: string, run: (db: unknown) => Promise<unknown>) => run({}),
}));
vi.mock('@madison/core/madison/members/members', async (actual) => ({
  ...(await actual<typeof import('@madison/core/madison/members/members')>()),
  roleOf: async () => h.role,
}));
// withApiErrors opens the member's workspace in the cloud (request-workspace.test.ts tests that); here it only runs the handler.
vi.mock('@madison/core/madison/workspaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (_workspaceId: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('@madison/core/madison', () => ({
  startAdsLogin: h.startAdsLogin,
  readAdsLogin: h.readAdsLogin,
}));

import { logger } from '@madison/core/logger';
import { CLOUD_CONNECT_COOKIE, sealCloudConnect } from '@/libs/setup/pending-connects';
import { GET, POST } from '../connect/route';

const APP = 'https://app.example.org';
const SECRET = 'a-test-secret-of-at-least-32-characters-0000';
const ID = 'd'.repeat(24);
const OTHER_ID = 'e'.repeat(24);
const STATE = 'f'.repeat(32);

const post = (body: unknown, { origin = APP, host = 'app.example.org' }: { origin?: string; host?: string } = {}) =>
  new Request(`${APP}/api/setup/connect`, { method: 'POST', headers: { host, origin }, body: JSON.stringify(body) });
const read = (state: string, cookie?: string, more = '') =>
  new Request(`${APP}/api/setup/connect?state=${state}${more}`, {
    headers: { host: 'app.example.org', ...(cookie === undefined ? {} : { cookie: `other=1; ${CLOUD_CONNECT_COOKIE}=${cookie}` }) },
  });
const sealed = (over: Partial<{ workspaceId: string; userId: string; state: string; connectionId: string }> = {}, secret = SECRET) =>
  sealCloudConnect(secret, { workspaceId: 'ws-1', userId: 'u1', state: STATE, platform: 'google', connectionId: ID, ...over });
/** The cookie that a response sets, as the browser reads it. */
const setCookie = (response: Response) => response.headers.get('set-cookie') ?? '';

beforeEach(() => {
  vi.resetAllMocks();
  h.role = 'owner';
  vi.stubEnv('MADISON_AUTH', '');
  vi.stubEnv('MADISON_MODE', 'cloud');
  vi.stubEnv('BETTER_AUTH_URL', APP);
  vi.stubEnv('BETTER_AUTH_SECRET', SECRET);
  for (const name of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'TURNSTILE_SECRET_KEY', 'TURNSTILE_SITE_KEY']) vi.stubEnv(name, 'test');
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'ws-1', userId: 'u1', email: 'owner@example.org' });
  h.startAdsLogin.mockResolvedValue({ url: 'https://login.example/start', connectionId: ID });
  h.readAdsLogin.mockResolvedValue({ status: 'connected', message: null });
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/setup/connect in the cloud', () => {
  it("an owner starts Zernio's login; the way back is the app's own address, and the login waits in a signed cookie", async () => {
    const response = await POST(post({ platform: 'meta', from: 'setup' }));
    expect(response.status).toBe(200);
    const { url, state } = await response.json();
    expect(url).toBe('https://login.example/start');
    expect(h.startAdsLogin).toHaveBeenCalledWith('meta', `${APP}/setup?connect=${state}`);
    const cookie = setCookie(response);
    expect(cookie).toContain(`${CLOUD_CONNECT_COOKIE}=`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=strict/i);
    expect(cookie).toContain('Path=/api/setup/connect');
    expect(cookie).toContain('Max-Age=3600');
  });

  it('a member starts none, and Zernio is not asked', async () => {
    h.role = 'member';
    const response = await POST(post({ platform: 'google' }));
    expect(response.status).toBe(403);
    expect(setCookie(response)).toBe('');
    expect(h.startAdsLogin).not.toHaveBeenCalled();
  });

  it('takes the change only from a page of this app', async () => {
    expect((await POST(post({ platform: 'google' }, { origin: 'https://evil.example' }))).status).toBe(403);
    expect(h.startAdsLogin).not.toHaveBeenCalled();
  });

  it('sends the person back to the address of the app, whatever the Host says', async () => {
    const response = await POST(post({ platform: 'google', from: 'accounts' }, { origin: 'https://other.example', host: 'other.example' }));
    expect(response.status).toBe(200);
    const back = new URL(h.startAdsLogin.mock.calls[0]![1] as string);
    expect(back.origin).toBe(APP);
    expect(back.pathname).toBe('/ad-accounts');
    expect([...back.searchParams.keys()]).toEqual(['connect']);
  });

  it('takes no address from the page', async () => {
    for (const body of [
      { platform: 'google', from: 'https://evil.example/app' },
      { platform: 'google', returnUrl: 'https://evil.example' },
    ])
      expect((await POST(post(body))).status).toBe(400);
    expect(h.startAdsLogin).not.toHaveBeenCalled();
  });
});

describe('GET /api/setup/connect in the cloud', () => {
  it("reads the login of the cookie from Zernio, with the workspace's key, and clears the cookie: one use", async () => {
    const response = await GET(read(STATE, sealed()));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ platform: 'google', status: 'connected', message: null });
    expect(h.readAdsLogin).toHaveBeenCalledWith('google', ID, {});
    const cleared = setCookie(response);
    expect(cleared).toContain(`${CLOUD_CONNECT_COOKIE}=;`);
    expect(cleared).toContain('Max-Age=0');
    expect(cleared).toContain('Path=/api/setup/connect');
  });

  it('logs one line at the start and one at the return, with the platform and whether there was a result', async () => {
    const lines = () => vi.mocked(logger.info).mock.calls;
    await POST(post({ platform: 'google', from: 'setup' }));
    expect(lines()).toEqual([['[setup/connect] the login of an ad platform starts', { platform: 'google' }]]);
    vi.mocked(logger.info).mockClear();
    // The page asks again: no line until its last question.
    h.readAdsLogin.mockResolvedValue({ status: 'pending', message: null });
    await GET(read(STATE, sealed()));
    expect(lines()).toEqual([]);
    await GET(read(STATE, sealed(), '&last=1'));
    expect(lines()).toEqual([['[setup/connect] back from the login of an ad platform', { platform: 'google', outcome: 'no result' }]]);
    for (const status of ['connected', 'failed']) {
      vi.mocked(logger.info).mockClear();
      h.readAdsLogin.mockResolvedValue({ status, message: 'Words of Zernio' });
      await GET(read(STATE, sealed()));
      expect(lines()).toEqual([['[setup/connect] back from the login of an ad platform', { platform: 'google', outcome: 'result' }]]);
    }
  });

  it('a login that could not start, and one that Madison does not know, log no line', async () => {
    h.startAdsLogin.mockRejectedValue(new Error('Zernio is down'));
    await POST(post({ platform: 'google' }));
    await GET(read(STATE, undefined, '&last=1'));
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('keeps the cookie while the login has no result, so the page can ask again', async () => {
    h.readAdsLogin.mockResolvedValueOnce({ status: 'pending', message: null });
    const response = await GET(read(STATE, sealed()));
    expect(await response.json()).toEqual({ platform: 'google', status: 'pending', message: null });
    expect(setCookie(response)).toBe('');
  });

  it.each([
    ['no cookie', undefined],
    ['a cookie of another state', sealed({ state: 'a'.repeat(32) })],
    ['a cookie of another workspace', sealed({ workspaceId: 'ws-2' })],
    ['a cookie of another person of the workspace', sealed({ userId: 'u2' })],
    ['a cookie signed with another secret', sealed({}, 'another-secret-of-at-least-32-characters-00')],
    [
      'a cookie whose login was changed',
      sealed().replace(/^[^.]+/, Buffer.from(JSON.stringify({ connectionId: OTHER_ID })).toString('base64url')),
    ],
    ['a cookie that is no cookie of ours', 'x.y'],
  ])('knows nothing of %s, and asks Zernio nothing', async (_name, cookie) => {
    expect((await GET(read(STATE, cookie))).status).toBe(404);
    expect(h.readAdsLogin).not.toHaveBeenCalled();
  });

  it('a cookie that is over knows nothing', async () => {
    const old = sealCloudConnect(
      SECRET,
      { workspaceId: 'ws-1', userId: 'u1', state: STATE, platform: 'google', connectionId: ID },
      Date.now() - 2 * 3600_000,
    );
    expect((await GET(read(STATE, old))).status).toBe(404);
    expect(h.readAdsLogin).not.toHaveBeenCalled();
  });

  it('reads every cookie of the name, and opens only the one that this app signed', async () => {
    const request = new Request(`${APP}/api/setup/connect?state=${STATE}`, {
      headers: { host: 'app.example.org', cookie: `${CLOUD_CONNECT_COOKIE}=forged.value; ${CLOUD_CONNECT_COOKIE}=${sealed()}` },
    });
    expect((await GET(request)).status).toBe(200);
    expect(h.readAdsLogin).toHaveBeenCalledWith('google', ID, {});
  });

  it('takes the state and two words of a fixed list from the address: what else Zernio adds is not read', async () => {
    const said = `connectionId=${OTHER_ID}&connected=googleads&dashboard_url=https://evil.example&reason=enterprise_required&can_add_card=x`;
    const request = new Request(`${APP}/api/setup/connect?state=${STATE}&${said}`, {
      headers: { host: 'app.example.org', cookie: `${CLOUD_CONNECT_COOKIE}=${sealed()}` },
    });
    expect((await GET(request)).status).toBe(200);
    expect(h.readAdsLogin).toHaveBeenCalledWith('google', ID, { reason: 'enterprise_required' });
  });
});
