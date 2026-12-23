import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';

const h = vi.hoisted(() => ({ requireStaffApi: vi.fn(), readBrain: vi.fn() }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@madison/core/madison', () => ({ readBrain: h.readBrain }));

import { GET as route } from '../brain/route';

const GET = (query = '') => route(new Request(`https://madison.test/api/brain${query}`));

const STAFF = { userId: 'u1', email: 'mia@example.com', name: 'Mia', image: null, workspaceId: 'zernio' };

beforeEach(() => {
  vi.resetAllMocks();
  h.requireStaffApi.mockResolvedValue(STAFF);
});

describe('GET /api/brain', () => {
  it('answers the map of the knowledge base, uncached', async () => {
    h.readBrain.mockResolvedValue({ nodes: [], edges: [] });
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ nodes: [], edges: [] });
    expect(h.readBrain).toHaveBeenLastCalledWith({ own: false });
  });
  it("reads Madison's own files too when the Brain page asks for them", async () => {
    h.readBrain.mockResolvedValue({ nodes: [], edges: [] });
    expect((await GET('?own=1')).status).toBe(200);
    expect(h.readBrain).toHaveBeenLastCalledWith({ own: true });
  });
  it('relays the 503 of an unreachable madison-agentd, which the page words for staff', async () => {
    h.readBrain.mockRejectedValue(
      new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503, message: 'madison-agentd cannot be reached' }),
    );
    expect((await GET()).status).toBe(503);
  });
  it('answers 401 to a logged-out caller without reading', async () => {
    h.requireStaffApi.mockRejectedValue(
      new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in with Zernio first' }),
    );
    expect((await GET()).status).toBe(401);
    expect(h.readBrain).not.toHaveBeenCalled();
  });
});
