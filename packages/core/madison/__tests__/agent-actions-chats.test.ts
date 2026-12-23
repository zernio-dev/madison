import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  createChatSession: vi.fn(),
  sendChatMessage: vi.fn(),
  removeChatSession: vi.fn(),
  purgeChatSession: vi.fn(),
  findChatSession: vi.fn(),
  findChatRoutine: vi.fn(),
  markChatRoutineDeleted: vi.fn(),
  findFeedItem: vi.fn(),
  setFeedItemsDismissed: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ fake: true }) }));
vi.mock('@madison/core/logger', () => ({ logger: { info: h.info, warn: h.warn, error: vi.fn() } }));
vi.mock('../chat/create-session', () => ({ createChatSession: h.createChatSession }));
vi.mock('../chat/send-message', () => ({ sendChatMessage: h.sendChatMessage }));
vi.mock('../chat/edit-session', () => ({ removeChatSession: h.removeChatSession, purgeChatSession: h.purgeChatSession }));
vi.mock('../repositories/chat.repository', () => ({
  findChatSession: h.findChatSession,
  findChatSessionForCallback: vi.fn(),
  findLastChatEvent: vi.fn(),
}));
vi.mock('../repositories/chat-routines.repository', () => ({
  findChatRoutine: h.findChatRoutine,
  markChatRoutineDeleted: h.markChatRoutineDeleted,
  insertChatRoutine: vi.fn(),
  updateChatRoutine: vi.fn(),
  listChatRoutines: vi.fn(),
}));
vi.mock('../repositories/feed-items.repository', () => ({
  findFeedItem: h.findFeedItem,
  setFeedItemsDismissed: h.setFeedItemsDismissed,
  setFeedItemFeedback: vi.fn(),
}));
vi.mock('../services/request-review', () => ({ requestReview: vi.fn() }));

import { ApiError } from '@madison/core/api/errors';
import { AGENT_ACTION_WRITES, agentActionRequestSchema } from '../agent-actions/contract';
import { runAgentAction } from '../agent-actions/run-agent-action';

const NOW = new Date('2026-12-10T10:00:00Z');
const SESSION_ID = '65f0000000000000000000ab';
const OTHER_CHAT = '65f0000000000000000000ac';
const NEW_CHAT = '65f0000000000000000000ad';
const ROUTINE_ID = '65f0000000000000000000cd';
const ALERT_ID = '65f0000000000000000000ef';
const caller = {
  workspaceId: 'zernio',
  sessionId: SESSION_ID,
  staffEmail: 'mia@example.com',
  ownerEmail: 'ana@example.com',
  approvedBy: 'ana@example.com',
};
const db = { fake: true };

type Tool = 'launch_chat' | 'delete_routine' | 'delete_chat' | 'delete_alert';
const run = (tool: Tool, input: Record<string, unknown> = {}) => runAgentAction({ caller, request: { tool, input } });
const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
};
const doneLine = () => h.info.mock.calls.find(([line]) => line === '[madison/agent-actions] done')?.[1];

const routineRow = (overrides: object = {}) => ({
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
  enabled: true,
  nextRunAt: NOW,
  lastRunAt: null,
  lastSessionId: null,
  lastError: null,
  runCount: 0,
  deletedAt: null,
  ...overrides,
});
const alertRow = (overrides: object = {}) => ({
  id: ALERT_ID,
  workspaceId: 'zernio',
  customerId: '1234567890',
  kind: 'alert',
  title: 'CPA up',
  dismissedAt: null,
  ...overrides,
});

beforeEach(() => {
  vi.resetAllMocks();
  h.createChatSession.mockResolvedValue({ id: NEW_CHAT });
  h.sendChatMessage.mockResolvedValue({ messageId: 'm', seq: 1 });
  h.findChatSession.mockResolvedValue({
    id: OTHER_CHAT,
    workspaceId: 'zernio',
    title: 'Old audit',
    userEmail: 'ana@example.com',
    deletedAt: null,
  });
  h.removeChatSession.mockResolvedValue(true);
  h.findChatRoutine.mockResolvedValue(routineRow());
  h.markChatRoutineDeleted.mockResolvedValue(routineRow({ deletedAt: NOW, enabled: false, nextRunAt: null }));
  h.findFeedItem.mockResolvedValue(alertRow());
  h.setFeedItemsDismissed.mockResolvedValue([ALERT_ID]);
});

describe('the new tools are writes', () => {
  it('each needs a staff approval and is known to the request schema', () => {
    for (const tool of ['launch_chat', 'delete_routine', 'delete_chat', 'delete_alert'] as const) {
      expect(AGENT_ACTION_WRITES).toContain(tool);
      expect(agentActionRequestSchema.safeParse({ sessionId: SESSION_ID, tool }).success).toBe(true);
    }
    expect(agentActionRequestSchema.safeParse({ sessionId: SESSION_ID, tool: 'purge_chat' }).success).toBe(false);
  });
});

describe('launch_chat', () => {
  it('opens a chat owned by the staff member the agent acts for, sends the first message as theirs, and logs it', async () => {
    const result = await run('launch_chat', { message: 'Audit the brand campaign', title: 'Brand audit' });
    expect(h.createChatSession).toHaveBeenCalledWith({
      workspaceId: 'zernio',
      userEmail: 'mia@example.com',
      permissionMode: 'default',
      title: 'Brand audit',
    });
    expect(h.sendChatMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'zernio',
        sessionId: NEW_CHAT,
        text: 'Audit the brand campaign',
        images: [],
        userEmail: 'mia@example.com',
      }),
    );
    expect(h.sendChatMessage.mock.calls[0]![0].messageId).toMatch(/^[0-9a-f]{24}$/);
    expect(result).toMatchObject({
      sessionId: NEW_CHAT,
      link: `/chat?conversation=${NEW_CHAT}`,
      owner: 'mia@example.com',
      permissionMode: 'default',
    });
    expect(doneLine()).toMatchObject({
      tool: 'launch_chat',
      approvedBy: 'ana@example.com',
      target: `chat/${NEW_CHAT}`,
      before: null,
      after: expect.objectContaining({ message: 'Audit the brand campaign' }),
    });
  });
  it('takes plan mode, and refuses a mode the staff form does not offer, an empty message, or other fields', async () => {
    await run('launch_chat', { message: 'Plan it', permissionMode: 'plan' });
    expect(h.createChatSession).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'plan' }));
    h.createChatSession.mockClear();
    expect((await refusal(run('launch_chat', { message: 'x', permissionMode: 'bypassPermissions' }))).status).toBe(400);
    expect((await refusal(run('launch_chat', { message: '   ' }))).status).toBe(400);
    expect((await refusal(run('launch_chat', { message: 'x', userEmail: 'boss@example.com' }))).status).toBe(400);
    expect(h.createChatSession).not.toHaveBeenCalled();
  });
  it('moves the new chat to Deleted when its first message fails, and names it in the error and the audit line', async () => {
    h.sendChatMessage.mockRejectedValue(new ApiError({ code: 'internal_error', status: 502, message: 'agent down' }));
    const error = await refusal(run('launch_chat', { message: 'Hi' }));
    expect(error.status).toBe(502);
    expect(error.message).toBe(`The new chat ${NEW_CHAT} was opened, but its first message failed (agent down); it was moved to Deleted.`);
    expect(h.removeChatSession).toHaveBeenCalledWith({ workspaceId: 'zernio', sessionId: NEW_CHAT });
    expect(h.purgeChatSession).not.toHaveBeenCalled();
    expect(h.warn).toHaveBeenCalledWith(
      '[madison/agent-actions] refused',
      expect.objectContaining({ tool: 'launch_chat', status: 502, reason: expect.stringContaining(NEW_CHAT) }),
    );
  });
  it('gives up on a first message with no answer before the deadline, moves the chat to Deleted and names it', async () => {
    vi.useFakeTimers();
    try {
      h.sendChatMessage.mockReturnValue(new Promise(() => {}));
      const pending = run('launch_chat', { message: 'Hi' }).then(
        () => null,
        (thrown: unknown) => thrown as ApiError,
      );
      await vi.advanceTimersByTimeAsync(90_000);
      const error = await pending;
      expect(error).toBeInstanceOf(ApiError);
      expect(error!.message).toBe(
        `The new chat ${NEW_CHAT} was opened, but its first message failed (no answer within 90 s); it was moved to Deleted.`,
      );
      expect(h.removeChatSession).toHaveBeenCalledWith({ workspaceId: 'zernio', sessionId: NEW_CHAT });
      // A message that was not sent yet stays unsent.
      expect((h.sendChatMessage.mock.calls[0]![0] as { signal: AbortSignal }).signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it('404s when the new chat is gone before its first message is sent', async () => {
    h.sendChatMessage.mockResolvedValue(null);
    expect((await refusal(run('launch_chat', { message: 'Hi' }))).message).toMatch(new RegExp(`${NEW_CHAT} was opened but is gone`));
  });
  it('does not say that a new chat which a person deleted meanwhile is still listed', async () => {
    h.sendChatMessage.mockRejectedValue(new ApiError({ code: 'invalid_resource_state', status: 409, message: 'This chat was deleted.' }));
    h.removeChatSession.mockResolvedValue(false);
    expect((await refusal(run('launch_chat', { message: 'Hi' }))).message).toMatch(
      /\(This chat was deleted\.\); it was deleted already\.$/,
    );
  });
  it('says the new chat is still listed when it cannot be moved to Deleted either', async () => {
    h.sendChatMessage.mockRejectedValue(new Error('socket hang up'));
    h.removeChatSession.mockRejectedValue(new Error('agent down'));
    const error = await refusal(run('launch_chat', { message: 'Hi' }));
    expect(error.status).toBe(500);
    expect(error.message).toMatch(
      new RegExp(`${NEW_CHAT} was opened, but its first message failed \\(socket hang up\\); it could not be moved to Deleted`),
    );
  });
});

describe('delete_chat', () => {
  it('moves the chat to Deleted, never for good, and logs what it was', async () => {
    const result = await run('delete_chat', { sessionId: OTHER_CHAT });
    expect(h.findChatSession).toHaveBeenCalledWith(db, { workspaceId: 'zernio', sessionId: OTHER_CHAT });
    expect(h.removeChatSession).toHaveBeenCalledWith({ workspaceId: 'zernio', sessionId: OTHER_CHAT });
    expect(h.purgeChatSession).not.toHaveBeenCalled();
    expect(result).toMatchObject({ sessionId: OTHER_CHAT, deleted: true, restorableForDays: 30 });
    expect(doneLine()).toMatchObject({
      tool: 'delete_chat',
      target: `chat/${OTHER_CHAT}`,
      before: { title: 'Old audit', owner: 'ana@example.com', deletedAt: null },
      after: { deleted: true },
    });
  });
  it('refuses the chat Madison is running in', async () => {
    expect((await refusal(run('delete_chat', { sessionId: SESSION_ID }))).status).toBe(409);
    expect(h.removeChatSession).not.toHaveBeenCalled();
  });
  it('404s an unknown chat, or one already in Deleted, and refuses a delete for good', async () => {
    h.findChatSession.mockResolvedValue(null);
    expect((await refusal(run('delete_chat', { sessionId: OTHER_CHAT }))).status).toBe(404);
    expect((await refusal(run('delete_chat', { sessionId: OTHER_CHAT, permanent: true }))).status).toBe(400);
    expect((await refusal(run('delete_chat', { sessionId: 'nope' }))).status).toBe(400);
    expect(h.removeChatSession).not.toHaveBeenCalled();
  });
});

describe('delete_routine', () => {
  it('moves the routine to Deleted (never for good), says staff can restore it paused, and logs the change', async () => {
    const result = (await run('delete_routine', { routineId: ROUTINE_ID, name: 'Weekly check' })) as Record<string, unknown>;
    expect(h.markChatRoutineDeleted).toHaveBeenCalledWith(db, { workspaceId: 'zernio', routineId: ROUTINE_ID, now: expect.any(Date) });
    expect(result).toMatchObject({ routineId: ROUTINE_ID, name: 'Weekly check', deleted: true, restorableForDays: 30 });
    expect(result.note).toMatch(/restore it from Deleted .* 30 days; it comes back paused\. You cannot restore it or delete it for good/);
    expect(doneLine()).toMatchObject({
      tool: 'delete_routine',
      target: `routine/${ROUTINE_ID}`,
      before: { name: 'Weekly check', enabled: true, nextRunAt: NOW, deletedAt: null },
      after: { name: 'Weekly check', enabled: false, nextRunAt: null, deletedAt: NOW },
    });
  });
  it('404s a routine another delete moved to Deleted first', async () => {
    h.markChatRoutineDeleted.mockResolvedValue(null);
    expect((await refusal(run('delete_routine', { routineId: ROUTINE_ID, name: 'Weekly check' }))).status).toBe(404);
  });
  it("deletes nothing when the name staff saw on the card is not the routine's", async () => {
    const error = await refusal(run('delete_routine', { routineId: ROUTINE_ID, name: 'Daily check' }));
    expect(error.status).toBe(409);
    expect(error.message).toMatch(/named "Weekly check", not "Daily check": nothing was deleted/);
    expect((await refusal(run('delete_routine', { routineId: ROUTINE_ID }))).status).toBe(400);
    expect(h.markChatRoutineDeleted).not.toHaveBeenCalled();
  });
  it('404s an unknown routine and a follow-up, and deletes nothing', async () => {
    h.findChatRoutine.mockResolvedValue(routineRow({ kind: 'followup' }));
    expect((await refusal(run('delete_routine', { routineId: ROUTINE_ID, name: 'Weekly check' }))).status).toBe(404);
    h.findChatRoutine.mockResolvedValue(null);
    expect((await refusal(run('delete_routine', { routineId: ROUTINE_ID, name: 'Weekly check' }))).status).toBe(404);
    expect(h.markChatRoutineDeleted).not.toHaveBeenCalled();
  });
});

describe('delete_alert', () => {
  it('clears the alert from the stream as staff do, as the staff member, and logs it', async () => {
    expect(await run('delete_alert', { alertId: ALERT_ID })).toMatchObject({ alertId: ALERT_ID, deleted: true });
    expect(h.setFeedItemsDismissed).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ workspaceId: 'zernio', ids: [ALERT_ID], dismissed: true, actor: 'mia@example.com' }),
    );
    expect(doneLine()).toMatchObject({
      tool: 'delete_alert',
      target: `alert/${ALERT_ID}`,
      before: { clearedAt: null },
      after: { cleared: true },
    });
  });
  it('404s a stream item that is not an alert, and an unknown one', async () => {
    h.findFeedItem.mockResolvedValue(alertRow({ kind: 'brief' }));
    expect((await refusal(run('delete_alert', { alertId: ALERT_ID }))).status).toBe(404);
    h.findFeedItem.mockResolvedValue(null);
    expect((await refusal(run('delete_alert', { alertId: ALERT_ID }))).status).toBe(404);
    expect(h.setFeedItemsDismissed).not.toHaveBeenCalled();
  });
  it('404s an alert that is gone by the time it is cleared', async () => {
    h.setFeedItemsDismissed.mockResolvedValue([]);
    expect((await refusal(run('delete_alert', { alertId: ALERT_ID }))).status).toBe(404);
  });
});
