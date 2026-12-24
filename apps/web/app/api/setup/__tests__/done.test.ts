import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  readSetup: vi.fn(),
  markSetupDone: vi.fn(),
  readStoryRecord: vi.fn(),
  hasAdAccountToChoose: vi.fn(),
  requestSweep: vi.fn(),
  startFirstChecks: vi.fn(),
  cloud: false,
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@/libs/auth/cloud-staff', async (original) => ({ ...(await original<object>()), isCloudMode: () => h.cloud }));
vi.mock('@madison/core/db/client', async (actual) => ({
  ...(await actual<typeof import('@madison/core/db/client')>()),
  withWorkspace: async (_id: string, run: (db: unknown) => Promise<unknown>) => run({}),
}));
vi.mock('@madison/core/madison/members/members', async (actual) => ({
  ...(await actual<typeof import('@madison/core/madison/members/members')>()),
  roleOf: async () => 'owner',
}));
// withApiErrors opens the member's workspace in the cloud (request-workspace.test.ts tests that); here it only runs the handler.
vi.mock('@madison/core/madison/workspaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (_workspaceId: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('@madison/core/madison', async () => ({
  ...(await import('@madison/core/madison/setup/story')),
  hasWorkingAdAccount: (await import('@madison/core/madison/setup/contract')).hasWorkingAdAccount,
  readSetup: h.readSetup,
  markSetupDone: h.markSetupDone,
  readStoryRecord: h.readStoryRecord,
  hasAdAccountToChoose: h.hasAdAccountToChoose,
  requestSweep: h.requestSweep,
  startFirstChecks: h.startFirstChecks,
}));

import { POST } from '../done/route';

/** One working ad account and the model's login. */
const READY = {
  zernio: 'connected',
  claude: { state: 'ok' },
  ads: [{ platform: 'google', state: 'connected', customerId: '123', name: null, adAccountName: null, issues: [] }],
};
const SITE = 'http://127.0.0.1:3000';
const request = (origin: string | null = SITE) =>
  new Request(`${SITE}/api/setup/done`, { method: 'POST', headers: { host: '127.0.0.1:3000', ...(origin ? { origin } : {}) } });

beforeEach(() => {
  vi.resetAllMocks();
  h.cloud = false;
  vi.stubEnv('MADISON_AUTH', 'local');
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'zernio' });
  h.readSetup.mockResolvedValue(READY);
  h.readStoryRecord.mockResolvedValue({ outcomes: {}, brainRun: null });
  h.hasAdAccountToChoose.mockResolvedValue(false);
  h.markSetupDone.mockResolvedValue(true);
  h.requestSweep.mockResolvedValue({});
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/setup/done', () => {
  it('stores that the person finished the set-up, when nothing is missing', async () => {
    expect((await POST(request())).status).toBe(200);
    expect(h.markSetupDone).toHaveBeenCalledOnce();
  });
  it('refuses the end while something that Madison needs is missing, whatever is stored for the steps', async () => {
    h.readStoryRecord.mockResolvedValue({
      outcomes: { connect: 'skipped', brain: 'done', rules: 'done' },
      brainRun: null,
    });
    for (const missing of [{ ads: [] }, { zernio: 'wrong_key' }, { zernio: 'no_key' }]) {
      h.readSetup.mockResolvedValue({ ...READY, ...missing });
      const refused = await POST(request());
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ error: expect.stringContaining('not finished'), details: { reason: 'not_connected' } });
    }
    expect(h.markSetupDone).not.toHaveBeenCalled();
    expect(h.requestSweep).not.toHaveBeenCalled();
  });
  it('ends without a model, and starts the first check: Madison asks for one later', async () => {
    h.readSetup.mockResolvedValue({ ...READY, claude: { state: 'needed', kind: null }, modelNone: true });
    expect((await POST(request())).status).toBe(200);
    expect(h.markSetupDone).toHaveBeenCalledOnce();
    expect(h.requestSweep).toHaveBeenCalledOnce();
  });
  it('asks Zernio itself, so a person who stored every step without the first one does not end the set-up', async () => {
    h.readStoryRecord.mockResolvedValue({ outcomes: { brain: 'done', rules: 'done' }, brainRun: null });
    h.readSetup.mockResolvedValue({ ...READY, ads: [{ ...READY.ads[0], customerId: null, state: 'not_chosen' }] });
    expect((await POST(request())).status).toBe(409);
    expect(h.readSetup.mock.calls.map(([, how]) => how)).toEqual(['states']);
    expect(h.markSetupDone).not.toHaveBeenCalled();
  });
  it('ends without an ad account for a person who has none, and starts no check', async () => {
    const none = [{ ...READY.ads[0], customerId: null, state: 'missing' }];
    h.readSetup.mockResolvedValue({ ...READY, ads: none });
    h.readStoryRecord.mockResolvedValue({ outcomes: { connect: 'no_ad_account' }, brainRun: null });
    // One was connected after that step: it must be chosen, and the page learns that this is the reason.
    h.hasAdAccountToChoose.mockResolvedValueOnce(true);
    const refused = await POST(request());
    expect([refused.status, await refused.json()]).toMatchObject([409, { details: { reason: 'choose_ad_account' } }]);
    h.readSetup.mockResolvedValueOnce({ ...READY, ads: none, zernio: 'no_key' });
    expect((await POST(request())).status).toBe(409);
    expect(h.markSetupDone).not.toHaveBeenCalled();
    expect((await POST(request())).status).toBe(200);
    expect(h.markSetupDone).toHaveBeenCalledOnce();
    expect(h.requestSweep).not.toHaveBeenCalled();
  });
  it('ends for a person whose only ad account stopped working, but not while there is another one to choose', async () => {
    h.readSetup.mockResolvedValue({ ...READY, ads: [{ ...READY.ads[0], state: 'reconnect' }] });
    expect((await POST(request())).status).toBe(409);
    h.readStoryRecord.mockResolvedValue({ outcomes: { connect: 'no_ad_account' }, brainRun: null });
    h.hasAdAccountToChoose.mockResolvedValueOnce(true);
    expect((await POST(request())).status).toBe(409);
    expect((await POST(request())).status).toBe(200);
    expect(h.requestSweep).not.toHaveBeenCalled();
  });
  it('starts the first hourly check once: at the first press, and not at one from a second tab', async () => {
    await POST(request());
    h.markSetupDone.mockResolvedValue(false);
    await POST(request());
    expect(h.requestSweep.mock.calls).toEqual([[{ kind: 'hourly' }]]);
  });
  it('asks in the cloud for the first check of each ad account that had none, also at the first press only', async () => {
    h.cloud = true;
    vi.stubEnv('MADISON_AUTH', 'local');
    expect((await POST(request())).status).toBe(200);
    h.markSetupDone.mockResolvedValue(false);
    expect((await POST(request())).status).toBe(200);
    expect(h.startFirstChecks).toHaveBeenCalledOnce();
    expect(h.requestSweep).not.toHaveBeenCalled();
  });
  it('is done also when the first check cannot start: the next hour runs it', async () => {
    h.requestSweep.mockRejectedValue(new Error('no scheduler'));
    expect((await POST(request())).status).toBe(200);
  });
  it('answers an error when the mark is not stored, so the page does not say it is done', async () => {
    h.markSetupDone.mockRejectedValue(new Error('no database'));
    expect((await POST(request())).status).toBeGreaterThanOrEqual(500);
  });
  it('is for a page of this app, a logged-in person and a self-hosted install only', async () => {
    expect((await POST(request('https://evil.example'))).status).toBe(403);
    expect((await POST(request(null))).status).toBe(403);
    vi.stubEnv('MADISON_AUTH', '');
    expect((await POST(request())).status).toBe(404);
    vi.stubEnv('MADISON_AUTH', 'local');
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await POST(request())).status).toBe(401);
    expect(h.markSetupDone).not.toHaveBeenCalled();
  });
});
