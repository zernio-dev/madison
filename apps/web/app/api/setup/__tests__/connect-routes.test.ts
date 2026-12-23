import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  readAdAccountList: vi.fn(),
  chooseAdAccount: vi.fn(),
  forgetAdAccount: vi.fn(),
  readRulesStatus: vi.fn(),
  role: 'owner' as string | null,
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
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
vi.mock('@madison/core/madison', () => h);

import { DELETE, GET as LIST, PUT } from '../ad-accounts/route';
import { GET as RULES } from '../rules/route';

const ID = 'a'.repeat(24);
const SITE = 'http://127.0.0.1:3000';
const request = (
  method: string,
  { body, origin = SITE as string | null, query = '' }: { body?: unknown; origin?: string | null; query?: string } = {},
) =>
  new Request(`${SITE}/api/setup${query}`, {
    method,
    headers: { host: '127.0.0.1:3000', ...(origin ? { origin } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const choice = { platform: 'google', connectionId: ID, customerId: '123' };

/** Every route, with a request that it accepts. */
const ROUTES: Record<string, (over?: { origin?: string | null }) => Promise<Response>> = {
  list: () => LIST(request('GET', { query: '?platform=meta' })),
  choose: (over) => PUT(request('PUT', { body: choice, ...over })),
  rules: () => RULES(),
  forget: (over) => DELETE(request('DELETE', { query: '?platform=meta', ...over })),
};
const services = [h.readAdAccountList, h.chooseAdAccount, h.forgetAdAccount, h.readRulesStatus];

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MADISON_AUTH', 'local');
  h.role = 'owner';
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'zernio', userId: 'u1', email: 'person@example.com' });
  for (const service of services) service.mockResolvedValue({});
});
afterEach(() => vi.unstubAllEnvs());

describe('the ad account routes', () => {
  it.each(Object.keys(ROUTES))('%s: a person on a self-hosted install, and nobody else', async (name) => {
    expect((await ROUTES[name]()).ok).toBe(true);
    for (const service of services) service.mockClear();
    vi.stubEnv('MADISON_AUTH', '');
    expect((await ROUTES[name]()).status).toBe(404);
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await ROUTES[name]()).status).toBe(401);
    for (const service of services) expect(service).not.toHaveBeenCalled();
  });
  it.each(['list', 'choose', 'forget'])("%s: a logged-in owner in the cloud, for the workspace's own settings", async (name) => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', 'cloud');
    expect((await ROUTES[name]()).ok).toBe(true);
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await ROUTES[name]()).status).toBe(401);
  });
  it.each(['choose', 'forget'])('%s: in the cloud an owner only; a member still lists the accounts', async (name) => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', 'cloud');
    h.role = 'member';
    expect((await ROUTES[name]()).status).toBe(403);
    expect((await ROUTES.list()).ok).toBe(true);
    expect(h.chooseAdAccount).not.toHaveBeenCalled();
    expect(h.forgetAdAccount).not.toHaveBeenCalled();
  });
  it("rules: in the cloud a member reads the state of the workspace's rules, for its set-up", async () => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', 'cloud');
    h.readRulesStatus.mockResolvedValue([]);
    expect((await ROUTES.rules()).status).toBe(200);
    expect(h.readRulesStatus).toHaveBeenCalledOnce();
  });
  it('rules: the single hosted install has no set-up, so no route', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', '');
    expect((await ROUTES.rules()).status).toBe(404);
    expect(h.readRulesStatus).not.toHaveBeenCalled();
  });
  it.each(['choose', 'forget'])('%s: only from a page of this app, in the cloud too', async (name) => {
    for (const mode of ['', 'cloud']) {
      vi.stubEnv('MADISON_MODE', mode);
      vi.stubEnv('MADISON_AUTH', mode ? '' : 'local');
      for (const origin of [null, 'https://evil.example', 'http://127.0.0.1:4000', 'null'])
        expect((await ROUTES[name]({ origin })).status, `${mode} ${origin}`).toBe(403);
    }
    for (const service of services) expect(service).not.toHaveBeenCalled();
  });
  it.each(['choose', 'forget'])('%s: only from a page of this app', async (name) => {
    for (const origin of [null, 'https://evil.example', 'http://127.0.0.1:4000', 'null'])
      expect((await ROUTES[name]({ origin })).status).toBe(403);
    for (const service of services) expect(service).not.toHaveBeenCalled();
  });
  it("only reads the state of Madison's rules: the server makes them when an ad account is chosen", async () => {
    const rules = [{ platform: 'google', customerId: '123', state: 'making', nextTryAt: null, problem: null }];
    h.readRulesStatus.mockResolvedValue(rules);
    expect(await (await ROUTES.rules()).json()).toEqual({ rules });
  });
  it('has these routes and no other: the login of an ad platform is one of them (its tests are in connect-login-route.test.ts), and so are earlier-data (earlier-data.test.ts), brain (brain.test.ts), model (model.test.ts) and story (story.test.ts)', () => {
    const routes = fs.readdirSync(new URL('..', import.meta.url)).sort();
    expect(routes).toEqual([
      '__tests__',
      'ad-accounts',
      'brain',
      'connect',
      'done',
      'earlier-data',
      'model',
      'route.ts',
      'rules',
      'story',
      'workspace',
      'zernio-key',
    ]);
  });
  it('refuses an id that is not one, and a platform that Madison does not have', async () => {
    expect((await PUT(request('PUT', { body: { ...choice, connectionId: '../accounts' } }))).status).toBe(400);
    expect((await PUT(request('PUT', { body: { ...choice, platform: 'tiktok' } }))).status).toBe(400);
  });
});
