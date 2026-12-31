import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The key routes of a hosted workspace: an owner saves, replaces and removes a key; a member reads only the state;
// a change from another site, or on a self-hosted Madison, is refused before any key code runs. No answer holds a key.

const h = vi.hoisted(() => ({
  role: 'owner' as string | null,
  opened: [] as string[],
  requireStaffApi: vi.fn(),
  neverConnected: vi.fn(),
  readCloudKeys: vi.fn(),
  changeCloudKey: vi.fn(),
  deleteCloudKey: vi.fn(),
  changeCloudModel: vi.fn(),
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
// withApiErrors opens the member's workspace in the cloud (request-workspace.test.ts tests that); here it only runs the handler.
vi.mock('@madison/core/madison/workspaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (_workspaceId: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('@madison/core/madison/active-workspace', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@madison/core/madison/active-workspace')>()),
  activeWorkspaceId: () => 'a',
}));
vi.mock('@madison/core/madison/zernio-login/hosted-login', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@madison/core/madison/zernio-login/hosted-login')>()),
  neverConnected: h.neverConnected,
}));
vi.mock('@madison/core/db/client', () => ({
  getDb: () => ({}),
  withWorkspace: async (workspaceId: string, run: (db: unknown) => Promise<unknown>) => {
    h.opened.push(workspaceId);
    return run({ select: () => ({ from: () => ({ where: () => ({ limit: async () => (h.role ? [{ role: h.role }] : []) }) }) }) });
  },
}));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
vi.mock('@madison/core/madison/setup/cloud-keys', () => ({
  readCloudKeys: h.readCloudKeys,
  changeCloudKey: h.changeCloudKey,
  deleteCloudKey: h.deleteCloudKey,
  changeCloudModel: h.changeCloudModel,
  withLastCalls: async (_db: unknown, keys: unknown) => keys,
}));

import { DELETE, PUT } from '../keys/[name]/route';
import { GET } from '../keys/route';
import { PUT as PUT_MODEL } from '../model/route';

const SITE = 'https://madison.example';
// In parts, so that the secret scan does not take a made-up key for a real one.
const KEY = ['sk', 'ant', 'api03', 'made-up-key-abcdefghijklmnopWXYZ'].join('-');
const request = (method: string, { body, origin = SITE as string | null } = {} as { body?: unknown; origin?: string | null }) =>
  new Request(`${SITE}/api/settings/keys/anthropic`, {
    method,
    headers: { host: 'madison.example', ...(origin ? { origin } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const params = (name: string) => ({ params: Promise.resolve({ name }) });
const NONE = { state: 'none', last4: null };
const STATE = {
  keys: { zernio: NONE, anthropic: { state: 'set', last4: 'WXYZ' }, openai: NONE, gemini: NONE },
  model: { provider: 'claude', model: null },
  canStore: true,
};
/** People log in with Google only here, so no answer names a Zernio login (`MADISON_SIGN_IN`). */
const NO_LOGIN = { state: 'none', workspaceName: null, mayWrite: false, connectedBy: null };

beforeEach(() => {
  vi.resetAllMocks();
  h.role = 'owner';
  h.opened = [];
  vi.stubEnv('MADISON_MODE', 'cloud');
  h.requireStaffApi.mockResolvedValue({ userId: 'user-1', email: 'owner@a.example', name: 'Owner', image: null, workspaceId: 'a' });
  h.readCloudKeys.mockResolvedValue({ ...STATE, zernioLogin: NO_LOGIN });
  h.changeCloudKey.mockResolvedValue({ checked: true });
  h.deleteCloudKey.mockResolvedValue(undefined);
  h.changeCloudModel.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe('the key routes of a hosted workspace', () => {
  it('lets an owner save a key, and answers with the state only, never the key', async () => {
    const response = await PUT(request('PUT', { body: { key: KEY } }), params('anthropic'));
    expect(response.status).toBe(200);
    expect(h.changeCloudKey).toHaveBeenCalledWith(expect.any(Function), 'anthropic', { key: KEY });
    const text = await response.text();
    expect(text).not.toContain(KEY);
    expect(JSON.parse(text)).toEqual({ ...STATE, canChange: true, checked: true });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it('lets an owner replace a key (a second save) and remove it', async () => {
    expect((await PUT(request('PUT', { body: { key: KEY } }), params('openai'))).status).toBe(200);
    expect((await PUT(request('PUT', { body: { key: KEY } }), params('openai'))).status).toBe(200);
    expect(h.changeCloudKey).toHaveBeenCalledTimes(2);
    const removed = await DELETE(request('DELETE'), params('openai'));
    expect(removed.status).toBe(200);
    expect(h.deleteCloudKey).toHaveBeenCalledWith(expect.any(Function), 'openai');
    expect(await removed.json()).toEqual({ ...STATE, canChange: true });
  });

  it('reports the first Zernio key of a workspace for the ads, and no other key, and no key that Zernio refused', async () => {
    const sent = vi.fn<typeof fetch>(async () => new Response('{}', { status: 202 }));
    vi.stubGlobal('fetch', sent);
    h.neverConnected.mockResolvedValue(true);
    const save = (name: string) => {
      const asked = request('PUT', { body: { key: KEY } });
      asked.headers.set('cookie', '_zid=visitor-1; madison_ads=yes');
      return PUT(asked, params(name));
    };
    try {
      expect((await save('zernio')).status).toBe(200);
      expect(sent).not.toHaveBeenCalled();
      vi.stubEnv('ZERNIO_TRACKING_KEY', 'made-up-key');
      vi.stubEnv('ZERNIO_TRACKING_PROFILE_ID', 'made-up-profile');
      await save('anthropic');
      h.changeCloudKey.mockRejectedValueOnce(new Error('refused'));
      await save('zernio');
      expect(sent).not.toHaveBeenCalled();
      expect((await save('zernio')).status).toBe(200);
      expect(sent).toHaveBeenCalledOnce();
      const text = String(sent.mock.calls[0]![1]?.body);
      expect(JSON.parse(text).events[0].eventName).toBe('MadisonConnected');
      expect(text).not.toContain(KEY);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('names the Zernio login where people can log in with Zernio, and one that is there after the way back to Google', async () => {
    const answer = async () => (await (await GET()).json()) as { zernioLogin?: unknown };
    vi.stubEnv('ZERNIO_LOGIN_CLIENT_ID', 'cloud-client');
    vi.stubEnv('ZERNIO_LOGIN_CLIENT_SECRET', 'cloud-secret');
    for (const mode of ['', 'google', 'both', 'zernio']) {
      vi.stubEnv('MADISON_SIGN_IN', mode);
      expect((await answer()).zernioLogin).toEqual(mode === 'both' || mode === 'zernio' ? NO_LOGIN : undefined);
    }
    const kept = { state: 'connected', workspaceName: 'Acme', mayWrite: true, connectedBy: 'user-1' };
    h.readCloudKeys.mockResolvedValue({ ...STATE, zernioLogin: kept });
    vi.stubEnv('MADISON_SIGN_IN', 'google');
    expect((await answer()).zernioLogin).toEqual(kept);
  });

  it('refuses a member and a person of no role with 403, and no key code runs', async () => {
    for (const role of ['member', 'admin', null]) {
      h.role = role;
      expect((await PUT(request('PUT', { body: { key: KEY } }), params('anthropic'))).status).toBe(403);
      expect((await DELETE(request('DELETE'), params('zernio'))).status).toBe(403);
    }
    expect(h.changeCloudKey).not.toHaveBeenCalled();
    expect(h.deleteCloudKey).not.toHaveBeenCalled();
  });

  it('lets a member read the state, and says that they cannot change it', async () => {
    h.role = 'member';
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...STATE, canChange: false });
  });

  it('opens only the workspace of the session; a workspace in the body or the path is not read', async () => {
    await PUT(request('PUT', { body: { key: KEY, workspaceId: 'b' } }), params('anthropic'));
    await GET();
    expect(h.opened.every((id) => id === 'a')).toBe(true);
  });

  it('refuses a change from another site, or with no origin, before it asks the database', async () => {
    for (const origin of ['https://other.example', null]) {
      expect((await PUT(request('PUT', { body: { key: KEY }, origin }), params('anthropic'))).status).toBe(403);
      expect((await DELETE(request('DELETE', { origin }), params('anthropic'))).status).toBe(403);
    }
    expect(h.opened).toEqual([]);
    expect(h.changeCloudKey).not.toHaveBeenCalled();
  });

  it('answers 400 to a name that is no key, without the key code', async () => {
    expect((await PUT(request('PUT', { body: { key: KEY } }), params('endpoint'))).status).toBe(400);
    expect(h.changeCloudKey).not.toHaveBeenCalled();
  });

  it('answers 401 to a person logged out', async () => {
    const { ApiError } = await import('@madison/core/api/errors');
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: 'missing_credentials' as never, status: 401, message: 'Log in first' }));
    expect((await GET()).status).toBe(401);
    expect((await PUT(request('PUT', { body: { key: KEY } }), params('anthropic'))).status).toBe(401);
  });

  it('is not there on a self-hosted Madison: 404, and its own key pages stay as they are', async () => {
    vi.stubEnv('MADISON_MODE', 'self-hosted');
    expect((await GET()).status).toBe(404);
    expect((await PUT(request('PUT', { body: { key: KEY } }), params('anthropic'))).status).toBe(404);
    expect((await DELETE(request('DELETE'), params('anthropic'))).status).toBe(404);
    expect(h.readCloudKeys).not.toHaveBeenCalled();
    expect(h.changeCloudKey).not.toHaveBeenCalled();
  });
});

describe('the model route of a hosted workspace', () => {
  const choose = (origin?: string | null) => PUT_MODEL(request('PUT', { body: { provider: 'gemini', model: null }, origin }));

  it('lets an owner choose the model, and answers with the state', async () => {
    const response = await choose();
    expect(response.status).toBe(200);
    expect(h.changeCloudModel).toHaveBeenCalledWith(expect.any(Function), { provider: 'gemini', model: null });
    expect(await response.json()).toEqual({ ...STATE, canChange: true });
  });

  it('refuses a member, another site and a self-hosted Madison before the choice code', async () => {
    h.role = 'member';
    expect((await choose()).status).toBe(403);
    h.role = 'owner';
    expect((await choose('https://other.example')).status).toBe(403);
    vi.stubEnv('MADISON_MODE', 'self-hosted');
    expect((await choose()).status).toBe(404);
    expect(h.changeCloudModel).not.toHaveBeenCalled();
  });
});
