import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  findChatSession: vi.fn(),
  storeChatEvents: vi.fn(),
  insertChatSession: vi.fn(),
  countNewChatSessions: vi.fn(),
  readLimits: vi.fn(),
  deleteChatSession: vi.fn(),
  updateChatSession: vi.fn(),
  createAgentSession: vi.fn(),
  sendAgentMessage: vi.fn(),
  rewindAgentSession: vi.fn(),
  closeAgentSession: vi.fn(),
  stopWaiting: vi.fn(),
  markChatSessionDeleted: vi.fn(),
  reopenAgentSession: vi.fn(),
  purgeAgentSession: vi.fn(),
  restoreChatSession: vi.fn(),
  purgeChatSession: vi.fn(),
  listExpiredDeletedChatIds: vi.fn(),
  findChatRoutine: vi.fn(),
  claimChatRoutine: vi.fn(),
  updateChatRoutine: vi.fn(),
  insertChatRoutine: vi.fn(),
  upsertChatReport: vi.fn(),
  requireModel: vi.fn(),
  pageStaff: vi.fn(),
}));
vi.mock('../../limits/page-staff', () => ({ pageStaff: h.pageStaff }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ fake: true }) }));
vi.mock('../chat/confirm-together', () => ({ stopWaiting: h.stopWaiting }));
vi.mock('../chat/write-title', () => ({ writeChatTitle: vi.fn() }));
vi.mock('../../limits/pg', () => ({
  PgLimitsRepository: class {
    read = h.readLimits;
  },
}));
vi.mock('../repositories/chat.repository', () => ({
  findChatSession: h.findChatSession,
  findChatSessionForCallback: h.findChatSession,
  storeChatEvents: h.storeChatEvents,
  insertChatSession: h.insertChatSession,
  countNewChatSessions: h.countNewChatSessions,
  deleteChatSession: h.deleteChatSession,
  updateChatSession: h.updateChatSession,
  markChatSessionDeleted: h.markChatSessionDeleted,
  renameChatSession: vi.fn(),
  restoreChatSession: h.restoreChatSession,
  purgeChatSession: h.purgeChatSession,
  listExpiredDeletedChatIds: h.listExpiredDeletedChatIds,
}));
vi.mock('../repositories/chat-reports.repository', () => ({ upsertChatReport: h.upsertChatReport }));
vi.mock('../repositories/chat-routines.repository', () => ({
  findChatRoutine: h.findChatRoutine,
  claimChatRoutine: h.claimChatRoutine,
  updateChatRoutine: h.updateChatRoutine,
  insertChatRoutine: h.insertChatRoutine,
}));
vi.mock('../services/require-model', () => ({ requireModel: h.requireModel }));
vi.mock('../services/agent-client', () => ({
  createAgentSession: h.createAgentSession,
  sendAgentMessage: h.sendAgentMessage,
  rewindAgentSession: h.rewindAgentSession,
  closeAgentSession: h.closeAgentSession,
  reopenAgentSession: h.reopenAgentSession,
  purgeAgentSession: h.purgeAgentSession,
}));

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { createChatSession } from '../chat/create-session';
import { purgeChatSession, removeChatSession, restoreDeletedChatSession } from '../chat/edit-session';
import { purgeExpiredChats } from '../chat/purge-chats';
import { createChatFollowup } from '../chat/followups';
import { runChatRoutine } from '../chat/run-routine';
import { ingestAgentEvents } from '../chat/ingest-events';
import { projectSessionState } from '../chat/project-session-state';
import { rewindChatSession } from '../chat/rewind-session';
import { sendChatMessage } from '../chat/send-message';
import { writeChatTitle } from '../chat/write-title';
import { sniffImageType } from '../chat/sniff-image-type';

const NOW = new Date('2026-10-14T10:00:00Z');
const SESSION_ID = '65f0000000000000000000ab';
const OTHER_ID = '65f0000000000000000000cd';
const db = { fake: true };
const row = (overrides: object = {}) => ({
  id: SESSION_ID,
  workspaceId: 'zernio',
  sdkSessionId: null,
  userEmail: 'mia@example.com',
  title: null,
  status: 'idle',
  permissionMode: 'default',
  model: null,
  lastSeq: 2,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
const event = (seq: number, type: string, payload: Record<string, unknown>) => ({
  seq,
  sessionId: SESSION_ID,
  ts: NOW.toISOString(),
  type,
  payload,
});

beforeEach(() => {
  vi.resetAllMocks();
  h.findChatSession.mockResolvedValue(row());
  h.closeAgentSession.mockResolvedValue(undefined);
  h.reopenAgentSession.mockResolvedValue(undefined);
  h.purgeAgentSession.mockResolvedValue(undefined);
});

describe('projectSessionState', () => {
  it('keeps what the last event of each kind says, whatever order the batch arrives in', () => {
    expect(
      projectSessionState([
        event(4, 'session.status', { status: 'waiting' }),
        event(2, 'session.init', { sdkSessionId: 'sdk-1', model: 'claude-opus-5-5', permissionMode: 'plan', tools: [], mcpServers: [] }),
        event(3, 'session.status', { status: 'running' }),
        event(5, 'mode.changed', { permissionMode: 'default' }),
        event(6, 'assistant.message', { messageId: 'm', content: [] }),
      ]),
    ).toEqual({ sdkSessionId: 'sdk-1', model: 'claude-opus-5-5', permissionMode: 'default', status: 'waiting' });
  });
  it('projects nothing from a payload the table would reject', () => {
    expect(
      projectSessionState([event(1, 'session.init', { sessionId: 's', model: 'old' }), event(2, 'model.changed', { model: null })]),
    ).toMatchObject({
      model: null,
    });
    expect(projectSessionState([event(1, 'session.status', { status: 'exploded' }), event(2, 'mode.changed', {})])).toEqual({});
  });
});

describe('ingestAgentEvents', () => {
  it('answers null for a session the app does not have, storing nothing', async () => {
    h.findChatSession.mockResolvedValue(null);
    expect(await ingestAgentEvents({ sessionId: SESSION_ID, events: [event(1, 'session.status', { status: 'running' })] })).toBeNull();
    expect(h.storeChatEvents).not.toHaveBeenCalled();
  });
  it('answers null for a chat that is gone when its events are stored, so its backlog is dropped', async () => {
    h.storeChatEvents.mockResolvedValue(null);
    expect(await ingestAgentEvents({ sessionId: SESSION_ID, events: [event(3, 'session.status', { status: 'running' })] })).toBeNull();
  });
  it('stores the whole batch but lets only events past the ack change the session, so a resend cannot rewind its status', async () => {
    h.storeChatEvents.mockResolvedValue(3);
    const events = [event(2, 'session.status', { status: 'running' }), event(3, 'session.status', { status: 'idle' })];
    expect(await ingestAgentEvents({ sessionId: SESSION_ID, events })).toEqual({ ackSeq: 3 });
    expect(h.storeChatEvents).toHaveBeenCalledWith(db, { session: row(), events, state: { status: 'idle' } });
    await ingestAgentEvents({ sessionId: SESSION_ID, events: [events[0]] });
    expect(h.storeChatEvents).toHaveBeenLastCalledWith(db, { session: row(), events: [events[0]], state: {} });
  });
  it('still stores what arrives for a chat staff deleted', async () => {
    h.storeChatEvents.mockResolvedValue(3);
    await ingestAgentEvents({ sessionId: SESSION_ID, events: [] });
    expect(h.findChatSession).toHaveBeenCalledWith(db, { sessionId: SESSION_ID });
  });
  it('stores each valid session.report of the batch under the conversation owner, before the events are acked', async () => {
    h.storeChatEvents.mockResolvedValue(2);
    const report = {
      reportId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      revision: 2,
      title: 'Weekly report',
      blocks: [{ type: 'markdown', text: '## Spend' }],
    };
    await ingestAgentEvents({
      sessionId: SESSION_ID,
      events: [event(1, 'session.report', report), event(2, 'session.report', { ...report, reportId: 'not-hex' })],
    });
    expect(h.upsertChatReport).toHaveBeenCalledTimes(1);
    expect(h.upsertChatReport).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      sessionId: SESSION_ID,
      createdByEmail: 'mia@example.com',
      report,
    });
    expect(h.upsertChatReport.mock.invocationCallOrder[0]).toBeLessThan(h.storeChatEvents.mock.invocationCallOrder[0]);
  });
  it('acks nothing when a report fails to store, so the batch is resent', async () => {
    h.upsertChatReport.mockRejectedValue(new Error('db down'));
    const report = {
      reportId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      revision: 1,
      title: 'Weekly report',
      blocks: [{ type: 'markdown', text: 'Hi' }],
    };
    await expect(ingestAgentEvents({ sessionId: SESSION_ID, events: [event(1, 'session.report', report)] })).rejects.toThrow('db down');
    expect(h.storeChatEvents).not.toHaveBeenCalled();
  });
});

describe('with no model', () => {
  const none = new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'Madison needs a model first.' });
  it('stores no chat, sends no message, takes no chat back, and leaves a routine as it was', async () => {
    h.requireModel.mockRejectedValue(none);
    h.findChatSession.mockResolvedValue(row());
    h.findChatRoutine.mockResolvedValue({
      id: 'r',
      name: 'Weekly CPA',
      prompt: 'Report CPA',
      kind: 'routine',
      scope: null,
      schedule: null,
    });
    const by = { workspaceId: 'zernio', userEmail: 'mia@example.com' };
    await expect(createChatSession({ ...by, permissionMode: 'default' })).rejects.toBe(none);
    await expect(sendChatMessage({ ...by, sessionId: SESSION_ID, messageId: OTHER_ID, text: 'hi', images: [] })).rejects.toBe(none);
    expect(h.requireModel).toHaveBeenLastCalledWith({ workspaceId: 'zernio', sessionId: SESSION_ID });
    await expect(rewindChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, messageId: OTHER_ID })).rejects.toBe(none);
    await expect(runChatRoutine({ ...by, routineId: 'r' })).rejects.toBe(none);
    for (const write of [
      h.insertChatSession,
      h.createAgentSession,
      h.sendAgentMessage,
      h.rewindAgentSession,
      h.updateChatSession,
      h.updateChatRoutine,
    ])
      expect(write).not.toHaveBeenCalled();
    h.requireModel.mockResolvedValue(undefined);
  });
});

describe('createChatSession', () => {
  it('inserts the row before the service hears of the session and removes it when the service refuses', async () => {
    h.insertChatSession.mockResolvedValue(row());
    h.createAgentSession.mockResolvedValue({});
    expect(await createChatSession({ workspaceId: 'zernio', userEmail: 'mia@example.com', permissionMode: 'plan' })).toMatchObject({
      id: SESSION_ID,
      createdAt: NOW.toISOString(),
    });
    expect(h.insertChatSession.mock.invocationCallOrder[0]).toBeLessThan(h.createAgentSession.mock.invocationCallOrder[0]);
    expect(h.createAgentSession).toHaveBeenCalledWith({
      id: SESSION_ID,
      userEmail: 'mia@example.com',
      permissionMode: 'plan',
      model: undefined,
    });
    expect(h.insertChatSession).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      userEmail: 'mia@example.com',
      permissionMode: 'plan',
      model: null,
      title: null,
      routineId: null,
    });
    expect(h.deleteChatSession).not.toHaveBeenCalled();
    h.createAgentSession.mockRejectedValue(new Error('unreachable'));
    await expect(createChatSession({ workspaceId: 'zernio', userEmail: 'mia@example.com', permissionMode: 'default' })).rejects.toThrow(
      'unreachable',
    );
    expect(h.deleteChatSession).toHaveBeenCalledWith(db, { workspaceId: 'zernio', sessionId: SESSION_ID });
  });
  it('starts as many chats in a day as its messages in a hosted workspace, also of routines run by hand, and 300 at least', async () => {
    const start = (routine?: { id: string; name: string }) =>
      createChatSession({ workspaceId: 'acme', userEmail: 'mia@example.com', permissionMode: 'plan', routine });
    h.insertChatSession.mockRejectedValue(new Error('it goes on'));
    h.countNewChatSessions.mockResolvedValue(300);
    await expect(start()).rejects.toThrow('it goes on');
    vi.stubEnv('MADISON_MODE', 'cloud');
    try {
      await expect(start()).rejects.toThrow('it goes on');
      h.readLimits.mockResolvedValue({ overrides: { turnsPerDay: 5 } });
      await expect(start()).rejects.toMatchObject({ status: 429 });
      await expect(start({ id: 'r', name: 'Weekly CPA' })).rejects.toMatchObject({ status: 429 });
      h.readLimits.mockResolvedValue({ overrides: { turnsPerDay: 1000 } });
      h.pageStaff.mockClear();
      await expect(start()).rejects.toThrow('it goes on');
      expect(h.pageStaff).not.toHaveBeenCalled();
      h.countNewChatSessions.mockResolvedValue(1000);
      await expect(start()).rejects.toMatchObject({ status: 429, message: expect.any(String) });
      expect(h.pageStaff).toHaveBeenCalledWith('acme', { cap: 'newChatsPerDay', used: 1000, max: 1000 }, 'day', expect.any(Date));
      // The count is of the UTC day, so it starts again at its end.
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      await expect(start()).rejects.toThrow(
        `Your message did not run. Madison is paused for this workspace because of unusually high use. Our team was told. It starts again at ${tomorrow} 00:00 UTC.`,
      );
      h.readLimits.mockResolvedValue(null);
      // The day of the messages: from 00:00 UTC.
      const { since } = h.countNewChatSessions.mock.lastCall![1] as { since: Date };
      expect(since.toISOString()).toMatch(/T00:00:00\.000Z$/);
      h.countNewChatSessions.mockResolvedValue(299);
      await expect(start()).rejects.toThrow('it goes on');
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('stores the title it is given, so the first message does not name the chat', async () => {
    h.insertChatSession.mockResolvedValue(row({ title: 'Weekly CPA report' }));
    h.createAgentSession.mockResolvedValue({});
    expect(
      await createChatSession({
        workspaceId: 'zernio',
        userEmail: 'mia@example.com',
        permissionMode: 'default',
        title: 'Weekly CPA report',
      }),
    ).toMatchObject({ title: 'Weekly CPA report' });
    expect(h.insertChatSession).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      userEmail: 'mia@example.com',
      permissionMode: 'default',
      model: null,
      title: 'Weekly CPA report',
      routineId: null,
    });
  });
});

describe('runChatRoutine', () => {
  const ROUTINE_ID = '65f0000000000000000000d1';
  const routine = {
    id: ROUTINE_ID,
    name: 'Weekly CPA',
    prompt: 'Report CPA',
    kind: 'routine',
    scope: { dates: { preset: 'yesterday' } },
    schedule: null,
  };
  it('opens a chat named after the routine and linked to it, sends the scoped prompt, and records the run', async () => {
    h.findChatRoutine.mockResolvedValue(routine);
    h.insertChatSession.mockResolvedValue(row({ title: 'Weekly CPA', routineId: ROUTINE_ID }));
    h.createAgentSession.mockResolvedValue({});
    h.findChatSession.mockResolvedValue(row({ title: 'Weekly CPA' }));
    h.sendAgentMessage.mockResolvedValue({ seq: 1 });
    const session = await runChatRoutine({
      workspaceId: 'zernio',
      routineId: ROUTINE_ID,
      userEmail: 'mia@example.com',
      dates: { from: '2026-10-01', to: '2026-10-07' },
      timeZone: 'UTC',
    });
    expect(session).toMatchObject({ id: SESSION_ID, routineId: ROUTINE_ID, routineName: 'Weekly CPA' });
    expect(h.insertChatSession).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ title: 'Weekly CPA', routineId: ROUTINE_ID, permissionMode: 'default' }),
    );
    expect(h.sendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: SESSION_ID, text: 'Routine scope\n- Dates: 2026-10-01 → 2026-10-07\n\nReport CPA' }),
    );
    expect(h.updateChatRoutine).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      routineId: ROUTINE_ID,
      change: { lastRunAt: expect.any(Date), lastError: null },
    });
  });
  it('settles a scheduled run that waits to be tried again: the routine goes on from its next time', async () => {
    h.insertChatSession.mockResolvedValue(row({ title: 'Weekly CPA', routineId: ROUTINE_ID }));
    h.createAgentSession.mockResolvedValue({});
    h.findChatSession.mockResolvedValue(row({ title: 'Weekly CPA' }));
    h.sendAgentMessage.mockResolvedValue({ seq: 1 });
    const daily = { ...routine, enabled: true, schedule: { every: 'day', hour: 8, timeZone: 'UTC' } };
    const waits = new Date(Date.now() - 1000);
    const run = async (stored: object) => {
      vi.clearAllMocks();
      h.findChatRoutine.mockResolvedValue(stored);
      await runChatRoutine({ workspaceId: 'zernio', routineId: ROUTINE_ID, userEmail: 'mia@example.com' });
    };
    const change = { lastRunAt: expect.any(Date), lastError: null };
    h.claimChatRoutine.mockResolvedValue({});
    await run({ ...daily, nextRunAt: waits });
    const claim = h.claimChatRoutine.mock.calls[0]![1] as { nextRunAt: Date };
    expect(claim).toEqual({ workspaceId: 'zernio', routineId: ROUTINE_ID, dueAt: waits, nextRunAt: expect.any(Date), change });
    expect(claim.nextRunAt.getTime()).toBeGreaterThan(Date.now());
    expect(claim.nextRunAt.toISOString()).toMatch(/T08:00:00\.000Z$/);
    expect(h.updateChatRoutine).not.toHaveBeenCalled();
    // Somebody changed the schedule during the send: it stays.
    h.claimChatRoutine.mockResolvedValue(null);
    await run({ ...daily, nextRunAt: waits });
    expect(h.updateChatRoutine).toHaveBeenCalledWith(db, { workspaceId: 'zernio', routineId: ROUTINE_ID, change });
    for (const stored of [
      { ...daily, nextRunAt: claim.nextRunAt },
      { ...daily, enabled: false, nextRunAt: null },
    ]) {
      await run(stored);
      expect(h.claimChatRoutine).not.toHaveBeenCalled();
    }
  });
  it('keeps the chat madison-agentd opened when the first message fails, and records the error on the routine', async () => {
    h.findChatRoutine.mockResolvedValue(routine);
    h.insertChatSession.mockResolvedValue(row({ title: 'Weekly CPA', routineId: ROUTINE_ID }));
    h.createAgentSession.mockResolvedValue({});
    h.findChatSession.mockResolvedValue(row({ title: 'Weekly CPA' }));
    h.sendAgentMessage.mockRejectedValue(new Error('madison-agentd is unreachable'));
    await expect(runChatRoutine({ workspaceId: 'zernio', routineId: ROUTINE_ID, userEmail: 'mia@example.com' })).rejects.toThrow(
      'madison-agentd is unreachable',
    );
    expect(h.deleteChatSession).not.toHaveBeenCalled();
    expect(h.updateChatRoutine).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      routineId: ROUTINE_ID,
      change: { lastError: expect.stringMatching(/^Madison got no clear answer when this run started\. .+ \(Error ID: [A-Z0-9]{8}\)$/) },
    });
  });
  it('runs a follow-up in its own chat, once and with the same message id each time, and turns it off only when it was sent', async () => {
    const at = '2026-10-14T08:00:00.000Z';
    h.findChatRoutine.mockResolvedValue({
      ...routine,
      kind: 'followup',
      scope: null,
      schedule: { at, timeZone: 'UTC' },
      threadSessionId: SESSION_ID,
    });
    h.findChatSession.mockResolvedValue(row());
    h.sendAgentMessage.mockRejectedValueOnce(new Error('no answer')).mockResolvedValue({ seq: 1 });
    const run = () => runChatRoutine({ workspaceId: 'zernio', routineId: ROUTINE_ID, userEmail: 'mia@example.com' });
    await expect(run()).rejects.toThrow('no answer');
    expect(h.updateChatRoutine).not.toHaveBeenCalled();
    expect(await run()).toMatchObject({ id: SESSION_ID });
    expect(h.insertChatSession).not.toHaveBeenCalled();
    const [first, second] = h.sendAgentMessage.mock.calls.map(([message]) => message as { messageId: string; sessionId: string });
    expect(second).toMatchObject({ sessionId: SESSION_ID, messageId: first!.messageId });
    expect(h.updateChatRoutine).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      routineId: ROUTINE_ID,
      change: { lastRunAt: expect.any(Date), lastError: null, enabled: false, nextRunAt: null },
    });
    h.findChatSession.mockResolvedValue(null);
    expect(await run()).toBeNull();
  });
  it('answers null for a routine that is not there, before opening any chat', async () => {
    h.findChatRoutine.mockResolvedValue(null);
    expect(await runChatRoutine({ workspaceId: 'zernio', routineId: ROUTINE_ID, userEmail: 'mia@example.com' })).toBeNull();
    expect(h.insertChatSession).not.toHaveBeenCalled();
  });
});

describe('createChatFollowup', () => {
  it('binds a one-off to the chat, due at its instant, and refuses a chat that is not there', async () => {
    h.findChatSession.mockResolvedValueOnce(row()).mockResolvedValueOnce(null);
    h.insertChatRoutine.mockImplementation(async (_db: unknown, values: object) => ({
      id: '65f0000000000000000000d2',
      createdAt: NOW,
      updatedAt: NOW,
      enabled: true,
      lastRunAt: null,
      ...values,
    }));
    const draft = { at: '2026-11-03T08:00:00.000Z', timeZone: 'Europe/Madrid', note: 'Did CPA recover?' };
    expect(await createChatFollowup({ workspaceId: 'zernio', sessionId: SESSION_ID, draft, userEmail: 'mia@example.com' })).toMatchObject({
      kind: 'followup',
      thread: 'same',
      threadSessionId: SESSION_ID,
      prompt: 'Did CPA recover?',
      nextRunAt: '2026-11-03T08:00:00.000Z',
      schedule: { at: '2026-11-03T08:00:00.000Z', timeZone: 'Europe/Madrid' },
    });
    expect(await createChatFollowup({ workspaceId: 'zernio', sessionId: SESSION_ID, draft, userEmail: 'mia@example.com' })).toBeNull();
  });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]);

describe('sniffImageType', () => {
  it('reads the type from the bytes and knows nothing but the four Claude accepts', () => {
    expect(sniffImageType(PNG)).toBe('image/png');
    expect(sniffImageType(JPEG)).toBe('image/jpeg');
    expect(sniffImageType(Buffer.from('GIF89a....'))).toBe('image/gif');
    expect(sniffImageType(Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 '))).toBe('image/webp');
    expect(sniffImageType(Buffer.from('RIFF\x10\x00\x00\x00WAVEfmt '))).toBeNull();
    expect(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImageType(Buffer.alloc(0))).toBeNull();
  });
});

describe('sendChatMessage', () => {
  const MESSAGE_ID = '65f0000000000000000000ef';
  const message = { workspaceId: 'zernio', sessionId: SESSION_ID, messageId: MESSAGE_ID, userEmail: 'mia@example.com' };
  it('answers null for an unknown session', async () => {
    h.findChatSession.mockResolvedValue(null);
    expect(await sendChatMessage({ ...message, text: 'hi', images: [] })).toBeNull();
    expect(h.sendAgentMessage).not.toHaveBeenCalled();
  });
  it('sends nothing once its caller gave up', async () => {
    await expect(sendChatMessage({ ...message, text: 'hi', images: [], signal: AbortSignal.abort() })).rejects.toThrow();
    expect(h.sendAgentMessage).not.toHaveBeenCalled();
  });
  it('refuses bytes that are not an image we accept, whatever the browser called the file, and sends nothing', async () => {
    await expect(sendChatMessage({ ...message, text: 'look', images: [PNG, Buffer.from('<svg/>')] })).rejects.toMatchObject({
      status: 400,
      param: 'images.1',
    });
    expect(h.sendAgentMessage).not.toHaveBeenCalled();
  });
  it('forwards each image inline as base64 under the type its bytes say, and titles the session from its first message', async () => {
    h.sendAgentMessage.mockResolvedValue({ seq: 7 });
    const sent = await sendChatMessage({ ...message, text: '  What changed in spend?\nDetails follow', images: [PNG, JPEG] });
    expect(sent).toEqual({ messageId: MESSAGE_ID, seq: 7 });
    expect(h.sendAgentMessage).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      messageId: MESSAGE_ID,
      userEmail: 'mia@example.com',
      text: '  What changed in spend?\nDetails follow',
      images: [
        { data: PNG.toString('base64'), mediaType: 'image/png' },
        { data: JPEG.toString('base64'), mediaType: 'image/jpeg' },
      ],
    });
    expect(h.updateChatSession).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      sessionId: SESSION_ID,
      state: { title: 'What changed in spend?' },
    });
    expect(writeChatTitle).toHaveBeenCalledWith({
      workspaceId: 'zernio',
      sessionId: SESSION_ID,
      text: '  What changed in spend?\nDetails follow',
      placeholder: 'What changed in spend?',
    });
  });
  it('leaves the title for after the answer when the caller can work on after it', async () => {
    h.sendAgentMessage.mockResolvedValue({ seq: 7 });
    vi.mocked(writeChatTitle).mockClear();
    const later = vi.fn();
    await sendChatMessage({ ...message, text: 'What changed?', images: [], later });
    expect(writeChatTitle).not.toHaveBeenCalled();
    await (later.mock.calls[0]![0] as () => Promise<void>)();
    expect(writeChatTitle).toHaveBeenCalledTimes(1);
  });
  it('writes no title for a message that is only images', async () => {
    h.sendAgentMessage.mockResolvedValue({ seq: 8 });
    vi.mocked(writeChatTitle).mockClear();
    await sendChatMessage({ ...message, text: '', images: [PNG] });
    expect(h.updateChatSession).toHaveBeenCalledWith(db, { workspaceId: 'zernio', sessionId: SESSION_ID, state: { title: 'Image' } });
    expect(writeChatTitle).not.toHaveBeenCalled();
  });
  it('leaves the title of a session that already has one, and sets none when the service refuses the turn', async () => {
    h.findChatSession.mockResolvedValue(row({ title: 'Spend' }));
    h.sendAgentMessage.mockResolvedValue({ seq: 9 });
    await sendChatMessage({ ...message, text: 'and now?', images: [] });
    h.findChatSession.mockResolvedValue(row());
    h.sendAgentMessage.mockRejectedValue(new Error('conflict'));
    await expect(sendChatMessage({ ...message, text: 'hi', images: [] })).rejects.toThrow('conflict');
    expect(h.updateChatSession).not.toHaveBeenCalled();
  });
});

describe('removeChatSession', () => {
  const now = new Date('2026-10-14T11:00:00Z');
  it('closes the session on the service before hiding the chat, and answers false for a chat that is not there', async () => {
    h.markChatSessionDeleted.mockResolvedValue(true);
    expect(await removeChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, now })).toBe(true);
    expect(h.closeAgentSession).toHaveBeenCalledWith({ sessionId: SESSION_ID });
    expect(h.closeAgentSession.mock.invocationCallOrder[0]).toBeLessThan(h.markChatSessionDeleted.mock.invocationCallOrder[0]);
    expect(h.markChatSessionDeleted).toHaveBeenCalledWith(db, { workspaceId: 'zernio', sessionId: SESSION_ID, now });
    h.findChatSession.mockResolvedValue(null);
    expect(await removeChatSession({ workspaceId: 'zernio', sessionId: OTHER_ID, now })).toBe(false);
    expect(h.closeAgentSession).toHaveBeenCalledTimes(1);
  });
  it('takes back the ad changes that wait before anything else, and keeps the chat when that got no answer', async () => {
    h.markChatSessionDeleted.mockResolvedValue(true);
    expect(await removeChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, now })).toBe(true);
    expect(h.stopWaiting).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'zernio', sessionId: SESSION_ID });
    expect(h.stopWaiting.mock.invocationCallOrder[0]).toBeLessThan(h.closeAgentSession.mock.invocationCallOrder[0]);
    h.stopWaiting.mockRejectedValueOnce(new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: 502, message: 'Madison did not answer.' }));
    await expect(removeChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, now })).rejects.toMatchObject({ status: 502 });
    expect([h.closeAgentSession.mock.calls.length, h.markChatSessionDeleted.mock.calls.length]).toEqual([1, 1]);
  });
  it('hides a chat the service no longer knows, but keeps it when the service cannot be reached', async () => {
    h.markChatSessionDeleted.mockResolvedValue(true);
    h.closeAgentSession.mockRejectedValueOnce(
      new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'session not found' }),
    );
    expect(await removeChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, now })).toBe(true);
    h.closeAgentSession.mockRejectedValueOnce(
      new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: 502, message: 'madison-agentd is unreachable' }),
    );
    await expect(removeChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, now })).rejects.toMatchObject({ status: 502 });
    expect(h.markChatSessionDeleted).toHaveBeenCalledTimes(1);
  });
});

describe('restoreDeletedChatSession', () => {
  const now = new Date('2026-11-13T11:00:00Z');
  const deleted = (daysAgo: number) => row({ status: 'closed', deletedAt: new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000) });
  it('reopens the session on the service, then brings the chat back, while it is inside the 30 days', async () => {
    h.findChatSession.mockResolvedValue(deleted(29));
    h.restoreChatSession.mockResolvedValue(true);
    expect(await restoreDeletedChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, now })).toBe(true);
    expect(h.findChatSession).toHaveBeenCalledWith(db, { workspaceId: 'zernio', sessionId: SESSION_ID, includeDeleted: true });
    expect(h.reopenAgentSession).toHaveBeenCalledWith({ sessionId: SESSION_ID });
    expect(h.reopenAgentSession.mock.invocationCallOrder[0]).toBeLessThan(h.restoreChatSession.mock.invocationCallOrder[0]);
    expect(h.restoreChatSession).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      sessionId: SESSION_ID,
      since: new Date('2026-10-14T11:00:00Z'),
    });
  });
  it('answers false for a chat that is not deleted, not there, or past the 30 days, and touches nothing', async () => {
    for (const found of [row(), null, deleted(31)]) {
      h.findChatSession.mockResolvedValue(found);
      expect(await restoreDeletedChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, now })).toBe(false);
    }
    expect(h.reopenAgentSession).not.toHaveBeenCalled();
    expect(h.restoreChatSession).not.toHaveBeenCalled();
  });
  it('leaves the session open on the service when the write here fails, since the write may have landed', async () => {
    h.findChatSession.mockResolvedValue(deleted(2));
    h.restoreChatSession.mockRejectedValue(new Error('Query read timeout'));
    await expect(restoreDeletedChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, now })).rejects.toThrow('Query read timeout');
    expect(h.reopenAgentSession).toHaveBeenCalledTimes(1);
    expect(h.closeAgentSession).not.toHaveBeenCalled();
  });
  it('keeps the chat in Deleted when the service no longer has it, or cannot be reached', async () => {
    h.findChatSession.mockResolvedValue(deleted(2));
    h.reopenAgentSession.mockRejectedValueOnce(
      new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'session not found' }),
    );
    await expect(restoreDeletedChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, now })).rejects.toMatchObject({ status: 409 });
    h.reopenAgentSession.mockRejectedValueOnce(
      new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: 502, message: 'madison-agentd is unreachable' }),
    );
    await expect(restoreDeletedChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, now })).rejects.toMatchObject({ status: 502 });
    expect(h.restoreChatSession).not.toHaveBeenCalled();
  });
});

describe('purgeChatSession', () => {
  const allow = vi.fn(async () => {});
  it('purges the session on the service, then removes the chat here', async () => {
    h.findChatSession.mockResolvedValue(row({ status: 'closed', deletedAt: NOW }));
    h.purgeChatSession.mockResolvedValue(true);
    expect(await purgeChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, allow })).toBe(true);
    expect(allow).toHaveBeenCalledWith(expect.objectContaining({ userEmail: 'mia@example.com' }));
    expect(h.findChatSession).toHaveBeenCalledWith(db, { workspaceId: 'zernio', sessionId: SESSION_ID, includeDeleted: true });
    expect(h.purgeAgentSession).toHaveBeenCalledWith({ sessionId: SESSION_ID, ifClosed: true });
    expect(h.purgeAgentSession.mock.invocationCallOrder[0]).toBeLessThan(h.purgeChatSession.mock.invocationCallOrder[0]);
    expect(h.purgeChatSession).toHaveBeenCalledWith(db, { workspaceId: 'zernio', sessionId: SESSION_ID, expiredBefore: undefined });
  });
  it('removes nothing of a chat that is not in Deleted, or that this person may not delete', async () => {
    const purge = () => purgeChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, allow });
    expect(await purge()).toBe(false);
    h.findChatSession.mockResolvedValue(row({ status: 'closed', deletedAt: NOW }));
    allow.mockRejectedValueOnce(new Error('not this person'));
    await expect(purge()).rejects.toThrow('not this person');
    // Restored at the same moment: the service has it open again.
    h.purgeAgentSession.mockRejectedValueOnce(
      new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'open again' }),
    );
    await expect(purge()).rejects.toMatchObject({ status: 409 });
    expect(h.purgeAgentSession).toHaveBeenCalledTimes(1);
    expect(h.purgeChatSession).not.toHaveBeenCalled();
  });
  it('removes the chat when the service no longer knows it, keeps it when the service cannot be reached, and answers false for no chat', async () => {
    h.findChatSession.mockResolvedValue(row({ status: 'closed', deletedAt: NOW }));
    h.purgeChatSession.mockResolvedValue(true);
    h.purgeAgentSession.mockRejectedValueOnce(
      new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'session not found' }),
    );
    expect(await purgeChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, allow })).toBe(true);
    h.purgeAgentSession.mockRejectedValueOnce(
      new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: 502, message: 'madison-agentd is unreachable' }),
    );
    await expect(purgeChatSession({ workspaceId: 'zernio', sessionId: SESSION_ID, allow })).rejects.toMatchObject({ status: 502 });
    expect(h.purgeChatSession).toHaveBeenCalledTimes(1);
    h.findChatSession.mockResolvedValue(null);
    expect(await purgeChatSession({ workspaceId: 'zernio', sessionId: OTHER_ID, allow })).toBe(false);
    expect(h.purgeAgentSession).toHaveBeenCalledTimes(2);
  });
});

describe('purgeExpiredChats', () => {
  const now = new Date('2026-11-13T11:00:00Z');
  const cutOff = new Date('2026-10-14T11:00:00Z');
  const expired = () => row({ status: 'closed', deletedAt: new Date(cutOff.getTime() - 60_000) });
  beforeEach(() => {
    h.findChatSession.mockResolvedValue(expired());
    h.purgeChatSession.mockResolvedValue(true);
  });
  it('purges each chat deleted more than 30 days ago, on the service then here, and keeps one that fails for the next run', async () => {
    h.listExpiredDeletedChatIds.mockResolvedValue([SESSION_ID, OTHER_ID]);
    h.purgeAgentSession.mockImplementation(async ({ sessionId }: { sessionId: string }) => {
      if (sessionId === OTHER_ID)
        throw new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: 502, message: 'madison-agentd is unreachable' });
    });
    expect(await purgeExpiredChats({ now })).toEqual({ purged: 1, kept: 0, failed: 1 });
    expect(h.listExpiredDeletedChatIds).toHaveBeenCalledWith(db, { workspaceId: 'zernio', olderThan: cutOff, limit: 100, skip: [] });
    expect(h.purgeAgentSession.mock.calls).toEqual([
      [{ sessionId: SESSION_ID, ifClosed: true }],
      [{ sessionId: OTHER_ID, ifClosed: true }],
    ]);
    expect(h.purgeChatSession).toHaveBeenCalledTimes(1);
    expect(h.purgeChatSession).toHaveBeenCalledWith(db, { workspaceId: 'zernio', sessionId: SESSION_ID, expiredBefore: cutOff });
  });
  it('goes on past a hundred chats that cannot be purged, to the newer ones', async () => {
    const stuck = Array.from({ length: 100 }, (_, at) => `65f00000000000000000${String(at).padStart(4, '0')}`);
    const all = [...stuck, SESSION_ID];
    h.listExpiredDeletedChatIds.mockImplementation(async (_db: unknown, { skip, limit }: { skip: string[]; limit: number }) =>
      all.filter((id) => !skip.includes(id)).slice(0, limit),
    );
    h.purgeAgentSession.mockImplementation(async ({ sessionId }: { sessionId: string }) => {
      if (sessionId !== SESSION_ID)
        throw new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: 502, message: 'madison-agentd is unreachable' });
    });
    expect(await purgeExpiredChats({ now })).toEqual({ purged: 1, kept: 0, failed: 100 });
    expect(h.listExpiredDeletedChatIds).toHaveBeenCalledTimes(2);
  });
  it('keeps a chat restored while the purge runs: before the read, at the service, or at the delete', async () => {
    h.listExpiredDeletedChatIds.mockResolvedValue([SESSION_ID]);
    // Restored before the purge read it: nothing is asked of the service.
    h.findChatSession.mockResolvedValueOnce(row({ deletedAt: null }));
    expect(await purgeExpiredChats({ now })).toEqual({ purged: 0, kept: 1, failed: 0 });
    expect(h.purgeAgentSession).not.toHaveBeenCalled();
    // Reopened on the service first: it refuses the purge, and nothing is deleted here.
    h.purgeAgentSession.mockRejectedValueOnce(
      new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'session is not closed' }),
    );
    expect(await purgeExpiredChats({ now })).toEqual({ purged: 0, kept: 1, failed: 0 });
    expect(h.purgeChatSession).not.toHaveBeenCalled();
    // Restored here between the two: the delete's own date check keeps the row.
    h.purgeChatSession.mockResolvedValueOnce(false);
    expect(await purgeExpiredChats({ now })).toEqual({ purged: 0, kept: 1, failed: 0 });
  });
  it('purges a chat past its cut-off by more than a day even if the service holds it open, so a lost restore answer leaves nothing behind', async () => {
    h.listExpiredDeletedChatIds.mockResolvedValue([SESSION_ID]);
    h.findChatSession.mockResolvedValue(row({ deletedAt: new Date(cutOff.getTime() - 25 * 60 * 60 * 1000) }));
    expect(await purgeExpiredChats({ now })).toEqual({ purged: 1, kept: 0, failed: 0 });
    expect(h.purgeAgentSession).toHaveBeenCalledWith({ sessionId: SESSION_ID, ifClosed: false });
    expect(h.purgeChatSession).toHaveBeenCalledWith(db, { workspaceId: 'zernio', sessionId: SESSION_ID, expiredBefore: cutOff });
  });
  it('starts no new chat past its time budget, leaving the rest for the next run', async () => {
    h.listExpiredDeletedChatIds.mockResolvedValue([SESSION_ID, OTHER_ID]);
    let time = 0;
    h.purgeAgentSession.mockImplementation(async () => {
      time += 30_000;
    });
    expect(await purgeExpiredChats({ now, budgetMs: 20_000, clock: () => time })).toEqual({ purged: 1, kept: 0, failed: 0 });
    expect(h.purgeAgentSession).toHaveBeenCalledTimes(1);
  });
  it('does nothing when no deleted chat is past its 30 days', async () => {
    h.listExpiredDeletedChatIds.mockResolvedValue([]);
    expect(await purgeExpiredChats({ now })).toEqual({ purged: 0, kept: 0, failed: 0 });
    expect(h.purgeAgentSession).not.toHaveBeenCalled();
  });
});
