import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const steps = vi.hoisted(() => ({ done: [] as string[], live: 0, deleted: 0 }));
const tx = { name: 'tx' };
const db = {
  name: 'db',
  transaction: async (run: (one: unknown) => Promise<unknown>) => {
    steps.done.push('begin');
    try {
      const result = await run(tx);
      steps.done.push('commit');
      return result;
    } catch (error) {
      steps.done.push('rollback');
      throw error;
    }
  },
};
vi.mock('@madison/core/db', () => ({ getDb: () => db }));
vi.mock('../repositories/chat-routines.repository', () => ({
  lockChatRoutines: async (one: { name: string }, { workspaceId }: { workspaceId: string }) =>
    void steps.done.push(`lock ${workspaceId} ${one.name}`),
  countLiveChatRoutines: async (one: { name: string }) => {
    steps.done.push(`count ${one.name}`);
    return steps.live;
  },
  countDeletedChatRoutines: async () => steps.deleted,
}));

import { DELETED_ROUTINES_MAX, LIVE_ROUTINES_MAX } from '../chat/routine-issues';
import { addWithinRoutineLimit } from '../chat/routine-limit';

const add = (added: unknown = { id: 'r1' }, fromDeleted?: boolean) =>
  addWithinRoutineLimit({
    workspaceId: 'acme',
    fromDeleted,
    add: async (one) => {
      steps.done.push(`add ${(one as unknown as { name: string }).name}`);
      return added;
    },
  });

describe('the limit on the routines of a workspace', () => {
  beforeEach(() => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    Object.assign(steps, { done: [], live: 1, deleted: 0 });
  });
  afterEach(() => vi.unstubAllEnvs());

  it('adds the last one that fits, and counts in the transaction of the add, under the lock', async () => {
    steps.live = LIVE_ROUTINES_MAX;
    expect(await add()).toEqual({ id: 'r1' });
    expect(steps.done).toEqual(['begin', 'lock acme tx', 'add tx', 'count tx', 'commit']);
  });

  it('undoes one too many, and says what to do', async () => {
    steps.live = LIVE_ROUTINES_MAX + 1;
    await expect(add()).rejects.toMatchObject({
      status: 409,
      message: 'This workspace has 50 routines and follow-ups, the most it can have. Delete one, then try again.',
    });
    expect(steps.done.at(-1)).toBe('rollback');
  });

  it('adds nothing more while Deleted is full', async () => {
    steps.deleted = DELETED_ROUTINES_MAX - 1;
    expect(await add()).toEqual({ id: 'r1' });
    steps.deleted = DELETED_ROUTINES_MAX;
    await expect(add()).rejects.toMatchObject({ status: 409, message: expect.stringContaining('500 routines in Deleted') });
    expect(steps.done.at(-1)).toBe('rollback');
    // One that goes out of Deleted always may.
    expect(await add({ id: 'r1' }, true)).toEqual({ id: 'r1' });
  });

  it('answers as the add when it added nothing', async () => {
    steps.live = LIVE_ROUTINES_MAX + 1;
    expect(await add(false)).toBe(false);
  });

  it('has no limit on a self-hosted Madison', async () => {
    vi.stubEnv('MADISON_MODE', 'self-hosted');
    steps.live = 1000;
    expect(await add()).toEqual({ id: 'r1' });
    expect(steps.done).toEqual(['add db']);
  });
});
