import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({ requireStaffApi: vi.fn(), readAccountDetails: vi.fn(), ranIn: [] as string[] }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@madison/core/madison', () => ({ readAccountDetails: h.readAccountDetails }));
vi.mock('@madison/core/madison/workspaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (workspaceId: string, run: () => Promise<unknown>) => (h.ranIn.push(workspaceId), run()),
}));

import { GET } from '../ad-accounts/route';

beforeEach(() => {
  vi.resetAllMocks();
  h.ranIn = [];
  vi.stubEnv('MADISON_AUTH', 'local');
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'w' });
  h.readAccountDetails.mockResolvedValue([{ customerId: '1' }]);
});
afterEach(() => vi.unstubAllEnvs());

describe('GET /api/ad-accounts', () => {
  it('gives the ad accounts to a logged-in person, and is never kept by a cache', async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accounts: [{ customerId: '1' }] });
    expect(response.headers.get('cache-control')).toContain('no-store');
  });
  it('in the cloud: reads in the workspace of the session, also for a member', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', 'cloud');
    h.requireStaffApi.mockResolvedValue({ workspaceId: 'ws_two', role: 'member' });
    h.readAccountDetails.mockImplementation(async () => [{ customerId: `of ${h.ranIn.at(-1)}` }]);
    expect(await (await GET()).json()).toEqual({ accounts: [{ customerId: 'of ws_two' }] });
    expect(h.ranIn).toEqual(['ws_two']);
  });
  it('reads nothing for a logged-out request, or on a Madison with no set-up', async () => {
    h.requireStaffApi.mockRejectedValueOnce(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await GET()).status).toBe(401);
    vi.stubEnv('MADISON_AUTH', '');
    expect((await GET()).status).toBe(404);
    expect(h.readAccountDetails).not.toHaveBeenCalled();
  });
});
