import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The check settings of a hosted workspace: a member reads them, only an owner previews and saves a change, from a page of this app.

const h = vi.hoisted(() => ({
  role: 'owner' as string | null,
  read: vi.fn(),
  preview: vi.fn(),
  save: vi.fn(),
  clear: vi.fn(),
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({
  requireStaffApi: async () => ({ userId: 'user-1', email: 'person@a.example', name: 'Person', image: null, workspaceId: 'a' }),
  staffWorkspaceId: () => 'a',
}));
vi.mock('@madison/core/madison/workspaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (_workspaceId: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('@madison/core/db/client', () => ({
  getDb: () => ({}),
  withWorkspace: async (_workspaceId: string, run: (db: unknown) => Promise<unknown>) =>
    run({ select: () => ({ from: () => ({ where: () => ({ limit: async () => (h.role ? [{ role: h.role }] : []) }) }) }) }),
}));
vi.mock('@madison/core/madison/setup/check-settings', () => ({
  readCheckSettings: h.read,
  previewCheckSettings: h.preview,
  saveCheckSettings: h.save,
}));

vi.mock('@madison/core/madison/setup/follow-spend', () => ({ clearSpend: h.clear }));

import { POST } from '../checks/preview/route';
import { GET, PATCH } from '../checks/route';
import { DELETE } from '../checks/spend/route';

const SITE = 'https://madison.example';
const CHANGE = { times: { dailyHour: 9 } };
const request = (method: string, origin: string | null = SITE) =>
  new Request(`${SITE}/api/settings/checks`, {
    method,
    headers: { host: 'madison.example', ...(origin ? { origin } : {}) },
    body: JSON.stringify(CHANGE),
  });
const SETTINGS = { spend: [], times: { timeZone: 'UTC', daily: { hour: 6 }, weekly: 'off' }, nextRuns: {} };

beforeEach(() => {
  h.role = 'owner';
  vi.stubEnv('MADISON_MODE', 'cloud');
  h.read.mockReset().mockReturnValue(SETTINGS);
  h.preview.mockReset().mockResolvedValue({ change: ['A'], kept: [] });
  h.save.mockReset().mockResolvedValue({ saved: true });
  h.clear.mockReset().mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe('the routes of the check settings', () => {
  it('lets an owner read, preview and save', async () => {
    const answer = await GET();
    expect(await answer.json()).toEqual({ ...SETTINGS, canChange: true });
    expect(answer.headers.get('cache-control')).toBe('private, no-store');
    expect(await (await POST(request('POST'))).json()).toEqual({ change: ['A'], kept: [] });
    expect(await (await PATCH(request('PATCH'))).json()).toEqual({ saved: true });
    expect(h.preview).toHaveBeenCalledWith(CHANGE);
    expect(h.save).toHaveBeenCalledWith(CHANGE);
  });

  it('lets an owner clear a usual spend that a person set, and answers with the settings of after it', async () => {
    expect(await (await DELETE(request('DELETE'))).json()).toEqual({ ...SETTINGS, canChange: true });
    expect(h.clear).toHaveBeenCalledWith(CHANGE);
  });

  it('lets a member read, and refuses their change before anything runs', async () => {
    for (const role of ['member', 'admin', null]) {
      h.role = role;
      expect(await (await GET()).json()).toMatchObject({ canChange: false });
      expect((await POST(request('POST'))).status).toBe(403);
      expect((await PATCH(request('PATCH'))).status).toBe(403);
      expect((await DELETE(request('DELETE'))).status).toBe(403);
    }
    expect(h.clear).not.toHaveBeenCalled();
    expect(h.preview).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });

  it('refuses a change from another site, and is not there on a self-hosted Madison', async () => {
    for (const origin of ['https://evil.example', null]) {
      expect((await PATCH(request('PATCH', origin))).status).toBe(403);
      expect((await DELETE(request('DELETE', origin))).status).toBe(403);
    }
    vi.stubEnv('MADISON_MODE', '');
    expect((await GET()).status).toBe(404);
    expect((await POST(request('POST'))).status).toBe(404);
    expect((await PATCH(request('PATCH'))).status).toBe(404);
    expect((await DELETE(request('DELETE'))).status).toBe(404);
    expect(h.clear).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });
});
