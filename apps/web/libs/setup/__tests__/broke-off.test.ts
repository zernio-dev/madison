import { expect, it, vi } from 'vitest';

const brainRun = vi.hoisted(() => vi.fn());
vi.mock('@madison/core/madison', () => ({ agentBackend: () => ({ brainRun }) }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: async () => ({ workspaceId: 'acme' }) }));

import { brokeOff } from '../broke-off';

it('says whether a build failed or was stopped, and nothing of one that cannot be read', async () => {
  const read = await brokeOff();
  for (const [end, broke] of [
    [{ failed: true }, true],
    [{ failed: false, stopped: true }, true],
    [{ failed: false }, false],
    [null, false],
  ] as const) {
    brainRun.mockResolvedValueOnce({ status: 'idle', staged: [], end });
    expect(await read('a')).toBe(broke);
  }
  expect(brainRun).toHaveBeenLastCalledWith({ workspaceId: 'acme', sessionId: 'a' });
  brainRun.mockResolvedValueOnce(null);
  expect(await read('a')).toBe(false);
  brainRun.mockRejectedValueOnce(new Error('no answer'));
  await expect(read('a')).rejects.toThrow('no answer');
});
