import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  withWorkspace: vi.fn(),
  requireStaffApi: vi.fn(),
  requireDeleteCaller: vi.fn(),
  cloud: false,
  selfHosted: false,
  stores: null as unknown,
  exportWorkspace: vi.fn(),
  deleteWorkspace: vi.fn(),
  readLogin: vi.fn(),
  exportBrain: vi.fn(),
  after: vi.fn(),
}));
vi.mock('next/server', async (importOriginal) => ({ ...(await importOriginal<typeof import('next/server')>()), after: h.after }));
vi.mock('@/libs/auth', () => ({
  requireStaffApi: h.requireStaffApi,
  requireDeleteCaller: h.requireDeleteCaller,
  staffWorkspaceId: vi.fn(),
}));
vi.mock('@/libs/auth/workspace-owner', () => ({ ownsWorkspace: vi.fn() }));
// withApiErrors opens the member's workspace in the cloud (request-workspace.test.ts tests that); here it only runs the handler.
vi.mock('@madison/core/madison/workspaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (_workspaceId: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('@/libs/setup/self-hosted', () => ({ isSelfHosted: () => h.selfHosted }));
vi.mock('@madison/core/madison/install-mode', () => ({ cloudMode: () => h.cloud }));
vi.mock('@madison/core/db/client', () => ({ withWorkspace: h.withWorkspace }));
vi.mock('@madison/core/madison/brain/brain-transfer', () => ({ exportBrain: h.exportBrain }));
vi.mock('@madison/core/madison/workspace-exit/stores', () => ({ workspaceStores: () => h.stores }));
vi.mock('@madison/core/madison/workspace-exit/export', () => ({ exportWorkspace: h.exportWorkspace }));
vi.mock('@madison/core/madison/zernio-login/hosted-login', () => ({ readLoginToEnd: h.readLogin }));
vi.mock('@madison/core/madison/workspace-exit/delete', () => ({
  deleteWorkspace: h.deleteWorkspace,
  isAdopted: vi.fn(),
}));
vi.mock('@/libs/auth/config', () => ({
  isLocalAuth: () => false,
  readAuthConfig: () => ({ mode: 'cloud', caps: { infraUsdPerMonth: 2 } }),
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { POST as DELETE_WORKSPACE } from '../delete/route';
import { GET as EXPORT_WORKSPACE } from '../export/route';

const SITE = 'https://madison.example';
const deleteRequest = ({ body = { confirm: 'acme' }, origin = SITE }: { body?: unknown; origin?: string | null } = {}) =>
  new Request(`${SITE}/api/workspace/delete`, {
    method: 'POST',
    headers: { host: 'madison.example', ...(origin ? { origin } : {}) },
    body: JSON.stringify(body),
  });

const exportRequest = (from?: string) => new Request(`${SITE}/api/workspace/export`, { headers: from ? { 'sec-fetch-site': from } : {} });

beforeEach(() => {
  vi.resetAllMocks();
  h.cloud = false;
  h.selfHosted = false;
  h.stores = { brain: { exportFiles: vi.fn(async () => null) }, state: { chatEvents: vi.fn(async () => []) } };
  h.requireStaffApi.mockResolvedValue({ userId: 'u1', workspaceId: 'acme', email: 'a@b.c', name: 'A', image: null });
  h.requireDeleteCaller.mockResolvedValue({ userId: 'u1', workspaceId: 'acme' });
  h.exportWorkspace.mockResolvedValue({ name: 'acme-export-2026-12-21.zip', body: new Blob(['zip']).stream() });
  h.deleteWorkspace.mockResolvedValue({ removed: { madison_findings: 2 }, loginEnded: true });
  h.withWorkspace.mockResolvedValue('tomorrow');
});

describe('GET /api/workspace/export', () => {
  it('in a hosted Madison: the member, checked as owner by the export, with the brain from its store', async () => {
    h.cloud = true;
    const response = await EXPORT_WORKSPACE(exportRequest());
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="acme-export-2026-12-21.zip"');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const [args] = h.exportWorkspace.mock.calls[0]!;
    expect(args).toMatchObject({ workspaceId: 'acme', owner: { kind: 'member-row', userId: 'u1' } });
    await args.brain();
    await args.chatEvents('c1', 4);
    const stores = h.stores as { brain: { exportFiles: unknown }; state: { chatEvents: unknown } };
    expect(stores.brain.exportFiles).toHaveBeenCalledWith('acme');
    expect(stores.state.chatEvents).toHaveBeenCalledWith('acme', 'c1', 4);
  });

  it('says in plain words that the workspace is being deleted, also when drizzle wraps it, and logs no error', async () => {
    h.cloud = true;
    const { WorkspaceDeletedError } = await import('@madison/core/db/workspace-deleted');
    const { logger } = await import('@madison/core/logger');
    h.exportWorkspace.mockRejectedValue(new Error('Failed query', { cause: new WorkspaceDeletedError() }));
    const response = await EXPORT_WORKSPACE(exportRequest());
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: 'This workspace is being deleted.' });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('in a hosted Madison without its stores: 503, and no export', async () => {
    h.cloud = true;
    h.stores = null;
    expect((await EXPORT_WORKSPACE(exportRequest())).status).toBe(503);
    expect(h.exportWorkspace).not.toHaveBeenCalled();
  });

  it('on a self-hosted install: its owner, with the brain from the agent service', async () => {
    h.selfHosted = true;
    h.exportBrain.mockResolvedValue({ name: 'b.zip', body: new Blob(['brain']).stream() });
    expect((await EXPORT_WORKSPACE(exportRequest())).status).toBe(200);
    const [args] = h.exportWorkspace.mock.calls[0]!;
    expect(args.owner).toEqual({ kind: 'install-owner', userId: 'u1' });
    expect(new TextDecoder().decode((await args.brain()).zip)).toBe('brain');
  });

  it('does not start from a link of another site, and does from Settings and from a typed address', async () => {
    h.cloud = true;
    for (const from of ['cross-site', 'same-site']) expect((await EXPORT_WORKSPACE(exportRequest(from))).status).toBe(403);
    expect(h.exportWorkspace).not.toHaveBeenCalled();
    for (const from of ['same-origin', 'none']) expect((await EXPORT_WORKSPACE(exportRequest(from))).status).toBe(200);
  });

  it('elsewhere (the hosted Madison of one company): 404', async () => {
    expect((await EXPORT_WORKSPACE(exportRequest())).status).toBe(404);
    expect(h.exportWorkspace).not.toHaveBeenCalled();
  });

  it('logged out: the 401 of the login check', async () => {
    h.cloud = true;
    const { ApiError } = await import('@madison/core/api/errors');
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: 'missing_credentials' as never, status: 401, message: 'Log in first' }));
    expect((await EXPORT_WORKSPACE(exportRequest())).status).toBe(401);
    expect(h.exportWorkspace).not.toHaveBeenCalled();
  });
});

describe('POST /api/workspace/delete', () => {
  it('in a hosted Madison: deletes the caller’s workspace with what they typed', async () => {
    h.cloud = true;
    const response = await DELETE_WORKSPACE(deleteRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      deleted: 'acme',
      removed: { madison_findings: 2 },
      loginEnded: true,
      newWorkspace: 'tomorrow',
    });
    expect(h.deleteWorkspace.mock.calls[0]![0]).toMatchObject({
      workspaceId: 'acme',
      confirm: 'acme',
      owner: { kind: 'member-row', userId: 'u1' },
      stores: h.stores,
    });
    // The Worker keeps the delete going when the owner closes the page.
    expect(h.after).toHaveBeenCalledExactlyOnceWith(expect.any(Promise));
    // The delete calls it once the caller is known to be the owner.
    expect(h.readLogin).not.toHaveBeenCalled();
    await h.deleteWorkspace.mock.calls[0]![0].takeLogin('db');
    expect(h.readLogin).toHaveBeenCalledExactlyOnceWith('db', 'acme', process.env);
  });

  it('answers that the workspace is gone, also when the read after it fails', async () => {
    h.cloud = true;
    h.withWorkspace.mockRejectedValue(new Error('down'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await DELETE_WORKSPACE(deleteRequest());
    log.mockRestore();
    expect([response.status, await response.json()]).toEqual([200, expect.objectContaining({ newWorkspace: 'now' })]);
  });

  it('refuses a person that its own gate refuses, also through the shared wrapper of a hosted Madison', async () => {
    h.cloud = true;
    vi.stubEnv('MADISON_MODE', 'cloud');
    const { ApiError } = await import('@madison/core/api/errors');
    h.requireDeleteCaller.mockRejectedValue(new ApiError({ code: 'insufficient_permissions' as never, status: 403, message: 'No' }));
    expect((await DELETE_WORKSPACE(deleteRequest())).status).toBe(403);
    expect(h.deleteWorkspace).not.toHaveBeenCalled();
    // The gate of every other route does not open a half-deleted workspace, so the delete does not ask it.
    expect(h.requireStaffApi).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('passes no confirm on a body without one, so the delete refuses it', async () => {
    h.cloud = true;
    await DELETE_WORKSPACE(deleteRequest({ body: { confirm: 7 } }));
    expect(h.deleteWorkspace.mock.calls[0]![0].confirm).toBeUndefined();
  });

  it('is not there outside a hosted Madison', async () => {
    h.selfHosted = true;
    expect((await DELETE_WORKSPACE(deleteRequest())).status).toBe(404);
    expect(h.requireDeleteCaller).not.toHaveBeenCalled();
    expect(h.deleteWorkspace).not.toHaveBeenCalled();
  });

  it('refuses a call from another site, or without an Origin', async () => {
    h.cloud = true;
    for (const origin of ['https://evil.example', null, 'not a url'])
      expect((await DELETE_WORKSPACE(deleteRequest({ origin }))).status).toBe(403);
    expect(h.deleteWorkspace).not.toHaveBeenCalled();
  });

  it('does not start without both stores: 503', async () => {
    h.cloud = true;
    h.stores = null;
    expect((await DELETE_WORKSPACE(deleteRequest())).status).toBe(503);
    expect(h.deleteWorkspace).not.toHaveBeenCalled();
  });
});
