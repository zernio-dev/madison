import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({ requireStaffApi: vi.fn(), startAdsLogin: vi.fn(), readAdsLogin: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@madison/core/madison', () => h);

import { logger } from '@madison/core/logger';
import { forgetConnects } from '@/libs/setup/pending-connects';
import { GET, POST } from '../connect/route';

const SITE = 'http://127.0.0.1:3000';
const ID = 'd'.repeat(24);
const post = (body: unknown, { origin = SITE as string | null, host = '127.0.0.1:3000' }: { origin?: string | null; host?: string } = {}) =>
  new Request(`${SITE}/api/setup/connect`, {
    method: 'POST',
    headers: { host, ...(origin ? { origin } : {}) },
    body: JSON.stringify(body),
  });
const read = (state: string, more = '') =>
  new Request(`${SITE}/api/setup/connect?state=${state}${more}`, { headers: { host: '127.0.0.1:3000' } });
const returnUrlOfLastStart = () => new URL(h.startAdsLogin.mock.calls.at(-1)![1] as string);

beforeEach(() => {
  vi.resetAllMocks();
  forgetConnects();
  vi.stubEnv('MADISON_AUTH', 'local');
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'zernio', email: 'person@example.com' });
  h.startAdsLogin.mockResolvedValue({ url: 'https://login.example/start', connectionId: ID });
});
afterEach(() => vi.unstubAllEnvs());

it('logs one line at the start and one at the return, with the platform and whether there was a result', async () => {
  const { state } = await (await POST(post({ platform: 'meta' }))).json();
  h.readAdsLogin.mockResolvedValue({ status: 'pending', message: null });
  await GET(read(state));
  await GET(read(state, '&last=1'));
  h.readAdsLogin.mockResolvedValue({ status: 'failed', message: 'Words of Zernio' });
  await GET(read(state));
  expect(vi.mocked(logger.info).mock.calls).toEqual([
    ['[setup/connect] the login of an ad platform starts', { platform: 'meta' }],
    ['[setup/connect] back from the login of an ad platform', { platform: 'meta', outcome: 'no result' }],
    ['[setup/connect] back from the login of an ad platform', { platform: 'meta', outcome: 'result' }],
  ]);
});

describe('POST /api/setup/connect', () => {
  it('gives the link of the login, and a way back to the page that the person started from', async () => {
    const response = await POST(post({ platform: 'meta', from: 'setup' }));
    expect(response.status).toBe(200);
    const { url, state } = await response.json();
    expect(url).toBe('https://login.example/start');
    expect(state).toMatch(/^[0-9a-f]{32}$/);
    expect(h.startAdsLogin).toHaveBeenCalledWith('meta', `${SITE}/setup?connect=${state}`);
    h.startAdsLogin.mockClear();
    await POST(post({ platform: 'google' }));
    expect(returnUrlOfLastStart().pathname).toBe('/ad-accounts');
    // A page from before the update still sends `settings`, where the ad accounts were.
    await POST(post({ platform: 'google', from: 'settings' }));
    expect(returnUrlOfLastStart().pathname).toBe('/ad-accounts');
  });
  it.each([
    [
      'a logged-out request',
      () =>
        h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' })),
      401,
    ],
    ['an install that is not self-hosted', () => vi.stubEnv('MADISON_AUTH', ''), 404],
  ])('refuses %s, and asks Zernio nothing', async (_name, arrange, status) => {
    arrange();
    expect((await POST(post({ platform: 'google' }))).status).toBe(status);
    expect(h.startAdsLogin).not.toHaveBeenCalled();
  });
  it('takes the change only from a page of this app', async () => {
    for (const origin of [null, 'https://evil.example', 'http://127.0.0.1:4000', 'null'])
      expect((await POST(post({ platform: 'google' }, { origin }))).status).toBe(403);
    expect(h.startAdsLogin).not.toHaveBeenCalled();
  });
  it('sends the person back only to an address of this computer, whatever the Host and Origin say', async () => {
    for (const host of ['evil.example', 'madison.example.com:3000', '192.168.1.5:3000', '127.0.0.1.evil.example'])
      expect((await POST(post({ platform: 'google' }, { origin: `https://${host}`, host }))).status).toBe(403);
    expect(h.startAdsLogin).not.toHaveBeenCalled();
    for (const [host, protocol] of [
      ['localhost:3000', 'http'],
      ['[::1]:3000', 'http'],
      ['127.0.0.1:8080', 'http'],
    ]) {
      expect((await POST(post({ platform: 'google' }, { origin: `${protocol}://${host}`, host }))).status).toBe(200);
      expect(returnUrlOfLastStart().origin).toBe(`${protocol}://${host}`);
    }
  });
  it('takes nothing from the page that could change where the person lands', async () => {
    for (const body of [
      {},
      { platform: 'tiktok' },
      { platform: 'google', from: '/elsewhere' },
      { platform: 'google', from: 'https://evil.example' },
      { platform: 'google', redirectUrl: 'https://evil.example' },
      { platform: 'google', returnUrl: '//evil.example' },
    ])
      expect((await POST(post(body))).status).toBe(400);
    expect(h.startAdsLogin).not.toHaveBeenCalled();
  });
  it('makes a new state for each login', async () => {
    const first = (await (await POST(post({ platform: 'google' }))).json()).state;
    const second = (await (await POST(post({ platform: 'google' }))).json()).state;
    expect(first).not.toBe(second);
  });
  it("relays Zernio's refusal and keeps no state for a login that did not start", async () => {
    h.startAdsLogin.mockRejectedValue(
      new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'Ads add-on required' }),
    );
    const response = await POST(post({ platform: 'google' }));
    expect(response.status).toBe(409);
    const state = new URL(h.startAdsLogin.mock.calls[0][1] as string).searchParams.get('connect')!;
    expect((await GET(read(state))).status).toBe(404);
  });
});

describe('GET /api/setup/connect', () => {
  it('asks Zernio how the login ended, for a state that Madison made, and says which platform it was', async () => {
    const { state } = await (await POST(post({ platform: 'meta' }))).json();
    h.readAdsLogin.mockResolvedValue({ status: 'failed', message: 'You did not allow it' });
    const response = await GET(read(state));
    expect(await response.json()).toEqual({ platform: 'meta', status: 'failed', message: 'You did not allow it' });
    expect(h.readAdsLogin).toHaveBeenCalledWith('meta', ID, {});
  });
  it('knows nothing of a state that Madison did not make, and does not ask Zernio', async () => {
    expect((await GET(read('0'.repeat(32)))).status).toBe(404);
    expect((await GET(read('not-a-state'))).status).toBe(400);
    expect((await GET(new Request(`${SITE}/api/setup/connect`, { headers: { host: '127.0.0.1:3000' } }))).status).toBe(400);
    expect(h.readAdsLogin).not.toHaveBeenCalled();
  });
  it('is for the logged-in owner of a self-hosted install only', async () => {
    const { state } = await (await POST(post({ platform: 'google' }))).json();
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await GET(read(state))).status).toBe(401);
    h.requireStaffApi.mockResolvedValue({});
    vi.stubEnv('MADISON_AUTH', '');
    expect((await GET(read(state))).status).toBe(404);
    expect(h.readAdsLogin).not.toHaveBeenCalled();
  });
});
