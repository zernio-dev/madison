import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  readSetup: vi.fn(),
  markSetupDone: vi.fn(),
  loadZernioKey: vi.fn(),
  readCompanyStatus: vi.fn(),
  readStoryRecord: vi.fn(),
  hadFirstChecks: vi.fn(),
  nextRuns: { hourly: '2026-12-20T17:07:00.000Z', daily: '2026-12-21T05:20:00.000Z', weekly: null, timeZone: 'Europe/Madrid' },
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@madison/core/madison', () => ({
  readSetup: h.readSetup,
  markSetupDone: h.markSetupDone,
  loadZernioKey: h.loadZernioKey,
  readCompanyStatus: h.readCompanyStatus,
  readStoryRecord: h.readStoryRecord,
  hadFirstChecks: h.hadFirstChecks,
  storyOf: ({ record }: { record: object }) => ({ record, ...('current' in record ? { current: record.current } : {}) }),
}));
vi.mock('@madison/core/madison/setup/next-runs', () => ({ nextRunsNow: () => h.nextRuns }));
vi.mock('@madison/core/db', () => ({ getDb: vi.fn() }));
// In the cloud the route runs in the workspace of the request (withApiErrors); here that is the plain call.
vi.mock('@madison/core/madison/workspaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (_workspaceId: string, run: () => Promise<unknown>) => run(),
}));

import { GET } from '../route';

const key = { source: 'stored', last4: 'wxyz', canStore: true };
const company = { name: 'Acme Bikes', asksName: true };
const record = { outcomes: { connect: 'done' }, brainRun: null };
const { nextRuns } = h;
const extra = { story: { record }, nextRuns };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MADISON_AUTH', 'local');
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'zernio' });
  h.readSetup.mockResolvedValue({ complete: false });
  h.markSetupDone.mockResolvedValue(undefined);
  h.loadZernioKey.mockResolvedValue(key);
  h.readCompanyStatus.mockReturnValue({ name: 'Acme Bikes', asksName: true });
  h.readStoryRecord.mockResolvedValue(record);
});
afterEach(() => vi.unstubAllEnvs());

const look = (query = '') => new Request(`http://127.0.0.1:3000/api/setup${query}`);

describe('/api/setup', () => {
  it('does not exist on the hosted Madison, also when the install has company settings', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_COMPANY_CONFIG', '{"workspace":{"id":"zernio"}}');
    expect((await GET(look())).status).toBe(404);
    expect(h.readSetup).not.toHaveBeenCalled();
    expect(h.loadZernioKey).not.toHaveBeenCalled();
  });
  it("answers the set-up of the request's workspace in the cloud, marked cloud, with no earlier data of a setup run", async () => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', 'cloud');
    vi.stubEnv('MADISON_SETUP_TOKEN', 'a'.repeat(64));
    const response = await GET(look());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ complete: false, cloud: true, zernioKey: key, company, earlierData: null, ...extra });
    expect(h.requireStaffApi).toHaveBeenCalled();
  });
  it('answers the state when the database does not say which key is stored', async () => {
    h.loadZernioKey.mockRejectedValue(new Error('no database'));
    expect(await (await GET(look())).json()).toEqual({ complete: false, zernioKey: null, company, earlierData: null, ...extra });
  });
  it('answers the state, and never marks the set-up as done: only the Done button does', async () => {
    h.readSetup.mockResolvedValue({ complete: true });
    expect(await (await GET(look())).json()).toEqual({ complete: true, zernioKey: key, company, earlierData: null, ...extra });
    expect(h.markSetupDone).not.toHaveBeenCalled();
  });
  it('says that the earlier data was kept only when setup gave this run its key, and never answers the key', async () => {
    const token = 'a'.repeat(64);
    vi.stubEnv('MADISON_SETUP_TOKEN', token);
    const answer = await (await GET(look())).text();
    expect(JSON.parse(answer).earlierData).toEqual({ setupWaits: false, choice: null });
    expect(answer).not.toContain(token);
  });
  it('waits less for Zernio at the first look of the set-up page only', async () => {
    for (const query of ['?look=quick', '', '?look=other']) await GET(look(query));
    expect(h.readSetup.mock.calls.map(([, how]) => how)).toEqual(['quick', 'all', 'all']);
  });
  it('answers the rest when the step of the set-up is not read', async () => {
    h.readStoryRecord.mockRejectedValue(new Error('no database'));
    const answer = await (await GET(look())).json();
    expect(answer.story).toBeNull();
    expect(answer.nextRuns).toEqual(nextRuns);
  });
  it('says on the last step only that the first check ran', async () => {
    h.hadFirstChecks.mockResolvedValue(true);
    expect(await (await GET(look())).json()).not.toHaveProperty('checked');
    expect(h.hadFirstChecks).not.toHaveBeenCalled();
    h.readStoryRecord.mockResolvedValue({ ...record, current: 'done' });
    expect(await (await GET(look())).json()).toMatchObject({ checked: true });
    h.hadFirstChecks.mockResolvedValue(false);
    expect(await (await GET(look())).json()).not.toHaveProperty('checked');
  });
  it('answers 401 to a caller who is logged out', async () => {
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await GET(look())).status).toBe(401);
    expect(h.readSetup).not.toHaveBeenCalled();
  });
});
