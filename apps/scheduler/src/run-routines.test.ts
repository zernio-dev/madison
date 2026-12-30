import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MadisonChatRoutineRow } from '@madison/core/db/schema/madison-chat-routines';
import type { MadisonChatSessionRow } from '@madison/core/db/schema/madison-chat-sessions';
import type { DueChatRoutineCursor } from '@madison/core/madison/repositories/chat-routines.repository';
import { FOLLOWUP_MISSED, ROUTINE_WAITS } from '@madison/core/madison/stored-errors';
import type { MadisonDb } from '@madison/core/madison/types';

/** The two tables in memory: the claim compares the due time it read with the stored one, as the SQL does. */
const store = vi.hoisted(() => ({
  routines: [] as MadisonChatRoutineRow[],
  sessions: [] as MadisonChatSessionRow[],
  minted: 0,
  afterClaim: null as null | (() => void),
}));
const findSessionFails = vi.hoisted(() => ({ once: false }));
const login = vi.hoisted(() => ({ needed: false, none: false, health: null as unknown }));
const company = vi.hoisted(() => ({ allowedEmails: undefined as string[] | undefined }));
vi.mock('@madison/core/madison/company-config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@madison/core/madison/company-config')>();
  return { ...actual, companyConfig: () => ({ ...actual.companyConfig(), allowedEmails: company.allowedEmails }) };
});
// With a health answer set, the real rule of core decides, as on the agent service's GET /health.
vi.mock('@madison/core/madison/setup/model-state', () => ({
  readModelState: async () => {
    if (login.none) return 'none';
    if (login.health === null) return login.needed ? 'lost' : 'ready';
    const { agentGateSchema, modelLoginOf } = await import('@madison/core/madison/agent-login');
    return modelLoginOf(agentGateSchema.parse(login.health)).needed ? 'lost' : 'ready';
  },
}));
vi.mock('@madison/core/madison/repositories/chat-routines.repository', () => ({
  listDueChatRoutines: async (
    _db: unknown,
    { workspaceId, now, after, limit }: { workspaceId: string; now: Date; after?: { id: string; nextRunAt: Date }; limit: number },
  ) => {
    const place = (one: { id: string; nextRunAt: Date | null }) => `${one.nextRunAt?.toISOString()} ${one.id}`;
    return store.routines
      .filter((one) => one.workspaceId === workspaceId && one.enabled && one.nextRunAt && one.nextRunAt <= now && !one.deletedAt)
      .filter((one) => !after || place(one) > place(after))
      .sort((a, b) => place(a).localeCompare(place(b)))
      .slice(0, limit)
      .map(({ id, kind, schedule, nextRunAt, lastError }) => ({ id, kind, schedule, nextRunAt, lastError }));
  },
  findChatRoutine: async (_db: unknown, { workspaceId, routineId }: { workspaceId: string; routineId: string }) => {
    const found = store.routines.find((one) => one.workspaceId === workspaceId && one.id === routineId && !one.deletedAt);
    return found ? { ...found } : null;
  },
  claimChatRoutine: async (
    _db: unknown,
    {
      workspaceId,
      routineId,
      dueAt,
      nextRunAt,
      userEmail,
      change,
    }: {
      workspaceId: string;
      routineId: string;
      dueAt: Date;
      nextRunAt: Date | null;
      userEmail?: string;
      change?: Partial<MadisonChatRoutineRow>;
    },
  ) => {
    const found = store.routines.find(
      (one) =>
        one.workspaceId === workspaceId &&
        one.id === routineId &&
        one.enabled &&
        (userEmail === undefined || one.userEmail === userEmail) &&
        one.nextRunAt?.getTime() === dueAt.getTime() &&
        !one.deletedAt,
    );
    if (!found) return null;
    Object.assign(found, change, { nextRunAt });
    const claimed = { ...found };
    store.afterClaim?.();
    return claimed;
  },
  updateChatRoutine: async (
    _db: unknown,
    {
      workspaceId,
      routineId,
      userEmail,
      change,
    }: { workspaceId: string; routineId: string; userEmail?: string; change: Partial<MadisonChatRoutineRow> },
  ) => {
    const found = store.routines.find(
      (one) =>
        one.workspaceId === workspaceId &&
        one.id === routineId &&
        !one.deletedAt &&
        (userEmail === undefined || one.userEmail === userEmail),
    );
    if (found) Object.assign(found, change);
    return found ?? null;
  },
}));
const site = vi.hoisted(() => ({ read: vi.fn<() => Promise<string | null>>() }));
vi.mock('@madison/core/madison/repositories/company-site.repository', () => ({ readCompanySite: site.read }));
vi.mock('@madison/core/madison/repositories/chat.repository', () => ({
  findChatSession: async (
    _db: unknown,
    { workspaceId, sessionId, includeDeleted = false }: { workspaceId: string; sessionId: string; includeDeleted?: boolean },
  ) => {
    if (findSessionFails.once) {
      findSessionFails.once = false;
      throw new Error('connection lost');
    }
    return (
      store.sessions.find((one) => one.workspaceId === workspaceId && one.id === sessionId && (includeDeleted || !one.deletedAt)) ?? null
    );
  },
  insertChatSession: async (_db: unknown, values: Partial<MadisonChatSessionRow>) => {
    const row = {
      ...values,
      id: `65f0000000000000000000${String(store.minted++).padStart(2, '0')}`,
      status: 'idle',
      deletedAt: null,
    } as MadisonChatSessionRow;
    store.sessions.push(row);
    return row;
  },
  deleteChatSession: async (_db: unknown, { workspaceId, sessionId }: { workspaceId: string; sessionId: string }) => {
    store.sessions = store.sessions.filter((one) => one.workspaceId !== workspaceId || one.id !== sessionId);
  },
}));

import { agentdRoutines, type RoutineAgent, runDueRoutines } from './run-routines';

const NOW = new Date('2026-10-30T07:07:00Z');
const ROUTINE_ID = '65f0000000000000000000d1';
const THREAD_ID = '65f0000000000000000000e1';
const db = { fake: true } as unknown as MadisonDb;
const agent = { baseUrl: 'https://agent.test', token: 'token' };
const logger = { info: vi.fn(), warn: vi.fn() };
const fetchMock = vi.fn<typeof fetch>();
const daily = { every: 'day' as const, hour: 8, timeZone: 'Europe/Madrid' };

const routine = (overrides: Partial<MadisonChatRoutineRow> = {}): MadisonChatRoutineRow => ({
  workspaceId: 'zernio',
  id: ROUTINE_ID,
  name: 'Weekly CPA',
  prompt: 'Report CPA',
  userEmail: 'mia@example.com',
  createdAt: NOW,
  updatedAt: NOW,
  scope: null,
  schedule: daily,
  thread: 'new',
  threadSessionId: null,
  kind: 'routine',
  enabled: true,
  nextRunAt: new Date('2026-10-30T07:00:00Z'),
  lastRunAt: null,
  lastSessionId: null,
  lastError: null,
  runCount: 0,
  deletedAt: null,
  ...overrides,
});
const session = (id: string, status: MadisonChatSessionRow['status']) =>
  ({ workspaceId: 'zernio', id, status, deletedAt: null, userEmail: 'mia@example.com' }) as MadisonChatSessionRow;
const run = (now = NOW, workspaceId = 'zernio') =>
  runDueRoutines({ db, agent: agentdRoutines({ db, agent, workspaceId, logger }), workspaceId, now, logger });
const requests = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    path: String(url).replace(agent.baseUrl, ''),
    body: JSON.parse(String(init?.body)) as Record<string, unknown>,
  }));
const stored = () => store.routines[0];

beforeEach(() => {
  vi.resetAllMocks();
  site.read.mockResolvedValue(null);
  login.needed = false;
  login.none = false;
  login.health = null;
  company.allowedEmails = undefined;
  Object.assign(store, { routines: [], sessions: [], minted: 0, afterClaim: null });
  fetchMock.mockImplementation(async () => Response.json({}, { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const NOT_STARTED = /^Madison could not start this run\. .+ \(Error ID: [A-Z0-9]{8}\)$/;

describe('runDueRoutines', () => {
  it('opens the chat with the callback app when the endpoint has one, so its events write back to that app', async () => {
    store.routines = [routine()];
    await runDueRoutines({
      db,
      agent: agentdRoutines({ db, agent: { ...agent, callbackApp: 'madison' }, workspaceId: 'zernio', logger }),
      workspaceId: 'zernio',
      now: NOW,
      logger,
    });
    expect(requests()[0]).toEqual({
      path: '/sessions',
      body: { id: '65f000000000000000000000', userEmail: 'mia@example.com', permissionMode: 'default', app: 'madison' },
    });
  });
  it('lets a run open the company website, and goes on when that is not read', async () => {
    store.routines = [routine()];
    site.read.mockResolvedValue('https://example.com/');
    await run();
    expect(requests()[1].body.text).toContain('Sites whose pages this run may open: example.com. ');
    store.routines = [routine()];
    site.read.mockRejectedValue(new Error('connection lost'));
    await run();
    expect(requests()[3].body.text).toContain('Sites whose pages this run may open: none. ');
    expect(stored().lastError).toBeNull();
  });
  it('opens a new chat for a due routine, owned by its author, and moves its next run to tomorrow', async () => {
    store.routines = [routine()];
    await run();
    const [opened, message] = requests();
    expect(opened).toEqual({
      path: '/sessions',
      body: { id: '65f000000000000000000000', userEmail: 'mia@example.com', permissionMode: 'default' },
    });
    expect(message.path).toBe('/sessions/65f000000000000000000000/messages');
    expect(message.body.text).toBe(
      'Report CPA\n\nNobody is watching this run: do not ask questions, state any assumption you make, and finish with a short summary.\nSites whose pages this run may open: none. If you need a page of another site, leave it out, and say in the summary which one. Staff add a site with its whole address (https://…) in the text of the routine.',
    );
    expect(store.sessions[0]).toMatchObject({
      workspaceId: 'zernio',
      title: 'Weekly CPA · 30 Oct',
      routineId: ROUTINE_ID,
      userEmail: 'mia@example.com',
    });
    expect(stored()).toMatchObject({
      nextRunAt: new Date('2026-10-31T07:00:00Z'),
      lastRunAt: NOW,
      lastSessionId: '65f000000000000000000000',
      lastError: null,
      runCount: 1,
    });
  });
  it('runs only the routines of the workspace it is given', async () => {
    store.routines = [routine({ workspaceId: 'other-workspace' })];
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    await run(NOW, 'other-workspace');
    expect(store.sessions[0]).toMatchObject({ workspaceId: 'other-workspace' });
    expect(stored()).toMatchObject({ runCount: 1 });
  });
  it('leaves every due routine due while the agent service needs a Claude login, and runs each once after the login', async () => {
    store.routines = [routine(), routine({ id: '65f0000000000000000000d2' })];
    const before = store.routines.map((one) => ({ ...one }));
    login.needed = true;
    await run();
    await run(new Date(NOW.getTime() + 60_000));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.sessions).toHaveLength(0);
    expect(store.routines).toEqual(before);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/needs its login/), { workspaceId: 'zernio', due: 2 });
    login.needed = false;
    await run();
    await run();
    expect(store.routines.map((one) => one.runCount)).toEqual([1, 1]);
    expect(store.sessions).toHaveLength(2);
  });
  it('claims nothing while Madison never had a model, says so once and with no warning, and runs each routine once after it', async () => {
    store.routines = [routine(), routine({ id: '65f0000000000000000000d2' })];
    const due = store.routines.map((one) => one.nextRunAt);
    login.none = true;
    await run();
    await run(new Date(NOW.getTime() + 60_000));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.sessions).toHaveLength(0);
    expect(store.routines.map((one) => [one.enabled, one.runCount, one.lastError])).toEqual([
      [true, 0, ROUTINE_WAITS.noModel],
      [true, 0, ROUTINE_WAITS.noModel],
    ]);
    expect(store.routines.map((one) => one.nextRunAt)).toEqual(due);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledTimes(2);
    login.none = false;
    await run();
    await run();
    expect(store.routines.map((one) => [one.runCount, one.lastError])).toEqual([
      [1, null],
      [1, null],
    ]);
  });
  describe('when the model depends on the chat', () => {
    const asked: Array<string | null> = [];
    /** No model for a new chat, a model for the chat THREAD_ID, as after the workspace chose another provider. */
    const byChat = (over: Partial<RoutineAgent> = {}): RoutineAgent => ({
      ...agentdRoutines({ db, agent, workspaceId: 'zernio', logger }),
      hasNoModel: async (chat) => {
        const id = await chat();
        asked.push(id);
        return id !== THREAD_ID;
      },
      ...over,
    });
    const runWith = (one: RoutineAgent) => runDueRoutines({ db, agent: one, workspaceId: 'zernio', now: NOW, logger });
    beforeEach(() => {
      asked.length = 0;
    });

    it('asks for the chat that the run writes in: one that is gone, or of another person, counts as a new one', async () => {
      const inThread = { thread: 'same' as const, threadSessionId: THREAD_ID };
      store.sessions = [session(THREAD_ID, 'idle')];
      store.routines = [routine(inThread)];
      await runWith(byChat());
      expect(asked).toEqual([THREAD_ID]);
      expect(stored()).toMatchObject({ runCount: 1, lastError: null });
      const held: Array<[Partial<MadisonChatRoutineRow>, Partial<MadisonChatSessionRow>]> = [
        [{ thread: 'new', lastSessionId: THREAD_ID }, {}],
        [{ ...inThread, userEmail: 'ana@example.com' }, {}],
        [inThread, { status: 'closed' }],
        [inThread, { deletedAt: NOW }],
      ];
      for (const [change, chat] of held) {
        store.sessions = [{ ...session(THREAD_ID, 'idle'), ...chat }];
        store.routines = [routine(change)];
        await runWith(byChat());
        expect(asked.at(-1)).toBeNull();
        expect(stored()).toMatchObject({ runCount: 0, lastError: ROUTINE_WAITS.noModel, nextRunAt: new Date('2026-10-30T07:00:00Z') });
      }
    });

    it('goes on when nobody can say it, and leaves the routine due when the agent stopped answering at that question', async () => {
      const fails = async () => Promise.reject(new Error('no answer'));
      store.routines = [routine()];
      await runWith(byChat({ hasNoModel: fails }));
      expect(stored()).toMatchObject({ runCount: 1 });
      store.routines = [routine()];
      let silent = false;
      await runWith(
        byChat({
          hasNoModel: async () => {
            silent = true;
            return fails();
          },
          mayGoOn: () => !silent,
        }),
      );
      expect(stored()).toEqual(routine());
    });
  });
  it('on a Codex install, holds the routines with no Codex key and no login, whatever the Claude login, and runs them with a key', async () => {
    store.routines = [routine()];
    const codex = (codexLogin: string, openai: boolean) => ({
      ok: true,
      login: { state: 'needed', setup: 'docker', kind: null, setting: null },
      provider: { running: 'codex', keysInSettings: { openai } },
      codexLogin,
    });
    login.health = codex('none', false);
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.sessions).toHaveLength(0);
    login.health = { ...codex('none', false), login: { state: 'ok', setup: 'docker', kind: null, setting: null } };
    await run();
    expect(store.sessions).toHaveLength(0);
    login.health = codex('none', true);
    await run();
    expect(store.sessions).toHaveLength(1);
  });
  it('on a Gemini install, holds the routines with no Gemini key, and runs them with one, with no Claude login', async () => {
    store.routines = [routine()];
    const gemini = (geminiKey: string | null) => ({
      ok: true,
      login: { state: 'needed', setup: 'docker', kind: null, setting: null },
      provider: { running: 'gemini' },
      geminiKey,
    });
    login.health = gemini(null);
    await run();
    expect(store.sessions).toHaveLength(0);
    login.health = gemini('app');
    await run();
    expect(store.sessions).toHaveLength(1);
  });
  it('leaves a routine that is not due, or paused, alone', async () => {
    store.routines = [
      routine({ nextRunAt: new Date('2026-10-30T08:00:00Z') }),
      routine({ id: '65f0000000000000000000d2', enabled: false }),
    ];
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('never runs a routine in Deleted', async () => {
    store.routines = [routine({ deletedAt: new Date('2026-10-29T07:00:00Z') })];
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.sessions).toHaveLength(0);
  });
  it('does not start a run when staff delete the routine just after the claim', async () => {
    const deleted = new Date('2026-10-30T07:07:01Z');
    store.routines = [routine()];
    store.afterClaim = () => Object.assign(store.routines[0], { deletedAt: deleted, enabled: false, nextRunAt: null });
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.sessions).toHaveLength(0);
    expect(stored()).toMatchObject({ deletedAt: deleted, enabled: false, nextRunAt: null, lastError: null, runCount: 0 });
  });
  it('does not start a run when the routine is deleted and restored (so paused) just after the claim', async () => {
    store.routines = [routine()];
    store.afterClaim = () => Object.assign(store.routines[0], { enabled: false, nextRunAt: null });
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.sessions).toHaveLength(0);
    expect(stored()).toMatchObject({ enabled: false, lastError: 'the routine was deleted or paused before its run started', runCount: 0 });
  });
  it('records nothing, and schedules nothing, when the routine is deleted while its run is sent', async () => {
    const deleted = new Date('2026-10-30T07:07:30Z');
    store.routines = [routine()];
    fetchMock.mockImplementation(async (url) => {
      if (String(url).endsWith('/messages')) Object.assign(store.routines[0], { deletedAt: deleted, enabled: false, nextRunAt: null });
      return Response.json({}, { status: 200 });
    });
    await run();
    expect(requests().map((one) => one.path)).toEqual(['/sessions', '/sessions/65f000000000000000000000/messages']);
    expect(stored()).toMatchObject({ deletedAt: deleted, enabled: false, nextRunAt: null, lastRunAt: null, runCount: 0 });
  });
  it('leaves the routine of another person as it is, when they took it over while a run in the name of the one before ends', async () => {
    store.routines = [routine()];
    fetchMock.mockImplementation(async (url) => {
      // Their change keeps the schedule, so the next run is the same one.
      if (String(url).endsWith('/messages')) {
        Object.assign(store.routines[0], { userEmail: 'new@example.com', lastError: null });
        return Response.json({ error: { message: 'no' } }, { status: 500 });
      }
      return Response.json({}, { status: 200 });
    });
    await run();
    expect(stored()).toMatchObject({ userEmail: 'new@example.com', enabled: true, lastError: null });
    expect(stored()?.lastSessionId).toBe('65f000000000000000000000');
  });
  it('runs a routine once when two crons overlap', async () => {
    store.routines = [routine()];
    await Promise.all([run(), run()]);
    expect(requests().filter((one) => one.path === '/sessions')).toHaveLength(1);
  });
  it('holds a run back an hour while the previous one is still working', async () => {
    store.routines = [routine({ lastSessionId: THREAD_ID })];
    store.sessions = [session(THREAD_ID, 'running')];
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(stored()).toMatchObject({ lastError: 'previous run still running', nextRunAt: new Date('2026-10-30T08:07:00Z') });
  });
  it('deletes the chat it opened and records why when madison-agentd refuses', async () => {
    store.routines = [routine()];
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    await run();
    expect(store.sessions).toEqual([]);
    expect(stored()).toMatchObject({
      lastError: expect.stringMatching(NOT_STARTED),
      lastSessionId: null,
      nextRunAt: new Date('2026-10-31T07:00:00Z'),
    });
  });
  it('keeps the chat madison-agentd opened when the first message fails, and records it with the error', async () => {
    store.routines = [routine()];
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 200 })).mockResolvedValueOnce(Response.json({}, { status: 503 }));
    await run();
    expect(store.sessions.map((one) => one.id)).toEqual(['65f000000000000000000000']);
    expect(stored()).toMatchObject({
      lastError: expect.stringMatching(
        /^Madison got no clear answer when this run started\. Look for its chat first.+ \(Error ID: [A-Z0-9]{8}\)$/,
      ),
      lastSessionId: '65f000000000000000000000',
      lastRunAt: null,
      runCount: 0,
      nextRunAt: new Date('2026-10-31T07:00:00Z'),
    });
  });
  it('tries again in 5 minutes while the model of the chat starts: nothing was sent', async () => {
    store.routines = [routine()];
    fetchMock
      .mockResolvedValueOnce(Response.json({}, { status: 200 }))
      .mockResolvedValueOnce(Response.json({ error: { code: 'starting', message: 'Gemini is starting.' } }, { status: 503 }));
    await run();
    expect(store.sessions).toEqual([]);
    expect(stored()).toMatchObject({
      lastError: 'Madison was restarting; she tries again in 5 minutes',
      nextRunAt: new Date('2026-10-30T07:12:00Z'),
      runCount: 0,
      lastRunAt: null,
    });
  });
  it('does not send again soon after another 503: the message can be stored already', async () => {
    store.routines = [routine()];
    fetchMock
      .mockResolvedValueOnce(Response.json({}, { status: 200 }))
      .mockResolvedValueOnce(Response.json({ error: { code: 'busy', message: 'The disk is full.' } }, { status: 503 }));
    await run();
    expect(store.sessions).toHaveLength(1);
    expect(stored()).toMatchObject({
      lastError: expect.stringMatching(/^Madison got no clear answer/),
      nextRunAt: new Date('2026-10-31T07:00:00Z'),
    });
  });
  it('claims a one-off for an hour, so a run that dies before it is recorded comes round again', async () => {
    const at = '2026-10-30T07:00:00.000Z';
    store.routines = [
      routine({ kind: 'followup', thread: 'same', threadSessionId: THREAD_ID, schedule: { at, timeZone: 'UTC' }, nextRunAt: new Date(at) }),
    ];
    store.sessions = [session(THREAD_ID, 'idle')];
    findSessionFails.once = true;
    await run();
    expect(stored()).toMatchObject({
      enabled: true,
      nextRunAt: new Date('2026-10-30T08:07:00Z'),
      lastError: expect.stringMatching(NOT_STARTED),
    });
    await run(new Date('2026-10-30T08:07:00Z'));
    expect(requests().map((one) => one.path)).toEqual([`/sessions/${THREAD_ID}/messages`]);
    expect(stored()).toMatchObject({ enabled: false, nextRunAt: null, lastError: null });
  });
  it('keeps a one-off on when its message got no answer, and says that she looks again by herself', async () => {
    const at = '2026-10-30T07:00:00.000Z';
    store.routines = [
      routine({ kind: 'followup', thread: 'same', threadSessionId: THREAD_ID, schedule: { at, timeZone: 'UTC' }, nextRunAt: new Date(at) }),
    ];
    store.sessions = [session(THREAD_ID, 'idle')];
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    await run();
    expect(stored()).toMatchObject({
      enabled: true,
      nextRunAt: new Date('2026-10-30T08:07:00Z'),
      lastError: expect.stringMatching(/She looks again in an hour.+ \(Error ID: [A-Z0-9]{8}\)$/),
    });
  });
  it('posts a same-thread routine into its chat as a numbered check', async () => {
    store.routines = [routine({ thread: 'same', threadSessionId: THREAD_ID, runCount: 2 })];
    store.sessions = [session(THREAD_ID, 'idle')];
    await run();
    expect(requests().map((one) => one.path)).toEqual([`/sessions/${THREAD_ID}/messages`]);
    expect(String(requests()[0].body.text)).toMatch(/^⏱ Scheduled check 3, Fri 30 Oct\n/);
    expect(stored()).toMatchObject({ threadSessionId: THREAD_ID, lastSessionId: THREAD_ID, runCount: 3 });
  });
  it("opens a new chat when the thread is another person's, and stays in it; a follow-up keeps its chat", async () => {
    store.routines = [routine({ thread: 'same', threadSessionId: THREAD_ID, userEmail: 'leo@example.com' })];
    store.sessions = [session(THREAD_ID, 'running')];
    await run();
    const opened = store.sessions.find(({ id }) => id !== THREAD_ID)!;
    expect(opened.userEmail).toBe('leo@example.com');
    expect(store.routines[0]).toMatchObject({ threadSessionId: opened.id, lastError: null });
    expect(requests().some(({ path }) => path.includes(THREAD_ID))).toBe(false);

    const at = '2026-10-30T07:00:00Z';
    const followup = { kind: 'followup' as const, thread: 'same' as const, threadSessionId: THREAD_ID, schedule: { at, timeZone: 'UTC' } };
    store.routines = [routine({ ...followup, nextRunAt: new Date(at), userEmail: 'leo@example.com' })];
    store.sessions = [session(THREAD_ID, 'idle')];
    await run();
    expect(store.sessions.map(({ id }) => id)).toEqual([THREAD_ID]);
    expect(store.routines[0]).toMatchObject({ lastSessionId: THREAD_ID, lastError: null });
  });
  it('starts a new thread for a same-thread routine whose chat was closed, and rebinds to it', async () => {
    store.routines = [routine({ thread: 'same', threadSessionId: THREAD_ID, runCount: 2 })];
    store.sessions = [session(THREAD_ID, 'closed')];
    await run();
    expect(requests().map((one) => one.path)).toEqual(['/sessions', '/sessions/65f000000000000000000000/messages']);
    expect(stored()).toMatchObject({ threadSessionId: '65f000000000000000000000', runCount: 3 });
  });
  it('skips a thread still running or waiting on a question, and retries next hour', async () => {
    for (const status of ['running', 'waiting'] as const) {
      store.routines = [routine({ thread: 'same', threadSessionId: THREAD_ID })];
      store.sessions = [session(THREAD_ID, status)];
      await run();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(stored()).toMatchObject({ lastError: 'previous run still running', nextRunAt: new Date('2026-10-30T08:07:00Z') });
    }
  });
  it('runs a follow-up once into its chat, then turns it off', async () => {
    const at = '2026-10-30T07:00:00.000Z';
    store.routines = [
      routine({
        kind: 'followup',
        thread: 'same',
        threadSessionId: THREAD_ID,
        schedule: { at, timeZone: 'Europe/Madrid' },
        nextRunAt: new Date(at),
      }),
    ];
    store.sessions = [session(THREAD_ID, 'idle')];
    await run();
    await run(new Date('2026-10-30T08:07:00Z'));
    expect(requests().map((one) => one.path)).toEqual([`/sessions/${THREAD_ID}/messages`]);
    expect(String(requests()[0].body.text)).toMatch(/^⏱ Follow-up, Fri 30 Oct\n/);
    expect(stored()).toMatchObject({ enabled: false, nextRunAt: null, lastError: null });
  });
  it('turns off a follow-up whose chat was deleted, saying why', async () => {
    store.routines = [
      routine({
        kind: 'followup',
        thread: 'same',
        threadSessionId: THREAD_ID,
        schedule: { at: '2026-10-30T07:00:00.000Z', timeZone: 'UTC' },
      }),
    ];
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(stored()).toMatchObject({ enabled: false, lastError: 'the conversation was deleted or closed' });
  });
  describe('a chat in Deleted', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const deleted = (id: string, daysAgo: number) => ({ ...session(id, 'closed'), deletedAt: new Date(NOW.getTime() - daysAgo * DAY) });
    const followup = () =>
      routine({
        kind: 'followup',
        thread: 'same',
        threadSessionId: THREAD_ID,
        schedule: { at: '2026-10-30T07:00:00.000Z', timeZone: 'UTC' },
      });
    it('holds a follow-up while its chat can be restored, then runs it into the restored chat', async () => {
      store.routines = [followup()];
      store.sessions = [deleted(THREAD_ID, 2)];
      await run();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(stored()).toMatchObject({
        enabled: true,
        threadSessionId: THREAD_ID,
        nextRunAt: new Date('2026-10-30T08:07:00Z'),
        lastError: 'the conversation is in Deleted; the routine runs again once it is restored',
      });
      // Restored: the next try posts into the same chat.
      store.sessions = [session(THREAD_ID, 'idle')];
      await run(new Date('2026-10-30T08:07:00Z'));
      expect(requests().map((one) => one.path)).toEqual([`/sessions/${THREAD_ID}/messages`]);
      expect(stored()).toMatchObject({ enabled: false, lastError: null });
    });
    it('keeps a same-thread routine on its chat while the chat is in Deleted: no new chat, tried again in an hour', async () => {
      store.routines = [routine({ thread: 'same', threadSessionId: THREAD_ID, runCount: 2 })];
      store.sessions = [deleted(THREAD_ID, 29)];
      await run();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(stored()).toMatchObject({ threadSessionId: THREAD_ID, runCount: 2, nextRunAt: new Date('2026-10-30T08:07:00Z') });
    });
    it('treats a chat past its 30 days as gone: the follow-up stops, a same-thread routine starts a new chat', async () => {
      store.routines = [followup()];
      store.sessions = [deleted(THREAD_ID, 31)];
      await run();
      expect(stored()).toMatchObject({ enabled: false, lastError: 'the conversation was deleted or closed' });
      store.routines = [routine({ thread: 'same', threadSessionId: THREAD_ID })];
      await run();
      expect(requests().map((one) => one.path)).toEqual(['/sessions', '/sessions/65f000000000000000000000/messages']);
      expect(stored()).toMatchObject({ threadSessionId: '65f000000000000000000000' });
    });
    it('does not hold a new-chat routine whose last chat is in Deleted', async () => {
      store.routines = [routine({ lastSessionId: THREAD_ID })];
      store.sessions = [deleted(THREAD_ID, 2)];
      await run();
      expect(requests().map((one) => one.path)).toEqual(['/sessions', '/sessions/65f000000000000000000000/messages']);
    });
  });
});

describe('a self-hosted Madison that several people use', () => {
  const runsFor = async (userEmail: string, allowedEmails: string[] | undefined) => {
    company.allowedEmails = allowedEmails;
    store.routines = [routine({ userEmail })];
    await run();
    return requests().some((one) => one.path.endsWith('/messages'));
  };

  it('runs the routine of a person on the list, by address or by domain', async () => {
    expect(await runsFor('mia@example.com', ['mia@example.com'])).toBe(true);
    fetchMock.mockClear();
    expect(await runsFor('Mia@example.com', ['@example.com'])).toBe(true);
  });

  it('runs the routine of the one local owner, with a list or without', async () => {
    expect(await runsFor('local-owner', ['ana@example.com'])).toBe(true);
    fetchMock.mockClear();
    expect(await runsFor('local-owner', undefined)).toBe(true);
  });

  it('runs every routine when there is no list', async () => {
    expect(await runsFor('mia@example.com', undefined)).toBe(true);
  });

  it('turns off the routine of a person who is off the list, keeps it, and says how to take it over', async () => {
    expect(await runsFor('mia@example.com', ['ana@example.com'])).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.sessions).toEqual([]);
    expect(stored()).toMatchObject({ prompt: 'Report CPA', schedule: daily, deletedAt: null, enabled: false, nextRunAt: null });
    expect(stored().lastError).toBe(
      'the person who made this routine has left; change its prompt or schedule and turn it on, and it runs in your name',
    );
  });

  it('turns off a follow-up of that person, and its chat still shows it', async () => {
    company.allowedEmails = ['ana@example.com'];
    store.sessions = [session(THREAD_ID, 'idle')];
    store.routines = [routine({ kind: 'followup', thread: 'same', threadSessionId: THREAD_ID })];
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(FOLLOWUP_MISSED).toContain(stored().lastError);
    expect(stored().enabled).toBe(false);
  });
});

describe('an agent that cannot take the run now, as the workspace object in the cloud', () => {
  const busy = (over: Partial<RoutineAgent> = {}): RoutineAgent => ({
    ready: async () => true,
    statusOf: async (chat) => chat.status,
    open: async () => undefined,
    send: async () => ({ wait: 'busy now', retryMs: 300_000 }),
    ...over,
  });
  const runWith = (one: RoutineAgent) => runDueRoutines({ db, agent: one, workspaceId: 'zernio', now: NOW, logger });
  const soon = new Date(NOW.getTime() + 300_000);

  it('leaves no empty chat, says why, and tries again soon; the run is not counted', async () => {
    store.routines = [routine()];
    await runWith(busy());
    expect(store.sessions).toEqual([]);
    expect(stored()).toMatchObject({ lastError: 'busy now', nextRunAt: soon, runCount: 0, lastRunAt: null, lastSessionId: null });
  });

  it('keeps the chat of a routine that goes on in one chat', async () => {
    store.routines = [routine({ thread: 'same', threadSessionId: THREAD_ID })];
    store.sessions = [session(THREAD_ID, 'idle')];
    await runWith(busy());
    expect(store.sessions).toHaveLength(1);
    expect(stored()).toMatchObject({ lastError: 'busy now', nextRunAt: soon, threadSessionId: THREAD_ID });
  });

  it('keeps a one-off that waits, and ends it after it ran', async () => {
    store.routines = [routine({ schedule: { at: NOW.toISOString() } as never })];
    await runWith(busy());
    expect(stored()).toMatchObject({ enabled: true, nextRunAt: soon });
    stored().nextRunAt = NOW;
    await runWith(busy({ send: async () => null }));
    expect(stored()).toMatchObject({ enabled: false, nextRunAt: null, runCount: 1 });
  });

  it('asks the agent, not the database, whether the last run still goes on', async () => {
    store.routines = [routine({ thread: 'same', threadSessionId: THREAD_ID })];
    store.sessions = [session(THREAD_ID, 'idle')];
    const send = vi.fn(async () => null);
    await runWith(busy({ statusOf: async () => 'waiting', send }));
    expect(send).not.toHaveBeenCalled();
    expect(stored().lastError).toBe('previous run still running');
  });

  const many = (count: number, over: (index: number) => Partial<MadisonChatRoutineRow> = () => ({})) =>
    Array.from({ length: count }, (_one, index) =>
      routine({
        id: `65f00000000000000000${String(index).padStart(4, '0')}`,
        schedule: { at: NOW.toISOString() } as never,
        ...over(index),
      }),
    );

  it('runs every due routine, page after page', async () => {
    store.routines = many(25);
    const send = vi.fn(async () => null);
    expect(await runWith(busy({ send }))).toBeNull();
    expect(send).toHaveBeenCalledTimes(25);
  });

  it('runs one page when it is asked to, and says where to go on', async () => {
    store.routines = many(25);
    const send = vi.fn(async () => null);
    const page = (after?: DueChatRoutineCursor) =>
      runDueRoutines({ db, agent: busy({ send }), workspaceId: 'zernio', now: NOW, logger, after, onePage: true });
    const first = await page();
    expect([send.mock.calls.length, first?.id]).toEqual([10, store.routines[9]!.id]);
    const second = await page(first!);
    expect([send.mock.calls.length, second?.id]).toEqual([20, store.routines[19]!.id]);
    expect(await page(second!)).toBeNull();
    expect(send).toHaveBeenCalledTimes(25);
  });

  it('says where to go on when the time is over in the middle of a page', async () => {
    store.routines = many(5);
    const send = vi.fn(async () => null);
    const next = await runWith(busy({ send, mayGoOn: () => send.mock.calls.length < 3 }));
    expect([send.mock.calls.length, next?.id]).toEqual([3, store.routines[2]!.id]);
  });

  it('goes on after a routine whose schedule cannot be read, which is not due any more', async () => {
    const broken = { every: 'day', hour: 8, timeZone: 'Not/AZone' } as never;
    store.routines = many(3, (index) => (index === 0 ? { schedule: broken } : {}));
    const send = vi.fn(async () => null);
    await runWith(busy({ send }));
    expect(send.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(store.routines.slice(1).map(({ runCount }) => runCount)).toEqual([1, 1]);
    expect(stored().nextRunAt!.getTime()).toBeGreaterThan(NOW.getTime());
  });

  it('tries a follow-up for a day, then turns it off and says so', async () => {
    const HOUR = 3_600_000;
    const send = vi.fn(async () => ({ wait: 'busy now', retryMs: HOUR }));
    const agent = busy({ send, lateAfterMs: HOUR, giveUpAfterMs: 24 * HOUR });
    const followup = (hours: number) =>
      routine({
        kind: 'followup',
        thread: 'same',
        threadSessionId: THREAD_ID,
        schedule: { at: new Date(NOW.getTime() - hours * HOUR).toISOString(), timeZone: 'UTC' },
        nextRunAt: NOW,
      });
    store.sessions = [session(THREAD_ID, 'idle')];
    store.routines = [followup(24)];
    await runWith(agent);
    expect(stored()).toMatchObject({ enabled: true, lastError: 'busy now' });
    store.routines = [followup(25)];
    await runWith(agent);
    expect(send).toHaveBeenCalledOnce();
    expect(stored()).toMatchObject({ enabled: false, nextRunAt: null, lastError: 'it did not run at its time' });
  });

  describe('with a limit for late runs', () => {
    const HOUR = 3_600_000;
    const late = new Date(NOW.getTime() - 26 * HOUR);
    const cloud = (over: Partial<RoutineAgent> = {}) => busy({ send: vi.fn(async () => null), lateAfterMs: HOUR, ...over });

    it('does not start a late follow-up: it is off, and says that it did not run', async () => {
      const agent = cloud();
      const schedule = { at: late.toISOString(), timeZone: 'UTC' } as never;
      store.routines = [routine({ kind: 'followup', thread: 'same', threadSessionId: THREAD_ID, schedule, nextRunAt: late })];
      store.sessions = [session(THREAD_ID, 'idle')];
      await runWith(agent);
      await runWith(agent);
      expect(agent.send).not.toHaveBeenCalled();
      expect(stored()).toMatchObject({ enabled: false, nextRunAt: null, lastRunAt: null, lastError: 'it did not run at its time' });
    });

    it('leaves out the late run of a repeating routine, and runs it at its next time', async () => {
      const agent = cloud();
      store.routines = [routine({ nextRunAt: late })];
      await runWith(agent);
      expect(agent.send).not.toHaveBeenCalled();
      const next = new Date('2026-10-31T07:00:00Z');
      expect(stored()).toMatchObject({ enabled: true, nextRunAt: next, lastError: 'it did not run at its time' });
      await runDueRoutines({ db, agent, workspaceId: 'zernio', now: next, logger });
      expect(agent.send).toHaveBeenCalledOnce();
      expect(stored()).toMatchObject({ lastError: null, runCount: 1 });
    });

    it('starts a run that is late by less, and every late run without a limit', async () => {
      const agent = cloud();
      store.routines = [routine({ nextRunAt: new Date(NOW.getTime() - HOUR) })];
      await runWith(agent);
      expect(agent.send).toHaveBeenCalledOnce();
      store.routines = [routine({ nextRunAt: late })];
      await runWith({ ...agent, lateAfterMs: undefined });
      expect(agent.send).toHaveBeenCalledTimes(2);
    });
  });

  it('tries a run that could not start again in 5 minutes, then each hour, and never later than its next time', async () => {
    const statusOf = async () => Promise.reject(new Error('the object did not answer'));
    const agent = busy({ statusOf, send: vi.fn(async () => null), retryFirstMs: 300_000 });
    store.routines = [routine({ lastSessionId: THREAD_ID })];
    store.sessions = [session(THREAD_ID, 'idle')];
    await runWith(agent);
    expect(stored()).toMatchObject({ nextRunAt: soon, lastError: expect.stringContaining('She tries again soon.') });
    stored().nextRunAt = NOW;
    await runWith(agent);
    expect(stored().nextRunAt).toEqual(new Date(NOW.getTime() + 3_600_000));
    // Its next time, 07:10 UTC, comes before that.
    store.routines = [routine({ lastSessionId: THREAD_ID, lastError: 'before', schedule: { ...daily, minute: 10 } })];
    await runWith(agent);
    expect(stored().nextRunAt).toEqual(new Date('2026-10-30T07:10:00Z'));
    store.routines = [routine({ lastSessionId: THREAD_ID })];
    await runWith({ ...agent, retryFirstMs: undefined });
    expect(stored().nextRunAt).toEqual(new Date('2026-10-31T07:00:00Z'));
  });

  it("keeps a person's change that came while the run waited for the agent", async () => {
    store.sessions = [session(THREAD_ID, 'idle')];
    for (const change of [{ schedule: null, nextRunAt: null }, { nextRunAt: new Date('2026-10-30T18:00:00Z') }]) {
      store.routines = [routine({ lastSessionId: THREAD_ID })];
      const statusOf = async () => {
        Object.assign(stored(), change);
        throw new Error('the object did not answer');
      };
      await runWith(busy({ statusOf, retryFirstMs: 300_000 }));
      expect(stored()).toMatchObject({ ...change, enabled: true, lastError: expect.stringContaining('could not start') });
    }
  });

  it('turns off the routine of a person who left, and sends nothing', async () => {
    const send = vi.fn(async () => null);
    store.routines = [routine()];
    await runWith(busy({ send, makerNow: async (email) => (email === 'mia@example.com' ? 'gone' : 'may-chat') }));
    expect(send).not.toHaveBeenCalled();
    expect(store.sessions).toEqual([]);
    expect(stored()).toMatchObject({ enabled: false, nextRunAt: null, lastError: expect.stringContaining('runs in your name') });
  });

  it('turns off the routine and the follow-up of a person who may only view now, and sends nothing', async () => {
    const send = vi.fn(async () => null);
    const followup = {
      kind: 'followup' as const,
      threadSessionId: THREAD_ID,
      schedule: { at: NOW.toISOString(), timeZone: 'UTC' } as never,
    };
    for (const [one, reason] of [
      [routine(), ROUTINE_WAITS.makerViews],
      [routine(followup), ROUTINE_WAITS.makerViewsOnce],
    ] as const) {
      store.routines = [one];
      await runWith(busy({ send, makerNow: async () => 'views' }));
      expect(stored()).toMatchObject({ enabled: false, nextRunAt: null, lastError: reason });
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('gives a one-off the same message id at each try, and each run of a repeating routine its own', async () => {
    const ids = async (one: MadisonChatRoutineRow) => {
      const seen: string[] = [];
      const send: RoutineAgent['send'] = async ({ messageId }) => {
        seen.push(messageId);
        throw new Error('no answer');
      };
      for (let i = 0; i < 2; i++) {
        store.routines = [{ ...one }];
        store.sessions = [session(THREAD_ID, 'idle')];
        await runWith(busy({ send }));
      }
      return seen;
    };
    const followup = routine({
      kind: 'followup',
      threadSessionId: THREAD_ID,
      schedule: { at: '2026-10-30T07:00:00Z', timeZone: 'UTC' } as never,
    });
    const [first, second] = await ids(followup);
    expect(first).toMatch(/^[a-f0-9]{24}$/);
    expect(second).toBe(first);
    expect(new Set(await ids(routine())).size).toBe(2);
  });

  it('leaves the other routines due when no more may start now', async () => {
    let left = 1;
    store.routines = [routine(), routine({ id: '65f0000000000000000000d2' })];
    await runWith(busy({ send: async () => null, mayGoOn: () => left-- > 0 }));
    expect(store.routines.map(({ runCount }) => runCount)).toEqual([1, 0]);
    expect(store.routines[1]!.nextRunAt!.getTime()).toBeLessThan(NOW.getTime());
  });
});
