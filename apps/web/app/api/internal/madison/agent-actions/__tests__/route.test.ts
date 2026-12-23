import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';

const h = vi.hoisted(() => ({
  findAgentActionChat: vi.fn(),
  runAgentAction: vi.fn(),
  logAgentActionRefused: vi.fn(),
  claimAgentApproval: vi.fn(),
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@madison/core/madison', async () => {
  const { AGENT_ACTION_WRITES, agentActionRequestSchema } = await import('@madison/core/madison/agent-actions/contract');
  return {
    AGENT_ACTION_WRITES,
    agentActionRequestSchema,
    findAgentActionChat: h.findAgentActionChat,
    runAgentAction: h.runAgentAction,
    logAgentActionRefused: h.logAgentActionRefused,
    claimAgentApproval: h.claimAgentApproval,
  };
});

import { POST } from '../route';

const SESSION_ID = '65f0000000000000000000ab';
// Made-up staff members at a staff domain of apps/web/libs/auth/staff.ts: the owner, the sender of the message the turn answers, and the approver.
const STAFF_DOMAIN = 'acme.example.com';
const staff = (name: string) => `${name}@${STAFF_DOMAIN}`;
const OWNER = staff('mia');
const SENDER = staff('ana');
const APPROVER = staff('lia');
const chat = (overrides: object = {}) => ({
  workspaceId: 'zernio',
  userEmail: OWNER,
  senderEmail: SENDER,
  unattended: false,
  synced: true,
  ...overrides,
});
const post = (body: unknown, authorization = 'Bearer callback-token') =>
  POST(
    new NextRequest('https://madison.test/api/internal/madison/agent-actions', {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MADISON_AGENT_CALLBACK_TOKEN', 'callback-token');
  h.findAgentActionChat.mockResolvedValue(chat());
  h.runAgentAction.mockResolvedValue({ routines: [] });
  h.claimAgentApproval.mockResolvedValue(APPROVER);
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/internal/madison/agent-actions', () => {
  it("runs the tool for the staff member who sent the chat's latest message, with the owner for the audit, and answers its result", async () => {
    const response = await post({
      sessionId: SESSION_ID,
      messageSeq: 7,
      wordsSeq: 9,
      toolUseId: 'toolu_1',
      tool: 'edit_routine',
      input: { routineId: 'x', enabled: false },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: { routines: [] } });
    expect(h.findAgentActionChat).toHaveBeenCalledWith({ sessionId: SESSION_ID, messageSeq: 7, wordsSeq: 9 });
    expect(h.claimAgentApproval).toHaveBeenCalledWith({
      workspaceId: 'zernio',
      sessionId: SESSION_ID,
      toolUseId: 'toolu_1',
      tool: 'edit_routine',
      input: { routineId: 'x', enabled: false },
    });
    expect(h.runAgentAction).toHaveBeenCalledWith({
      caller: {
        workspaceId: 'zernio',
        sessionId: SESSION_ID,
        staffEmail: SENDER,
        ownerEmail: OWNER,
        approvedBy: APPROVER,
        later: expect.any(Function),
      },
      request: { tool: 'edit_routine', input: { routineId: 'x', enabled: false } },
    });
  });
  it("acts for the chat's owner before a message is stored, and ignores an email the body names", async () => {
    h.findAgentActionChat.mockResolvedValue(chat({ senderEmail: null }));
    await post({ sessionId: SESSION_ID, staffEmail: staff('boss'), tool: 'list_routines' });
    expect(h.runAgentAction).toHaveBeenCalledWith(
      expect.objectContaining({ caller: expect.objectContaining({ staffEmail: OWNER, ownerEmail: OWNER }) }),
    );
  });
  it('acts for nobody when the answer that the turn follows names nobody', async () => {
    h.findAgentActionChat.mockResolvedValue(chat({ senderEmail: '' }));
    expect((await post({ sessionId: SESSION_ID, tool: 'list_routines' })).status).toBe(404);
    expect(h.runAgentAction).not.toHaveBeenCalled();
  });
  it("401s without madison-agentd's callback token, runs nothing, and logs it", async () => {
    expect((await post({ sessionId: SESSION_ID, tool: 'list_routines' }, 'Bearer wrong')).status).toBe(401);
    expect(h.findAgentActionChat).not.toHaveBeenCalled();
    expect(h.logAgentActionRefused).toHaveBeenCalledWith(expect.objectContaining({ tool: null, sessionId: null, status: 401 }));
  });
  it('400s an unknown tool or a bad chat id, and logs it', async () => {
    expect((await post({ sessionId: SESSION_ID, tool: 'purge_chat' })).status).toBe(400);
    expect(h.logAgentActionRefused).toHaveBeenLastCalledWith(
      expect.objectContaining({ tool: 'purge_chat', sessionId: SESSION_ID, status: 400 }),
    );
    expect((await post({ sessionId: 'nope', tool: 'list_routines' })).status).toBe(400);
    expect(h.runAgentAction).not.toHaveBeenCalled();
    expect(h.logAgentActionRefused).toHaveBeenCalledTimes(2);
  });
  it('a write without a matching staff approval is refused with 403, logged, and never runs; a read needs none', async () => {
    h.claimAgentApproval.mockRejectedValue(
      new ApiError({
        code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
        status: 403,
        message: 'No staff member approved this edit_alert call on its card',
      }),
    );
    const response = await post({
      sessionId: SESSION_ID,
      toolUseId: 'toolu_1',
      tool: 'edit_alert',
      input: { alertId: 'x', action: 'clear' },
    });
    expect(response.status).toBe(403);
    expect((await response.json()).error).toMatch(/No staff member approved/);
    expect(h.runAgentAction).not.toHaveBeenCalled();
    expect(h.logAgentActionRefused).toHaveBeenCalledWith(expect.objectContaining({ tool: 'edit_alert', status: 403 }));
    expect((await post({ sessionId: SESSION_ID, tool: 'list_routines' })).status).toBe(200);
    expect(h.claimAgentApproval).toHaveBeenCalledTimes(1);
  });
  it('runs a new chat or a delete only with a staff approval for that exact call', async () => {
    const calls = [
      { tool: 'launch_chat', input: { message: 'Audit the brand campaign' } },
      { tool: 'delete_routine', input: { routineId: 'r', name: 'Weekly check' } },
      { tool: 'delete_chat', input: { sessionId: 's' } },
      { tool: 'delete_alert', input: { alertId: 'a' } },
    ];
    for (const { tool, input } of calls) {
      expect((await post({ sessionId: SESSION_ID, toolUseId: `toolu_${tool}`, tool, input })).status).toBe(200);
      expect(h.claimAgentApproval).toHaveBeenLastCalledWith({
        workspaceId: 'zernio',
        sessionId: SESSION_ID,
        toolUseId: `toolu_${tool}`,
        tool,
        input,
      });
      expect(h.runAgentAction).toHaveBeenLastCalledWith(
        expect.objectContaining({ caller: expect.objectContaining({ approvedBy: APPROVER }), request: { tool, input } }),
      );
    }
    h.claimAgentApproval.mockRejectedValue(
      new ApiError({
        code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
        status: 403,
        message: 'No staff member approved this delete_chat call on its card',
      }),
    );
    h.runAgentAction.mockClear();
    expect((await post({ sessionId: SESSION_ID, toolUseId: 'toolu_x', tool: 'delete_chat', input: { sessionId: 's' } })).status).toBe(403);
    expect(h.runAgentAction).not.toHaveBeenCalled();
  });
  it('404s a chat Madison does not have, or one staff deleted, and logs the refusal', async () => {
    h.findAgentActionChat.mockResolvedValue(null);
    expect((await post({ sessionId: SESSION_ID, tool: 'list_routines' })).status).toBe(404);
    expect(h.runAgentAction).not.toHaveBeenCalled();
    expect(h.logAgentActionRefused).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'list_routines', sessionId: SESSION_ID, status: 404 }),
    );
  });
  it('403s, and logs, when the person the agent would act for may not use this Madison', async () => {
    h.findAgentActionChat.mockResolvedValue(chat({ userEmail: 'someone@example.com', senderEmail: null }));
    expect((await post({ sessionId: SESSION_ID, tool: 'list_routines' })).status).toBe(403);
    h.findAgentActionChat.mockResolvedValue(chat({ senderEmail: 'someone@example.com' }));
    expect((await post({ sessionId: SESSION_ID, tool: 'create_routine' })).status).toBe(403);
    expect(h.runAgentAction).not.toHaveBeenCalled();
    expect(h.logAgentActionRefused).toHaveBeenLastCalledWith(
      expect.objectContaining({ tool: 'create_routine', staffEmail: 'someone@example.com', ownerEmail: OWNER, status: 403 }),
    );
  });
  it('409s, and logs, while the message the turn answers has not reached the web app', async () => {
    h.findAgentActionChat.mockResolvedValue(chat({ synced: false, senderEmail: null }));
    const response = await post({ sessionId: SESSION_ID, messageSeq: 9, tool: 'edit_alert' });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/not reached the web app yet/);
    expect(h.runAgentAction).not.toHaveBeenCalled();
    expect(h.logAgentActionRefused).toHaveBeenCalledWith(expect.objectContaining({ tool: 'edit_alert', status: 409 }));
  });
  it('409s a write in a scheduled, unattended run, but lets it read', async () => {
    h.findAgentActionChat.mockResolvedValue(chat({ unattended: true }));
    for (const tool of ['create_routine', 'edit_routine', 'edit_alert', 'launch_chat', 'delete_routine', 'delete_chat', 'delete_alert']) {
      expect((await post({ sessionId: SESSION_ID, tool })).status).toBe(409);
    }
    expect(h.runAgentAction).not.toHaveBeenCalled();
    expect((await post({ sessionId: SESSION_ID, tool: 'list_routines' })).status).toBe(200);
  });
  it("answers a tool's refusal with its status and reason", async () => {
    h.runAgentAction.mockRejectedValue(
      new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'No such alert', param: 'alertId' }),
    );
    const response = await post({ sessionId: SESSION_ID, tool: 'edit_alert', input: { alertId: 'x', action: 'clear' } });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: 'No such alert', param: 'alertId' });
  });
});
