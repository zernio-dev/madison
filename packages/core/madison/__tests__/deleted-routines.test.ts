import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  markChatRoutineDeleted: vi.fn(),
  deleteChatFollowup: vi.fn(),
  listDeletedChatRoutines: vi.fn(),
  restoreChatRoutine: vi.fn(),
  purgeChatRoutine: vi.fn(),
  purgeExpiredChatRoutines: vi.fn(),
  updateChatRoutine: vi.fn(),
  findChatRoutine: vi.fn(),
  findChatSession: vi.fn(),
  listChatEvents: vi.fn(),
}));
const db = { fake: true, transaction: async (run: (tx: unknown) => unknown) => run(db) };
vi.mock('@madison/core/db', () => ({ getDb: () => db }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../repositories/chat-routines.repository', () => ({ ...h, insertChatRoutine: vi.fn() }));
vi.mock('../repositories/chat.repository', () => ({
  findChatSession: h.findChatSession,
  listChatEvents: h.listChatEvents,
  countChatSessions: vi.fn(),
  listChatSessions: vi.fn(),
  listDeletedChatSessions: vi.fn(),
}));

import { removeChatRoutine, setChatRoutineEnabled, updateChatRoutine } from '../chat/edit-routine';
import {
  listDeletedChatRoutines,
  purgeDeletedChatRoutine,
  purgeExpiredRoutines,
  restoreDeletedChatRoutine,
} from '../chat/deleted-routines';
import { ROUTINE_WAITS } from '../stored-errors';
import { madisonWorkspaces } from '../workspaces';

const ROUTINE_ID = '65f0000000000000000000ab';
const NOW = new Date('2026-12-11T10:00:00.000Z');
const THIRTY_DAYS_AGO = new Date('2026-11-11T10:00:00.000Z');
const row = (overrides: object = {}) => ({
  id: ROUTINE_ID,
  workspaceId: 'zernio',
  name: 'Weekly check',
  prompt: 'Check the campaigns',
  userEmail: 'ana@example.com',
  createdAt: NOW,
  updatedAt: NOW,
  scope: null,
  schedule: { every: 'day', hour: 9, timeZone: 'Europe/Madrid' },
  thread: 'new',
  threadSessionId: null,
  kind: 'routine',
  enabled: false,
  nextRunAt: null,
  lastRunAt: null,
  lastSessionId: null,
  lastError: null,
  runCount: 3,
  deletedAt: new Date('2026-12-01T10:00:00.000Z'),
  ...overrides,
});

beforeEach(() => vi.resetAllMocks());

describe('staff delete of a routine', () => {
  it('moves a routine to Deleted and does not touch follow-ups', async () => {
    h.markChatRoutineDeleted.mockResolvedValue(row());
    expect(await removeChatRoutine({ workspaceId: 'zernio', routineId: ROUTINE_ID, now: NOW })).toBe(true);
    expect(h.markChatRoutineDeleted).toHaveBeenCalledWith(db, { workspaceId: 'zernio', routineId: ROUTINE_ID, now: NOW });
    expect(h.deleteChatFollowup).not.toHaveBeenCalled();
  });
  it('cancels a follow-up for good, as before; false when there is nothing to delete', async () => {
    h.markChatRoutineDeleted.mockResolvedValue(null);
    h.deleteChatFollowup.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await removeChatRoutine({ workspaceId: 'zernio', routineId: ROUTINE_ID, now: NOW })).toBe(true);
    expect(await removeChatRoutine({ workspaceId: 'zernio', routineId: ROUTINE_ID, now: NOW })).toBe(false);
    expect(h.deleteChatFollowup).toHaveBeenCalledWith(db, { workspaceId: 'zernio', routineId: ROUTINE_ID });
  });
});

describe('the Deleted routines', () => {
  it('lists the routines deleted in the last 30 days, each with when it goes for good', async () => {
    h.listDeletedChatRoutines.mockResolvedValue([row()]);
    const { items } = await listDeletedChatRoutines({
      workspaceId: 'zernio',
      mayPurge: ({ userEmail }) => userEmail === 'ana@example.com',
      now: NOW,
    });
    expect(h.listDeletedChatRoutines).toHaveBeenCalledWith(db, { workspaceId: 'zernio', since: THIRTY_DAYS_AGO, limit: 500 });
    expect(items).toEqual([
      expect.objectContaining({
        id: ROUTINE_ID,
        name: 'Weekly check',
        enabled: false,
        deletedAt: '2026-12-01T10:00:00.000Z',
        purgeAt: '2026-12-31T10:00:00.000Z',
        canPurge: true,
      }),
    ]);
  });
  it('restores only a routine deleted in the last 30 days', async () => {
    h.restoreChatRoutine.mockResolvedValue(true);
    expect(await restoreDeletedChatRoutine({ workspaceId: 'zernio', routineId: ROUTINE_ID, now: NOW })).toBe(true);
    expect(h.restoreChatRoutine).toHaveBeenCalledWith(db, { workspaceId: 'zernio', routineId: ROUTINE_ID, since: THIRTY_DAYS_AGO });
  });
  it('deletes for good only from Deleted, with no date limit', async () => {
    const allow = vi.fn();
    const purge = () => purgeDeletedChatRoutine({ workspaceId: 'zernio', routineId: ROUTINE_ID, allow });
    h.findChatRoutine.mockResolvedValue(row({ deletedAt: null }));
    expect(await purge()).toBe(false);
    expect(h.purgeChatRoutine).not.toHaveBeenCalled();
    h.findChatRoutine.mockResolvedValue(row({ deletedAt: new Date('2025-01-01T10:00:00.000Z') }));
    h.purgeChatRoutine.mockResolvedValue(true);
    expect(await purge()).toBe(true);
    expect(h.purgeChatRoutine).toHaveBeenCalledExactlyOnceWith(db, { workspaceId: 'zernio', routineId: ROUTINE_ID });
    allow.mockRejectedValue(new Error('not this person'));
    await expect(purge()).rejects.toThrow('not this person');
    expect(h.purgeChatRoutine).toHaveBeenCalledTimes(1);
  });
  it('the daily purge removes, in every workspace, the routines deleted more than 30 days ago', async () => {
    h.purgeExpiredChatRoutines.mockResolvedValue(2);
    expect(await purgeExpiredRoutines({ now: NOW })).toEqual({ purged: 2 * madisonWorkspaces().length });
    for (const workspace of madisonWorkspaces())
      expect(h.purgeExpiredChatRoutines).toHaveBeenCalledWith(db, { workspaceId: workspace.id, olderThan: THIRTY_DAYS_AGO });
  });
});

describe('a chat a deleted routine opened', () => {
  it('still shows the routine name, read with includeDeleted', async () => {
    const { readChatSession } = await import('../chat/list-sessions');
    const SESSION_ID = '65f0000000000000000000cd';
    const session = {
      id: SESSION_ID,
      workspaceId: 'zernio',
      userEmail: 'ana@example.com',
      title: 'Weekly check · 1 Dec',
      status: 'idle',
      permissionMode: 'default',
      model: null,
      lastSeq: 0,
      createdAt: NOW,
      updatedAt: NOW,
      routineId: ROUTINE_ID,
      deletedAt: null,
    };
    h.findChatSession.mockResolvedValue(session);
    h.listChatEvents.mockResolvedValue([]);
    h.findChatRoutine.mockResolvedValue(row());
    const detail = await readChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, after: 0, limit: 50 });
    expect(h.findChatRoutine).toHaveBeenCalledWith(db, { workspaceId: 'zernio', routineId: ROUTINE_ID, includeDeleted: true });
    expect(detail?.session.routineName).toBe('Weekly check');
  });
});

describe('setChatRoutineEnabled', () => {
  it('changes the switch and the next run only, and no follow-up', async () => {
    const set = (enabled: boolean) => setChatRoutineEnabled({ workspaceId: 'zernio', routineId: ROUTINE_ID, enabled });
    h.findChatRoutine.mockResolvedValue(row({ deletedAt: null }));
    h.updateChatRoutine.mockReset().mockResolvedValue(row({ deletedAt: null }));
    await set(true);
    await set(false);
    expect(h.updateChatRoutine.mock.calls.map(([, { change }]) => change)).toEqual([
      { enabled: true, nextRunAt: expect.any(Date) },
      { enabled: false, nextRunAt: null },
    ]);
    h.findChatRoutine.mockResolvedValueOnce(row({ kind: 'followup' })).mockResolvedValueOnce(null);
    expect([await set(true), await set(true)]).toEqual([null, null]);
    expect(h.updateChatRoutine).toHaveBeenCalledTimes(2);
  });
});

describe('taking over the routine of a person who left', () => {
  const save = async (lastError: string | null, change: object) => {
    const saved = row({ deletedAt: null, lastError });
    h.findChatRoutine.mockResolvedValue(saved);
    h.updateChatRoutine.mockResolvedValue(saved);
    const { name, prompt, scope, schedule, thread } = saved;
    const draft = { name, prompt, scope, schedule, thread, enabled: true, ...change } as Parameters<typeof updateChatRoutine>[0]['draft'];
    await updateChatRoutine({ workspaceId: 'zernio', routineId: ROUTINE_ID, draft, editor: 'mia@example.com' });
    return h.updateChatRoutine.mock.lastCall?.[1].change;
  };

  it('gives it to who changes its prompt, plans its next run, and takes the reason away', async () => {
    expect(await save(ROUTINE_WAITS.makerLeft, { prompt: 'Check the budgets' })).toMatchObject({
      userEmail: 'mia@example.com',
      enabled: true,
      nextRunAt: expect.any(Date),
      lastError: null,
    });
  });

  it('keeps its person and the reason when only its name or the switch changes', async () => {
    const change = await save(ROUTINE_WAITS.makerLeft, { name: 'Budgets' });
    expect(change).not.toHaveProperty('userEmail');
    expect(change).not.toHaveProperty('lastError');
  });

  it('keeps any other reason', async () => {
    expect(await save('Madison could not start this run.', { prompt: 'Check the budgets' })).not.toHaveProperty('lastError');
  });
});
