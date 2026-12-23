import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({ requireStaffApi: vi.fn(), save: vi.fn(), change: vi.fn(), role: 'owner' as string | null }));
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
vi.mock('@madison/core/madison/services/agent-client', () => ({ saveCompanyWorkspaceName: h.save }));
vi.mock('@madison/core/madison/workspace-settings-write', async (actual) => ({
  ...(await actual<typeof import('@madison/core/madison/workspace-settings-write')>()),
  changeWorkspaceSettings: h.change,
}));
vi.mock('@madison/core/madison', async () => ({ ...(await import('@madison/core/madison/setup/company-name')) }));

import { PUT } from '../workspace/route';

const SITE = 'http://127.0.0.1:3000';
const request = (body: unknown, origin = SITE) =>
  new Request(`${SITE}/api/setup/workspace`, { method: 'PUT', headers: { host: '127.0.0.1:3000', origin }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MADISON_AUTH', 'local');
  h.role = 'owner';
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'acme', userId: 'u1' });
  h.save.mockResolvedValue({ id: 'acme', name: 'Dani Bikes' });
});
afterEach(() => vi.unstubAllEnvs());

describe('PUT /api/setup/workspace', () => {
  it('sends the trimmed name to the agent service, and nothing else', async () => {
    const response = await PUT(request({ name: '  Dani Bikes ', id: 'other', setId: true }));
    expect(response.status).toBe(200);
    expect(h.save).toHaveBeenCalledExactlyOnceWith('Dani Bikes');
  });
  it("in the cloud, writes the name into the member's workspace settings, not through the agent service", async () => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', 'cloud');
    const response = await PUT(request({ name: '  Dani Bikes ', id: 'other' }));
    expect(response.status).toBe(200);
    expect(h.save).not.toHaveBeenCalled();
    expect(h.change).toHaveBeenCalledOnce();
    const [what, change] = h.change.mock.calls[0]!;
    expect(what).toBe('name');
    expect(change({ workspace: { id: 'acme' }, accounts: [] })).toEqual({ workspace: { id: 'acme', name: 'Dani Bikes' }, accounts: [] });
  });
  it('in the cloud, refuses a member who is no owner: only an owner changes the name', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', 'cloud');
    h.role = 'member';
    expect((await PUT(request({ name: 'Dani Bikes' }))).status).toBe(403);
    expect(h.change).not.toHaveBeenCalled();
  });
  it('in the cloud, refuses a logged-out caller, another site and a bad name', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', 'cloud');
    expect((await PUT(request({ name: 'Dani' }, 'https://evil.example'))).status).toBe(403);
    expect((await PUT(request({ name: 'a\nb' }))).status).toBe(400);
    h.requireStaffApi.mockRejectedValueOnce(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await PUT(request({ name: 'Dani' }))).status).toBe(401);
    expect(h.change).not.toHaveBeenCalled();
  });
  it('does not exist on the hosted Madison', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    expect((await PUT(request({ name: 'Dani' }))).status).toBe(404);
    expect(h.save).not.toHaveBeenCalled();
  });
  it('refuses a caller who is logged out, and a request from another site', async () => {
    h.requireStaffApi.mockRejectedValueOnce(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await PUT(request({ name: 'Dani' }))).status).toBe(401);
    expect((await PUT(request({ name: 'Dani' }, 'https://evil.example'))).status).toBe(403);
    expect(h.save).not.toHaveBeenCalled();
  });
  it('refuses a name that is empty, too long, has a line break, or is the example name', async () => {
    for (const name of ['', '   ', 'x'.repeat(81), 'a\nb', 'a\u0000b', 5, null, ' acme bikes '])
      expect((await PUT(request({ name }))).status, String(name)).toBe(400);
    expect((await PUT(request({}))).status).toBe(400);
    expect(h.save).not.toHaveBeenCalled();
  });
});
