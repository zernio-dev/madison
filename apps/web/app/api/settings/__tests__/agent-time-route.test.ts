import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setCloudChatObjects, type WorkspaceChatObject } from '@madison/core/madison/chat/agent-backend';

// Today's agent time: a logged-in member reads that of the own workspace, from the workspace's object.

const h = vi.hoisted(() => ({ signedIn: true }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', async () => {
  const { ApiError } = await vi.importActual<typeof import('@madison/core/api/errors')>('@madison/core/api/errors');
  return {
    requireStaffApi: async () => {
      if (!h.signedIn) throw new ApiError({ code: 'authentication_required' as never, status: 401, message: 'Log in' });
      return { userId: 'user-1', email: 'person@a.example', name: 'Person', image: null, workspaceId: 'a' };
    },
    staffWorkspaceId: () => 'a',
  };
});
vi.mock('@madison/core/madison/workspaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (_workspaceId: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('@madison/core/db/client', () => ({ getDb: () => ({}), currentWorkspaceId: () => 'a' }));

import { GET } from '../agent-time/route';

const TIME = { usedSeconds: 5100, totalSeconds: 7200, resetsAt: '2026-12-22T00:00:00.000Z' };
const agentTime = vi.fn();
const opened: string[] = [];

beforeEach(() => {
  h.signedIn = true;
  opened.length = 0;
  vi.stubEnv('MADISON_MODE', 'cloud');
  agentTime.mockReset().mockResolvedValue({ ok: true, ...TIME });
  setCloudChatObjects((workspaceId) => (opened.push(workspaceId), { agentTime } as unknown as WorkspaceChatObject));
});
afterEach(() => {
  setCloudChatObjects(null);
  vi.unstubAllEnvs();
});

describe("the route of today's agent time", () => {
  it('gives the time of the logged-in workspace, and nothing else', async () => {
    const answer = await GET();
    expect(await answer.json()).toEqual(TIME);
    expect(answer.headers.get('cache-control')).toBe('private, no-store');
    expect(opened).toEqual(['a']);
    expect(agentTime).toHaveBeenCalledWith('a');
  });

  it('answers 503 with the reason when the object cannot read it, and when there is no object', async () => {
    agentTime.mockResolvedValue({ ok: false, status: 503, message: 'Try again in a minute.' });
    const answer = await GET();
    expect(answer.status).toBe(503);
    expect(JSON.stringify(await answer.json())).toContain('Try again in a minute.');
    setCloudChatObjects(null);
    expect((await GET()).status).toBe(503);
  });

  it('asks nothing for a person who is not logged in, nor in a self-hosted Madison', async () => {
    h.signedIn = false;
    expect((await GET()).status).toBe(401);
    h.signedIn = true;
    vi.stubEnv('MADISON_MODE', '');
    expect((await GET()).status).toBe(404);
    expect(agentTime).not.toHaveBeenCalled();
  });
});
