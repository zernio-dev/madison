import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRoutineMessage } from '@madison/core/madison/chat/routine-message';
import { WorkspaceDeletedError } from '@madison/core/db/workspace-deleted';
import type { MadisonDb } from '@madison/core/madison/types';
import { workspaceContext } from '@madison/core/madison/workspace-context';
import { runInWorkspaceContext } from '@madison/core/madison/workspace-context-store';

const h = vi.hoisted(() => ({
  runDueRoutines: vi.fn(),
  roleOfEmail: vi.fn(),
  isHeld: vi.fn(),
  hasDue: vi.fn(),
  startJobs: vi.fn(),
  modelOf: vi.fn(),
}));
vi.mock('../run-routines', () => ({ runDueRoutines: h.runDueRoutines }));
vi.mock('@madison/core/madison/repositories/chat-routines.repository', () => ({ hasDueChatRoutine: h.hasDue }));
vi.mock('@madison/core/madison/members/members', () => ({ roleOfEmail: h.roleOfEmail }));
vi.mock('@madison/core/madison/members/workspace-model', () => ({ isHeldToWorkspaceModel: h.isHeld }));

const { objectRoutines, runCloudRoutines } = await import('./routines');
type RoutineObject = import('./routines').RoutineObject;

const object = (over: Partial<RoutineObject> = {}): RoutineObject => ({
  brainRun: vi.fn(async () => ({ ok: true as const, status: 'idle' as const, staged: [] })),
  sendMessage: vi.fn(async () => ({ ok: true as const, seq: 1 })),
  chatRuntime: vi.fn(async () => ({ runtime: 'claude' as const, newChats: 'gemini' as const })),
  ...over,
});
const inWorkspace = (workspaceId: string, run: () => Promise<void>) =>
  runInWorkspaceContext({ workspaceId, company: { accounts: [] } as never, zernioKey: null }, run);
const MESSAGE = { chatId: 'c1', messageId: 'm1', text: 'Report CPA', userEmail: 'mia@example.com' };
const modelOf = vi.fn(async (_provider?: string) => 'ready' as 'ready' | 'none' | 'lost' | 'unknown');
const routinesOf = (one: RoutineObject, clock?: () => number) =>
  objectRoutines({ object: one, workspaceId: 'acme', makerNow: async () => 'may-chat', isHeld: h.isHeld, modelOf, clock });
const refused = (status: 400 | 404 | 409 | 429 | 503) => ({ ok: false as const, status, message: 'a text of the object' });

describe("a workspace's routines in its object", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.hasDue.mockResolvedValue(true);
    h.startJobs.mockResolvedValue(undefined);
    h.isHeld.mockResolvedValue(false);
  });

  it('sends in the workspace of the run', async () => {
    const one = object();
    expect(await routinesOf(one).send(MESSAGE)).toBeNull();
    expect(one.sendMessage).toHaveBeenCalledWith('acme', MESSAGE);
  });

  it('holds a run to the model of the workspace when its maker is held to it', async () => {
    const one = object();
    h.isHeld.mockResolvedValue(true);
    expect(await routinesOf(one).send(MESSAGE)).toBeNull();
    expect(h.isHeld).toHaveBeenCalledWith(MESSAGE.userEmail);
    expect(one.sendMessage).toHaveBeenCalledWith('acme', { ...MESSAGE, onWorkspaceModel: true });
  });

  it('waits 5 minutes for another chat and an hour for a paused workspace; another refusal is an error', async () => {
    const answers = (status: 400 | 404 | 409 | 429 | 503) =>
      routinesOf(object({ sendMessage: vi.fn(async () => refused(status)) })).send(MESSAGE);
    expect(await answers(409)).toEqual({ wait: expect.stringContaining('another chat'), retryMs: 300_000 });
    expect(await answers(429)).toEqual({ wait: expect.stringContaining('Madison is paused'), retryMs: 3_600_000 });
    expect(await answers(503)).toEqual({ wait: expect.stringContaining('restarting'), retryMs: 300_000 });
    await expect(answers(400)).rejects.toThrow('400');
  });

  it('asks for the key of the provider of the chat, and for a new chat the one of the workspace', async () => {
    const one = object();
    modelOf.mockImplementation(async (provider) => (provider === 'claude' ? 'ready' : 'none'));
    expect(await routinesOf(one).hasNoModel!(async () => 'c1')).toBe(false);
    expect(one.chatRuntime).toHaveBeenCalledWith('acme', 'c1');
    expect(await routinesOf(one).hasNoModel!(async () => null)).toBe(true);
    expect(modelOf.mock.calls).toEqual([['claude'], [undefined]]);
    for (const state of ['ready', 'lost', 'unknown'] as const) {
      modelOf.mockResolvedValue(state);
      expect(await routinesOf(one).hasNoModel!(async () => null)).toBe(false);
    }
  });

  it('reads the state of a chat from the object; a chat that it does not know runs nothing', async () => {
    const statusOf = (status: 'queued' | 'running' | 'waiting' | 'idle') =>
      routinesOf(object({ brainRun: vi.fn(async () => ({ ok: true as const, status, staged: [] })) })).statusOf({
        id: 'c1',
        status: 'idle',
      });
    expect([await statusOf('running'), await statusOf('waiting'), await statusOf('queued')]).toEqual(['running', 'waiting', 'idle']);
  });

  it('does not wait for ever on an object that hangs, and starts no more runs after it', async () => {
    vi.useFakeTimers();
    try {
      const routines = routinesOf(object({ sendMessage: () => new Promise(() => {}) }));
      expect(routines.mayGoOn!()).toBe(true);
      const sent = routines.send(MESSAGE);
      const failed = expect(sent).rejects.toThrow('did not answer');
      await vi.advanceTimersByTimeAsync(20_000);
      await failed;
      expect(routines.mayGoOn!()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts no more runs in a turn that used its time, leaves out runs that are more than an hour late, and gives a follow-up up after a day', () => {
    let time = 0;
    const routines = routinesOf(object(), () => time);
    time = 9_000;
    expect(routines.mayGoOn!()).toBe(true);
    time = 11_000;
    expect(routines.mayGoOn!()).toBe(false);
    expect(routines).toMatchObject({ lateAfterMs: 3_600_000, giveUpAfterMs: 86_400_000 });
  });

  it('runs each workspace with its own database and object; one that fails does not stop the next, and the call fails', async () => {
    const seen: string[] = [];
    h.runDueRoutines.mockImplementation(async ({ db, workspaceId, agent }) => {
      await agent.send(MESSAGE);
      seen.push(`${workspaceId}:${db}`);
      if (workspaceId === 'one') throw new Error('connection lost');
    });
    const objects = { one: object(), two: object() };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), flush: vi.fn() };
    await expect(
      runCloudRoutines({
        workspaceIds: async () => ['one', 'two'],
        withDb: (id, run) => run(`db-${id}` as unknown as MadisonDb),
        inWorkspace,
        startJobs: h.startJobs,
        modelOf: h.modelOf,
        objectOf: (id) => objects[id as 'one' | 'two'],
        now: new Date('2026-12-21T14:01:00Z'),
        logger,
      }),
    ).rejects.toThrow('of 1 workspace(s) failed: one');
    expect(seen.sort()).toEqual(['one:db-one', 'two:db-two']);
    expect(objects.one.sendMessage).toHaveBeenCalledWith('one', MESSAGE);
    expect(objects.two.sendMessage).toHaveBeenCalledWith('two', MESSAGE);
  });

  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), flush: vi.fn() };
  const cron = (ids: string[], clock?: () => number, now = new Date('2026-12-21T14:01:00Z')) =>
    runCloudRoutines({
      workspaceIds: async () => ids,
      withDb: (id, run) => run(`db-${id}` as unknown as MadisonDb),
      inWorkspace,
      startJobs: h.startJobs,
      modelOf: h.modelOf,
      objectOf: () => object(),
      now,
      logger,
      clock,
    });

  it('passes over a workspace that was deleted after the list was read', async () => {
    logger.error.mockClear();
    h.runDueRoutines.mockImplementation(async ({ workspaceId }) => {
      if (workspaceId === 'gone') throw new WorkspaceDeletedError();
      return null;
    });
    await cron(['gone', 'two']);
    expect(h.runDueRoutines.mock.calls.map(([call]) => call.workspaceId).sort()).toEqual(['gone', 'two']);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('goes on with the other workspaces while one is slow, at most five at the same time', async () => {
    const seen: string[] = [];
    let going = 0;
    let most = 0;
    let release = () => {};
    const slow = new Promise<void>((resolve) => (release = resolve));
    h.runDueRoutines.mockImplementation(async ({ workspaceId }) => {
      most = Math.max(most, ++going);
      await (workspaceId === 'w0' ? slow : Promise.resolve());
      going -= 1;
      seen.push(workspaceId);
    });
    const ids = Array.from({ length: 12 }, (_one, index) => `w${index}`);
    const done = cron([...ids]);
    await vi.waitFor(() => expect(seen).toHaveLength(11));
    expect(seen).not.toContain('w0');
    release();
    await done;
    expect([...seen].sort()).toEqual([...ids].sort());
    expect(most).toBe(5);
  });

  it('writes the message of a run with ad accounts, which are in the settings of its workspace; nothing due opens no settings', async () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    try {
      const routine = {
        prompt: 'Report CPA',
        kind: 'routine' as const,
        scope: { accounts: ['1234567890'] },
        schedule: { every: 'day' as const, hour: 8, timeZone: 'UTC' },
      };
      const message = () => buildRoutineMessage({ routine, now: new Date('2026-12-21T14:01:00Z'), unattended: true });
      expect(message).toThrow();
      const seen: string[] = [];
      h.hasDue.mockImplementation(async (_db: unknown, { workspaceId }: { workspaceId: string }) => workspaceId === 'one');
      h.runDueRoutines.mockImplementation(async () => {
        seen.push(`${workspaceContext()?.workspaceId}: ${message()}`);
      });
      await cron(['one', 'two']);
      expect(seen).toEqual([expect.stringMatching(/^one: [\s\S]*1234567890[\s\S]*Report CPA/)]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('skips a workspace that is deleted while its asked jobs start, and logs nothing', async () => {
    h.startJobs.mockImplementation(async (_db: unknown, workspaceId: string) => {
      if (workspaceId === 'one') throw new WorkspaceDeletedError();
    });
    const seen: string[] = [];
    h.runDueRoutines.mockImplementation(async ({ workspaceId }) => void seen.push(workspaceId));
    await cron(['one', 'two']);
    expect(seen).toEqual(['two']);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('starts no workspace after ten minutes, and says how many are left', async () => {
    let time = 0;
    h.runDueRoutines.mockImplementation(async () => {
      time += 601_000;
    });
    await cron(
      Array.from({ length: 8 }, (_one, index) => `w${index}`),
      () => time,
    );
    expect(h.runDueRoutines.mock.calls.length).toBeLessThan(8);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('no time'), { left: 8 - h.runDueRoutines.mock.calls.length });
  });

  /** The turns in their order. `pages`: how many pages of due routines each workspace has. */
  const turnsOf = async (pages: Record<string, number>, { clock, now }: { clock?: () => number; now?: Date } = {}) => {
    const turns: string[] = [];
    const ran: Record<string, number> = {};
    h.runDueRoutines.mockImplementation(async ({ workspaceId, after, onePage }) => {
      expect([onePage, after?.id]).toEqual([true, ran[workspaceId] ? `page ${ran[workspaceId]}` : undefined]);
      turns.push(workspaceId);
      ran[workspaceId] = (ran[workspaceId] ?? 0) + 1;
      return ran[workspaceId]! < pages[workspaceId]! ? { id: `page ${ran[workspaceId]}`, nextRunAt: new Date(0) } : null;
    });
    await cron(Object.keys(pages), clock, now);
    return turns;
  };

  it('gives every workspace a turn before one with many due routines gets its next', async () => {
    const pages = Object.fromEntries(Array.from({ length: 12 }, (_one, index) => [`w${index}`, 4]));
    const turns = await turnsOf(pages);
    // Five run at the same time, so up to five second turns can begin before the last first one.
    expect(new Set(turns.slice(0, 17)).size).toBe(12);
    expect(turns).toHaveLength(48);
    // The first turn starts the jobs and asks if something is due; the later ones only go on.
    expect([h.startJobs.mock.calls.length, h.hasDue.mock.calls.length]).toEqual([12, 12]);
  });

  it('gives a workspace no new turn after 40 seconds in its turns', async () => {
    let time = 0;
    h.roleOfEmail.mockResolvedValue('member');
    const turns = await turnsOf({ big: 50 }, { clock: () => (time += 5_000) });
    expect(turns.length).toBeGreaterThan(1);
    expect(turns.length).toBeLessThan(10);
  });

  it('gives a workspace whose object does not answer no new turn', async () => {
    vi.useFakeTimers();
    try {
      h.runDueRoutines.mockImplementation(async ({ agent }) => {
        await agent.send(MESSAGE).catch(() => undefined);
        return { id: 'r1', nextRunAt: new Date(0) };
      });
      const done = runCloudRoutines({
        workspaceIds: async () => ['one'],
        withDb: (id, run) => run(`db-${id}` as unknown as MadisonDb),
        inWorkspace,
        startJobs: h.startJobs,
        modelOf: h.modelOf,
        objectOf: () => object({ sendMessage: () => new Promise(() => {}) }),
        now: new Date('2026-12-21T14:01:00Z'),
        logger,
      });
      await vi.advanceTimersByTimeAsync(20_000);
      await done;
      expect(h.runDueRoutines).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('begins each minute at another workspace, so that not always the same ones wait', async () => {
    const pages = Object.fromEntries(Array.from({ length: 10 }, (_one, index) => [`w${index}`, 1]));
    const firsts = new Set<string>();
    for (let minute = 0; minute < 20; minute++) {
      const turns = await turnsOf(pages, { now: new Date(Date.UTC(2026, 11, 21, 14, minute)) });
      expect([...turns].sort()).toEqual(Object.keys(pages).sort());
      firsts.add(turns[0]!);
    }
    expect(firsts.size).toBe(10);
  });

  it('asks in the workspace itself whether the maker may still chat, and is held to its model', async () => {
    const states: unknown[] = [];
    h.runDueRoutines.mockImplementation(async ({ agent }) => {
      for (const role of [null, 'viewer', 'member', 'approver', 'owner']) {
        h.roleOfEmail.mockResolvedValue(role);
        states.push(await agent.makerNow('mia@example.com'));
      }
      await agent.send(MESSAGE);
    });
    await cron(['one']);
    expect(states).toEqual(['gone', 'views', 'may-chat', 'may-chat', 'may-chat']);
    expect(h.roleOfEmail).toHaveBeenCalledWith('db-one', 'one', 'mia@example.com');
    expect(h.isHeld).toHaveBeenCalledWith('db-one', 'one', { email: 'mia@example.com' });
  });

  it('logs no text of a customer when a workspace fails', async () => {
    h.runDueRoutines.mockRejectedValue(
      Object.assign(new Error('Failed query: insert\nparams: Report CPA of Acme'), { query: 'insert', params: ['Report CPA of Acme'] }),
    );
    await expect(cron(['one'])).rejects.toThrow('failed: one');
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('Acme');
  });
});
