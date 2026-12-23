import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ purgeExpiredChats: vi.fn(), purgeExpiredRoutines: vi.fn(), logError: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: h.logError } }));
vi.mock('@madison/core/madison', () => ({ purgeExpiredChats: h.purgeExpiredChats, purgeExpiredRoutines: h.purgeExpiredRoutines }));

import { POST } from '../route';

const post = (authorization = 'Bearer callback-token') =>
  POST(new NextRequest('https://madison.test/api/internal/madison/purge-deleted-chats', { method: 'POST', headers: { authorization } }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MADISON_AGENT_CALLBACK_TOKEN', 'callback-token');
  h.purgeExpiredChats.mockResolvedValue({ purged: 2, failed: 1 });
  h.purgeExpiredRoutines.mockResolvedValue({ purged: 3 });
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/internal/madison/purge-deleted-chats', () => {
  it('purges the expired deleted chats and routines, and answers how many went', async () => {
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ purged: 2, failed: 1, routines: { purged: 3 } });
    expect(h.purgeExpiredChats).toHaveBeenCalledTimes(1);
    expect(h.purgeExpiredRoutines).toHaveBeenCalledTimes(1);
  });
  it('still purges the chats when the routine purge fails, and the other way round, and answers 500 with both', async () => {
    h.purgeExpiredRoutines.mockRejectedValueOnce(new Error('connection lost'));
    const first = await post();
    expect(first.status).toBe(500);
    expect(await first.json()).toEqual({
      purged: 2,
      failed: 1,
      routines: { error: expect.stringMatching(/^The deleted routines are still there\. .+ \(Error ID: [A-Z0-9]{8}\)$/) },
    });
    expect(h.purgeExpiredChats).toHaveBeenCalledTimes(1);
    h.purgeExpiredChats.mockRejectedValueOnce(new Error('agentd down'));
    const second = await post();
    expect(second.status).toBe(500);
    expect(await second.json()).toEqual({ error: expect.stringMatching(/^The deleted chats are still there\. /), routines: { purged: 3 } });
    expect(h.purgeExpiredRoutines).toHaveBeenCalledTimes(2);
    expect(h.logError.mock.calls).toEqual([[expect.stringContaining('connection lost')], [expect.stringContaining('agentd down')]]);
  });
  it("401s without madison-agentd's callback token, and purges nothing", async () => {
    expect((await post('Bearer wrong')).status).toBe(401);
    expect((await post('')).status).toBe(401);
    expect(h.purgeExpiredChats).not.toHaveBeenCalled();
    expect(h.purgeExpiredRoutines).not.toHaveBeenCalled();
  });
});
