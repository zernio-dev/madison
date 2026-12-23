import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rows: [] as Array<{ status: string }> | Error, opened: [] as string[], stopped: false }));
vi.mock('../../db/client', () => ({
  withWorkspace: async (workspaceId: string, run: (db: unknown) => unknown) => {
    h.opened.push(workspaceId);
    if (h.rows instanceof Error) throw h.rows;
    const rows = h.rows;
    return run({
      select: () => ({ from: () => ({ where: () => ({ limit: async () => rows }) }) }),
      execute: async () => ({ rows: [{ stopped: h.stopped }] }),
    });
  },
}));

import { parseCompanyConfig } from '../company-schema';
import { writingRulesApi } from '../user-rules/zernio-rules-api';
import { requireActiveWorkspace } from '../workspace-active';
import { runInWorkspaceContext } from '../workspace-context-store';

const CLOUD = { MADISON_MODE: 'cloud', ZERNIO_URL: 'https://zernio.example' };
const company = parseCompanyConfig({ raw: {}, source: 'the test' });
const inWorkspace = <T>(run: () => Promise<T>) => runInWorkspaceContext({ workspaceId: 'acme', company, zernioKey: 'fake-key' }, run);
const fetchMock = vi.fn();

beforeEach(() => {
  h.opened = [];
  h.stopped = false;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () =>
    Response.json({ access: { readOnly: false, readOnlyResourceGroups: [], disabledResourceGroups: [] } }),
  );
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('a write in a workspace that staff stopped', () => {
  it.each([
    ['suspended', 'This workspace is suspended'],
    ['deleting', 'This workspace is being deleted'],
  ])('is refused while it is %s, before anything goes to Zernio', async (status, message) => {
    h.rows = [{ status }];
    await expect(inWorkspace(() => writingRulesApi(CLOUD))).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining(message),
    });
    expect(h.opened).toEqual(['acme']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is refused when the status cannot be read, or there is no such workspace', async () => {
    h.rows = new Error('connection refused');
    await expect(inWorkspace(() => writingRulesApi(CLOUD))).rejects.toThrow('connection refused');
    h.rows = [];
    await expect(inWorkspace(() => writingRulesApi(CLOUD))).rejects.toMatchObject({ status: 403 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is refused in an active workspace while staff stop the whole service, and by the value of the deploy with no read', async () => {
    h.rows = [{ status: 'active' }];
    h.stopped = true;
    const stopped = { status: 403, message: expect.stringContaining('Madison is stopped for everyone') };
    await expect(inWorkspace(() => writingRulesApi(CLOUD))).rejects.toMatchObject(stopped);
    h.rows = new Error('connection refused');
    h.opened = [];
    await expect(inWorkspace(() => writingRulesApi({ ...CLOUD, MADISON_SERVICE_STOPPED: '1' }))).rejects.toMatchObject(stopped);
    expect(h.opened).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('goes on in an active workspace, and on a self-hosted install, which has no status', async () => {
    h.rows = [{ status: 'active' }];
    await expect(inWorkspace(() => requireActiveWorkspace(CLOUD))).resolves.toBeUndefined();
    h.opened = [];
    await expect(requireActiveWorkspace({})).resolves.toBeUndefined();
    expect(h.opened).toEqual([]);
  });
});
