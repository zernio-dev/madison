import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  read: vi.fn(),
  start: vi.fn(),
  cancel: vi.fn(),
  status: vi.fn(),
  log: vi.fn(),
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: h.log, warn: h.log, error: h.log } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@/libs/setup/model-status', () => ({ readModelStatus: h.status }));
vi.mock('@madison/core/madison', () => ({
  readAgentCodexDeviceSignIn: h.read,
  startAgentCodexDeviceSignIn: h.start,
  cancelAgentCodexDeviceSignIn: h.cancel,
}));

import { POST as CANCEL } from '../model/codex-login/device/cancel/route';
import { GET, POST } from '../model/codex-login/device/route';

const SITE = 'http://127.0.0.1:3000';
const request = (path: string, origin: string | null = SITE) =>
  new Request(`${SITE}${path}`, { method: 'POST', headers: { host: '127.0.0.1:3000', ...(origin ? { origin } : {}) } });
const waiting = {
  state: 'waiting',
  url: 'https://auth.openai.com/codex/device',
  code: 'AB12-CD345',
  expiresAt: '2026-12-20T23:00:00.000Z',
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MADISON_AUTH', 'local');
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'w' });
  h.read.mockResolvedValue({ state: 'idle' });
  h.start.mockResolvedValue(waiting);
  h.cancel.mockResolvedValue({ state: 'idle' });
  h.status.mockResolvedValue({ codexLogin: 'chatgpt' });
});
afterEach(() => vi.unstubAllEnvs());

describe('the device login of Codex', () => {
  it('starts it from a page of this app, and gives the link and the code', async () => {
    const response = await POST(request('/api/setup/model/codex-login/device'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ signIn: waiting });
    expect(h.start).toHaveBeenCalledOnce();
  });

  it('refuses a change from another site or with no origin, and a person who is not logged in', async () => {
    for (const origin of ['https://evil.example', null]) {
      expect((await POST(request('/api/setup/model/codex-login/device', origin))).status).toBe(403);
      expect((await CANCEL(request('/api/setup/model/codex-login/device/cancel', origin))).status).toBe(403);
    }
    const { ApiError } = await import('@madison/core/api/errors');
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: 'UNAUTHORIZED', status: 401, message: 'Log in' } as never));
    expect((await GET()).status).toBe(401);
    expect((await POST(request('/api/setup/model/codex-login/device'))).status).toBe(401);
    expect(h.start).not.toHaveBeenCalled();
    expect(h.cancel).not.toHaveBeenCalled();
    expect(h.read).not.toHaveBeenCalled();
  });

  it('is not there on the hosted Madison', async () => {
    vi.stubEnv('MADISON_AUTH', 'zernio');
    expect((await GET()).status).toBe(404);
    expect((await POST(request('/api/setup/model/codex-login/device'))).status).toBe(404);
  });

  it('gives the state, with the model once logged in, and null from an agent without the route', async () => {
    expect(await (await GET()).json()).toEqual({ signIn: { state: 'idle' } });
    h.read.mockResolvedValue({ state: 'signed_in' });
    expect(await (await GET()).json()).toEqual({ signIn: { state: 'signed_in' }, model: { codexLogin: 'chatgpt' } });
    h.read.mockRejectedValue(new Error('no such route'));
    expect(await (await GET()).json()).toEqual({ signIn: null });
  });

  it('cancels', async () => {
    expect(await (await CANCEL(request('/api/setup/model/codex-login/device/cancel'))).json()).toEqual({ signIn: { state: 'idle' } });
    expect(h.cancel).toHaveBeenCalledOnce();
  });
});
