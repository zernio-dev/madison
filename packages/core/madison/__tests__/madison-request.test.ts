import { describe, expect, it, vi } from 'vitest';

// withMadisonRequest (workspaces.ts), the scope of one request of a hosted Madison: the workspace's context, with the
// logged-in person whom a settings change's audit names. The database is a stand-in: no settings row, no key.

const opened = vi.hoisted(() => [] as string[]);

vi.mock('../../db/client', () => {
  const none = { select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }) };
  return {
    withWorkspace: async (id: string, run: (db: unknown) => Promise<unknown>) => {
      opened.push(`read ${id}`);
      return run(none);
    },
    withRequestWorkspace: async (id: string, run: () => Promise<unknown>) => {
      opened.push(`request ${id}`);
      return run();
    },
  };
});

const { withMadisonRequest } = await import('../workspaces');
const { workspaceContext } = await import('../workspace-context');

const CLOUD = { MADISON_MODE: 'cloud' };

describe('withMadisonRequest', () => {
  it("runs in the member's workspace, with the person of the session in the context", async () => {
    opened.length = 0;
    const seen = await withMadisonRequest('acme', async () => ({ ...workspaceContext() }), CLOUD, 'user-7');
    expect(seen).toMatchObject({ workspaceId: 'acme', userId: 'user-7', zernioKey: null });
    expect(seen.company?.workspace.id).toBe('acme');
    expect(opened).toEqual(['read acme', 'request acme']);
  });

  it('names no person when none is given (a job), and refuses outside the cloud and in another workspace', async () => {
    const seen = await withMadisonRequest('acme', async () => workspaceContext(), CLOUD);
    expect(seen).not.toHaveProperty('userId');
    await expect(withMadisonRequest('acme', async () => 1, {})).rejects.toThrow('only a hosted Madison');
    await expect(
      withMadisonRequest('acme', () => withMadisonRequest('bikes', async () => 1, CLOUD, 'user-7'), CLOUD, 'user-7'),
    ).rejects.toThrow('another workspace');
  });
});
