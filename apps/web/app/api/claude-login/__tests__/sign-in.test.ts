import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  read: vi.fn(),
  start: vi.fn(),
  cancel: vi.fn(),
  log: vi.fn(),
  prove: vi.fn(),
  open: true,
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: h.log, warn: h.log, error: h.log } }));
vi.mock('next/headers', () => ({ cookies: async () => ({ has: () => false }) }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@madison/core/madison/workspaces', async (actual) => ({
  ...(await actual<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (_id: string, run: () => unknown) => run(),
}));
vi.mock('@madison/core/madison', () => ({
  readClaudeSignIn: h.read,
  startClaudeSignIn: h.start,
  cancelClaudeSignIn: h.cancel,
  proveAgentLogin: h.prove,
}));
vi.mock('@madison/core/madison/setup/setup-gate', () => ({ isAppOpen: async () => h.open }));

import { POST as check } from '../route';
import { DELETE, GET, POST } from '../sign-in/route';

const request = (method: string, { site = 'http://localhost:3000', origin = site }: { site?: string; origin?: string | null } = {}) =>
  new Request(`${site}/api/claude-login/sign-in`, { method, headers: { host: new URL(site).host, ...(origin ? { origin } : {}) } });
const waiting = { state: 'waiting', url: 'https://claude.com/cai/oauth/authorize?state=made-up', expiresAt: '2026-12-22T15:00:00.000Z' };
const nothingRan = () => {
  for (const call of [h.read, h.start, h.cancel]) expect(call).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MADISON_AUTH', 'local');
  h.open = true;
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'w' });
  h.read.mockResolvedValue({ state: 'idle' });
  h.start.mockResolvedValue(waiting);
  h.cancel.mockResolvedValue({ state: 'idle' });
});
afterEach(() => vi.unstubAllEnvs());

describe('/api/claude-login/sign-in', () => {
  it('reads, starts and cancels the login', async () => {
    const start = await POST(request('POST'));
    expect([start.status, start.headers.get('cache-control')]).toEqual([200, 'private, no-store']);
    expect(await start.json()).toEqual({ signIn: waiting });
    expect(await (await GET()).json()).toEqual({ signIn: { state: 'idle' } });
    expect(await (await DELETE(request('DELETE'))).json()).toEqual({ signIn: { state: 'idle' } });
    expect(h.cancel).toHaveBeenCalledOnce();
  });

  it('takes a login from the start to its check while the set-up is not finished', async () => {
    h.open = false;
    const login = { state: 'ok', setup: 'docker', kind: 'login', setting: null };
    h.prove.mockResolvedValue({ login, proof: 'works' });
    expect(await (await POST(request('POST'))).json()).toEqual({ signIn: waiting });
    expect(await (await DELETE(request('DELETE'))).json()).toEqual({ signIn: { state: 'idle' } });
    expect((await POST(request('POST'))).status).toBe(200);
    h.read.mockResolvedValue({ state: 'signed_in' });
    expect(await (await GET()).json()).toEqual({ signIn: { state: 'signed_in' } });
    const proven = await check(
      new Request('http://localhost:3000/api/claude-login?prove=1', {
        method: 'POST',
        headers: { host: 'localhost:3000', origin: 'http://localhost:3000' },
      }),
    );
    expect([proven.status, await proven.json()]).toEqual([200, expect.objectContaining({ login, proof: 'works' })]);
  });

  it('refuses a start and a cancel from another site, or with no origin', async () => {
    for (const origin of ['https://evil.example', 'http://localhost:3001', 'null', null]) {
      expect((await POST(request('POST', { origin }))).status).toBe(403);
      expect((await DELETE(request('DELETE', { origin }))).status).toBe(403);
    }
    nothingRan();
  });

  it('refuses a person who is not logged in', async () => {
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Sign in first' }));
    for (const response of [await GET(), await POST(request('POST')), await DELETE(request('DELETE'))]) expect(response.status).toBe(401);
    nothingRan();
  });

  it.each([
    ['the cloud', '', 'cloud'],
    ['the hosted Madison', 'zernio', ''],
  ])('is not there in %s', async (_name, auth, mode) => {
    vi.stubEnv('MADISON_AUTH', auth);
    vi.stubEnv('MADISON_MODE', mode);
    for (const response of [await GET(), await POST(request('POST')), await DELETE(request('DELETE'))]) expect(response.status).toBe(404);
    nothingRan();
  });

  it('starts nothing for a page that is not open on this computer, where Anthropic could not send the browser back', async () => {
    const response = await POST(request('POST', { site: 'http://madison.example.test:3000' }));
    expect(response.status).toBe(409);
    expect(JSON.stringify(await response.json())).toContain('Use an Anthropic API key.');
    nothingRan();
    for (const site of ['http://127.0.0.1:3000', 'http://[::1]:3000']) expect((await POST(request('POST', { site }))).status).toBe(200);
  });
});
