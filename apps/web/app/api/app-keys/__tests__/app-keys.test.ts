import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({ signedIn: true, create: vi.fn(), remove: vi.fn(), list: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => 'db' }));
vi.mock('@madison/core/madison/setup/setup-gate', () => ({ isAppOpen: async () => true }));
vi.mock('@madison/core/madison/app-keys/app-keys', async (original) => ({
  ...(await original<object>()),
  createAppKey: h.create,
  removeAppKey: h.remove,
  listAppKeys: h.list,
}));
vi.mock('@/libs/auth', () => ({
  requireStaffApi: async () => {
    if (!h.signedIn) throw new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' });
    return { userId: 'u1', email: 'local-owner', name: 'Ana', image: null, workspaceId: 'w1' };
  },
}));

import { GET, POST } from '../route';
import { DELETE } from '../[id]/route';

const HOST = '127.0.0.1:3000';
const ID = '652f1c2e9b1e8a0012345678';
const request = (method: string, body?: unknown, headers: Record<string, string> = { origin: `http://${HOST}` }) =>
  new Request(`http://${HOST}/api/app-keys`, {
    method,
    headers: { host: HOST, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const remove = (id = ID, headers?: Record<string, string>) =>
  DELETE(request('DELETE', undefined, headers), { params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.stubEnv('MADISON_AUTH', 'local');
  vi.stubEnv('MADISON_MODE', '');
  vi.stubEnv('MADISON_MCP_ADDRESS', 'true');
  h.signedIn = true;
  h.create.mockReset().mockResolvedValue({ key: 'the-key', view: { id: ID } });
  h.remove.mockReset().mockResolvedValue(true);
  h.list.mockReset().mockResolvedValue([]);
});
afterEach(() => vi.unstubAllEnvs());

describe('the keys of apps', () => {
  it('are made for the person of the session, with a plain name', async () => {
    const made = await POST(request('POST', { name: '  Laptop ', userId: 'u2' }));
    expect([made.status, made.headers.get('cache-control')]).toEqual([201, 'private, no-store']);
    expect(h.create).toHaveBeenCalledWith('db', { workspaceId: 'w1', userId: 'u1', name: 'Laptop' });
    for (const name of ['', '  ', 'x'.repeat(41), 'two\nlines', 7, undefined])
      expect((await POST(request('POST', { name }))).status).toBe(400);
    expect(h.create).toHaveBeenCalledOnce();
  });

  it('are not there while the switch is off', async () => {
    vi.stubEnv('MADISON_MCP_ADDRESS', '');
    expect([(await GET()).status, (await POST(request('POST', { name: 'x' }))).status, (await remove()).status]).toEqual([404, 404, 404]);
    expect([h.create, h.list, h.remove].every((mock) => mock.mock.calls.length === 0)).toBe(true);
  });

  it('need a session and a page of Madison: a key opens none of this', async () => {
    const bearer = { authorization: 'Bearer mdk_x' };
    expect([(await POST(request('POST', { name: 'x' }, bearer))).status, (await remove(ID, bearer)).status]).toEqual([403, 403]);
    h.signedIn = false;
    expect([(await GET()).status, (await POST(request('POST', { name: 'x' }))).status, (await remove()).status]).toEqual([401, 401, 401]);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.remove).not.toHaveBeenCalled();
  });

  it('are removed by their id', async () => {
    expect((await remove()).status).toBe(200);
    expect(h.remove).toHaveBeenCalledWith('db', { workspaceId: 'w1', id: ID });
    expect((await remove('../x')).status).toBe(400);
    h.remove.mockResolvedValue(false);
    expect((await remove()).status).toBe(404);
  });
});
