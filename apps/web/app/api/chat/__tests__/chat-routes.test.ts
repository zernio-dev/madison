import { FAKE_SECRETS, fakeSecretsIn, leaksIn } from '@madison/errors/leaks';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  findChatSession: vi.fn(),
  createChatSession: vi.fn(),
  listChatSessions: vi.fn(),
  readChatSession: vi.fn(),
  sendChatMessage: vi.fn(),
  setChatMode: vi.fn(),
  rewindChatSession: vi.fn(),
  resolveAgentRequest: vi.fn(),
  recordAgentApproval: vi.fn(),
  withdrawAgentApproval: vi.fn(),
  withdrawAgentApprovalForRequest: vi.fn(),
  interruptAgentSession: vi.fn(),
  readAgentSessionRuntime: vi.fn(),
  readAgentProvider: vi.fn(),
  openAgentEventStream: vi.fn(),
  isOpen: vi.fn(async () => true),
  openAgentChatImage: vi.fn(),
  renameChatSession: vi.fn(),
  removeChatSession: vi.fn(),
  purgeChatSession: vi.fn(),
  restoreDeletedChatSession: vi.fn(),
  listDeletedChatSessions: vi.fn(),
  decideAgentStaged: vi.fn(),
  brainPublished: vi.fn(),
  createChatRoutine: vi.fn(),
  updateChatRoutine: vi.fn(),
  setChatRoutineEnabled: vi.fn(),
  removeChatRoutine: vi.fn(),
  runChatRoutine: vi.fn(),
  purgeDeletedChatRoutine: vi.fn(),
  restoreDeletedChatRoutine: vi.fn(),
  listDeletedChatRoutines: vi.fn(),
  createChatFollowup: vi.fn(),
  listChatFollowups: vi.fn(),
  readChatCatalog: vi.fn(),
  readChatReport: vi.fn(),
}));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi, openSessionLook: async () => h.isOpen }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
vi.mock('@madison/core/madison/repositories/chat.repository', () => ({ findChatSession: h.findChatSession }));
// The chat backend is the real seam (chat/agent-backend.ts), over madison-agentd's mocked client.
vi.mock('@madison/core/madison/services/agent-client', () => ({
  createAgentSession: vi.fn(),
  sendAgentMessage: vi.fn(),
  openAgentEventStream: h.openAgentEventStream,
  openAgentChatImage: h.openAgentChatImage,
  resolveAgentRequest: h.resolveAgentRequest,
  readAgentSessionRuntime: h.readAgentSessionRuntime,
  readAgentProvider: h.readAgentProvider,
  interruptAgentSession: h.interruptAgentSession,
  closeAgentSession: vi.fn(),
  reopenAgentSession: vi.fn(),
  purgeAgentSession: vi.fn(),
  decideAgentStaged: h.decideAgentStaged,
}));
vi.mock('@madison/core/madison', async () => {
  const { requireStaffApi: _guard, findChatSession: _find, ...services } = h;
  return {
    ...(await vi.importActual<typeof import('@madison/core/madison/chat/agent-backend')>('@madison/core/madison/chat/agent-backend')),
    ...(await vi.importActual<typeof import('@madison/core/madison/chat/contract')>('@madison/core/madison/chat/contract')),
    ...(await vi.importActual<typeof import('@madison/core/madison/chat/routine-draft')>('@madison/core/madison/chat/routine-draft')),
    ...services,
  };
});

import { closeAfter } from '@/libs/chat/close-after';
import { GET as readReport } from '../../reports/chat/[id]/route';
import { GET as readCatalog } from '../catalog/route';
import { DELETE as deleteRoutine, PATCH as updateRoutine } from '../routines/[id]/route';
import { POST as restoreRoutine } from '../routines/[id]/restore/route';
import { POST as runRoutine } from '../routines/[id]/run/route';
import { GET as listDeletedRoutines } from '../routines/deleted/route';
import { POST as createRoutine } from '../routines/route';
import { GET as listFollowups, POST as createFollowup } from '../sessions/[id]/followups/route';
import { POST as interrupt } from '../sessions/[id]/interrupt/route';
import { POST as sendMessage } from '../sessions/[id]/messages/route';
import { POST as setMode } from '../sessions/[id]/mode/route';
import { POST as respond } from '../sessions/[id]/respond/route';
import { POST as restoreSession } from '../sessions/[id]/restore/route';
import { POST as rewind } from '../sessions/[id]/rewind/route';
import { GET as readRuntime } from '../sessions/[id]/runtime/route';
import { DELETE as deleteSession, GET as readSession, PATCH as renameSession } from '../sessions/[id]/route';
import { POST as decideStaged } from '../sessions/[id]/staged/route';
import { GET as readImage } from '../sessions/[id]/images/[messageId]/[index]/route';
import { GET as stream } from '../sessions/[id]/stream/route';
import { GET as listDeleted } from '../sessions/deleted/route';
import { GET as listSessions, POST as createSession } from '../sessions/route';

const WORKSPACE = 'zernio';
const STAFF = { userId: 'u1', email: 'mia@example.com', name: 'Mia', image: null, workspaceId: WORKSPACE };
const SESSION_ID = '65f0000000000000000000ab';
const ROUTINE_ID = '65f0000000000000000000d1';
const MESSAGE_ID = '65f0000000000000000000ef';
const BASE = 'https://madison.test/api/chat';
/** A change comes from a page of the app. */
const PAGE = { host: 'madison.test', origin: 'https://madison.test' };
const segment = (id = SESSION_ID) => ({ params: Promise.resolve({ id }) });
const json = (path: string, body: unknown, method = 'POST') =>
  new NextRequest(`${BASE}${path}`, { method, headers: { ...PAGE, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const message = ({
  text = 'What changed?',
  images = [],
  messageId = MESSAGE_ID,
}: { text?: string; images?: File[]; messageId?: string | null } = {}) => {
  const form = new FormData();
  if (messageId) form.set('messageId', messageId);
  form.set('text', text);
  for (const image of images) form.append('images', image);
  return sendMessage(new NextRequest(`${BASE}/sessions/${SESSION_ID}/messages`, { method: 'POST', headers: PAGE, body: form }), segment());
};
const png = (bytes = 8) => new File([new Uint8Array(bytes)], 'shot.png', { type: 'image/png' });
const signedOut = () => new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in with Zernio first' });

beforeEach(() => {
  vi.resetAllMocks();
  h.requireStaffApi.mockResolvedValue(STAFF);
  h.findChatSession.mockResolvedValue({ id: SESSION_ID });
  h.withdrawAgentApproval.mockResolvedValue(undefined);
  h.withdrawAgentApprovalForRequest.mockResolvedValue(undefined);
});

describe('chat sessions', () => {
  it("lists a page of the workspace's sessions and 400s a limit over the cap", async () => {
    h.listChatSessions.mockResolvedValue({ items: [], total: 0 });
    const response = await listSessions(new NextRequest(`${BASE}/sessions?limit=10&skip=20`));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(h.listChatSessions).toHaveBeenCalledWith({ workspaceId: WORKSPACE, limit: 10, skip: 20 });
    expect((await listSessions(new NextRequest(`${BASE}/sessions?limit=500`))).status).toBe(400);
  });
  it('narrows the list to the runs of one routine', async () => {
    h.listChatSessions.mockResolvedValue({ items: [], total: 0 });
    expect((await listSessions(new NextRequest(`${BASE}/sessions?routineId=${ROUTINE_ID}`))).status).toBe(200);
    expect(h.listChatSessions).toHaveBeenCalledWith({ workspaceId: WORKSPACE, limit: 50, skip: 0, routineId: ROUTINE_ID });
    expect((await listSessions(new NextRequest(`${BASE}/sessions?routineId=nope`))).status).toBe(400);
  });
  it('creates a session owned by the logged-in staff member, in default mode unless told otherwise', async () => {
    h.createChatSession.mockResolvedValue({ id: SESSION_ID });
    const response = await createSession(json('/sessions', {}));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ session: { id: SESSION_ID } });
    expect(h.createChatSession).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      userEmail: 'mia@example.com',
      permissionMode: 'default',
      model: undefined,
      title: undefined,
    });
    expect((await createSession(json('/sessions', { permissionMode: 'bypassPermissions' }))).status).toBe(400);
  });
  it('relays the 503 of an unconfigured agent as JSON', async () => {
    h.createChatSession.mockRejectedValue(
      new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503, message: 'MADISON_AGENT_URL is not configured' }),
    );
    const response = await createSession(json('/sessions', {}));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: 'MADISON_AGENT_URL is not configured' });
  });
  it('answers an unexpected failure with a 500 that names nothing inside', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.listChatSessions.mockRejectedValue(new Error(Object.values(FAKE_SECRETS).join(' | ')));
    const response = await listSessions(new NextRequest(`${BASE}/sessions`));
    expect(response.status).toBe(500);
    const { error } = (await response.json()) as { error: string };
    expect(error).toMatch(/^Something went wrong in Madison\. Try again in a minute\. \(Error ID: [2-9A-Z]{8}\)$/);
    expect([...leaksIn(error), ...fakeSecretsIn(error)]).toEqual([]);
    const id = /Error ID: (\w+)/.exec(error)![1]!;
    expect(log.mock.calls.flat().join('\n')).toContain(`error ${id} chat/sessions:`);
    log.mockRestore();
  });
  it('reads a session with its stored events after a seq, 404 when unknown, 400 on a foreign id', async () => {
    h.readChatSession.mockResolvedValue({ session: { id: SESSION_ID }, events: [] });
    expect((await readSession(new NextRequest(`${BASE}/sessions/${SESSION_ID}?after=40`), segment())).status).toBe(200);
    expect(h.readChatSession).toHaveBeenCalledWith({ workspaceId: WORKSPACE, sessionId: SESSION_ID, after: 40, limit: 500 });
    h.readChatSession.mockResolvedValue(null);
    expect((await readSession(new NextRequest(`${BASE}/sessions/${SESSION_ID}`), segment())).status).toBe(404);
    expect((await readSession(new NextRequest(`${BASE}/sessions/latest`), segment('latest'))).status).toBe(400);
  });
});

describe('chat rename and delete', () => {
  const remove = (id = SESSION_ID) =>
    deleteSession(new NextRequest(`${BASE}/sessions/${id}`, { method: 'DELETE', headers: PAGE }), segment(id));
  it('renames a chat to the trimmed title, 400 for an empty one, 404 for a chat that is not there', async () => {
    h.renameChatSession.mockResolvedValue(true);
    const response = await renameSession(json(`/sessions/${SESSION_ID}`, { title: '  Brand pause ' }, 'PATCH'), segment());
    expect(await response.json()).toEqual({ title: 'Brand pause' });
    expect(h.renameChatSession).toHaveBeenCalledWith({ workspaceId: WORKSPACE, sessionId: SESSION_ID, title: 'Brand pause' });
    expect((await renameSession(json(`/sessions/${SESSION_ID}`, { title: '   ' }, 'PATCH'), segment())).status).toBe(400);
    h.renameChatSession.mockResolvedValue(false);
    expect((await renameSession(json(`/sessions/${SESSION_ID}`, { title: 'Gone' }, 'PATCH'), segment())).status).toBe(404);
  });
  it('deletes a chat, 404 for one that is not there, 400 on a foreign id', async () => {
    h.removeChatSession.mockResolvedValue(true);
    expect((await remove()).status).toBe(200);
    expect(h.removeChatSession).toHaveBeenCalledWith({ workspaceId: WORKSPACE, sessionId: SESSION_ID });
    h.removeChatSession.mockResolvedValue(false);
    expect((await remove()).status).toBe(404);
    expect((await remove('mine')).status).toBe(400);
    expect(h.purgeChatSession).not.toHaveBeenCalled();
  });
  it('deletes a chat for good with permanent=true, 404 for one that is not there', async () => {
    const purge = () =>
      deleteSession(new NextRequest(`${BASE}/sessions/${SESSION_ID}?permanent=true`, { method: 'DELETE', headers: PAGE }), segment());
    h.purgeChatSession.mockResolvedValue(true);
    expect((await purge()).status).toBe(200);
    expect(h.purgeChatSession).toHaveBeenCalledWith({ workspaceId: WORKSPACE, sessionId: SESSION_ID, allow: expect.any(Function) });
    expect(h.removeChatSession).not.toHaveBeenCalled();
    h.purgeChatSession.mockResolvedValue(false);
    expect((await purge()).status).toBe(404);
  });
  it('restores a chat from Deleted, 404 when it is not there, and passes on a 409 when Madison no longer has it', async () => {
    const restore = () =>
      restoreSession(new NextRequest(`${BASE}/sessions/${SESSION_ID}/restore`, { method: 'POST', headers: PAGE }), segment());
    h.restoreDeletedChatSession.mockResolvedValue(true);
    expect((await restore()).status).toBe(200);
    expect(h.restoreDeletedChatSession).toHaveBeenCalledWith({ workspaceId: WORKSPACE, sessionId: SESSION_ID });
    h.restoreDeletedChatSession.mockResolvedValue(false);
    expect((await restore()).status).toBe(404);
    h.restoreDeletedChatSession.mockRejectedValue(
      new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'Madison no longer has this conversation' }),
    );
    expect((await restore()).status).toBe(409);
  });
  it('lists the chats in Deleted for the workspace, and only for staff', async () => {
    const page = { items: [{ id: SESSION_ID, deletedAt: '2026-12-01T10:00:00.000Z', purgeAt: '2026-12-31T10:00:00.000Z' }] };
    h.listDeletedChatSessions.mockResolvedValue(page);
    const response = await listDeleted();
    expect(await response.json()).toEqual(page);
    expect(h.listDeletedChatSessions).toHaveBeenCalledWith({ workspaceId: WORKSPACE, mayPurge: expect.any(Function) });
    // An install of one workspace: each person who may log in deletes for good.
    expect(h.listDeletedChatSessions.mock.calls[0]![0].mayPurge({ userEmail: 'ana@example.com' })).toBe(true);
    h.requireStaffApi.mockRejectedValue(signedOut());
    expect((await listDeleted()).status).toBe(401);
  });
});

describe('chat turn', () => {
  it('sends a message as the logged-in staff member under the id the browser minted, and answers 202 with its seq', async () => {
    h.sendChatMessage.mockResolvedValue({ messageId: MESSAGE_ID, seq: 7 });
    const response = await message();
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ messageId: MESSAGE_ID, seq: 7 });
    expect(h.sendChatMessage).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      sessionId: SESSION_ID,
      messageId: MESSAGE_ID,
      text: 'What changed?',
      images: [],
      userEmail: 'mia@example.com',
      later: expect.any(Function),
    });
  });
  it('passes the attached files on as raw bytes, an image alone being a message', async () => {
    h.sendChatMessage.mockResolvedValue({ messageId: MESSAGE_ID, seq: 7 });
    expect((await message({ text: '', images: [new File([new Uint8Array([1, 2, 3])], 'a.png'), png(2)] })).status).toBe(202);
    expect(h.sendChatMessage.mock.calls[0][0].images).toEqual([Buffer.from([1, 2, 3]), Buffer.from([0, 0])]);
  });
  it('400s a message with neither text nor image, more than five images, or no 24-hex messageId', async () => {
    expect((await message({ text: '  ' })).status).toBe(400);
    expect((await message({ images: Array.from({ length: 6 }, () => png()) })).status).toBe(400);
    expect((await message({ messageId: null })).status).toBe(400);
    expect((await message({ messageId: 'first' })).status).toBe(400);
    expect((await sendMessage(json(`/sessions/${SESSION_ID}/messages`, { text: 'json is not accepted' }), segment())).status).toBe(400);
    expect(h.sendChatMessage).not.toHaveBeenCalled();
  });
  it('413s images that total over 4 MB together, and takes exactly 4 MB', async () => {
    h.sendChatMessage.mockResolvedValue({ messageId: MESSAGE_ID, seq: 7 });
    const half = 2 * 1024 * 1024;
    expect((await message({ images: [png(half), png(half + 1)] })).status).toBe(413);
    expect(h.sendChatMessage).not.toHaveBeenCalled();
    expect((await message({ images: [png(half), png(half)] })).status).toBe(202);
  });
  it('404s a message to an unknown session and relays the 409 of a turn already running', async () => {
    h.sendChatMessage.mockResolvedValue(null);
    expect((await message()).status).toBe(404);
    h.sendChatMessage.mockRejectedValue(
      new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'a turn is running' }),
    );
    expect((await message()).status).toBe(409);
  });
  it('answers a request with the resolution of its kind, signed with the staff email', async () => {
    const resolution = { kind: 'plan', decision: 'reject', feedback: 'Keep the budget' };
    expect((await respond(json(`/sessions/${SESSION_ID}/respond`, { requestId: 'req_1', resolution }), segment())).status).toBe(200);
    expect(h.resolveAgentRequest).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      requestId: 'req_1',
      resolution,
      userEmail: 'mia@example.com',
    });
    expect((await respond(json(`/sessions/${SESSION_ID}/respond`, { requestId: '../jobs', resolution }), segment())).status).toBe(400);
    expect(h.recordAgentApproval).not.toHaveBeenCalled();
  });
  it('records an Allow on a permission card, with the input it showed, before madison-agentd hears it', async () => {
    const order: string[] = [];
    const approval = { workspaceId: WORKSPACE, sessionId: SESSION_ID, toolUseId: 'toolu_1' };
    h.recordAgentApproval.mockImplementation(async () => {
      order.push('record');
      return approval;
    });
    h.resolveAgentRequest.mockImplementation(async () => {
      order.push('resolve');
    });
    const allow = { kind: 'permission', decision: 'allow', shownInput: { alertId: 'x', action: 'clear' } };
    expect((await respond(json(`/sessions/${SESSION_ID}/respond`, { requestId: 'req_1', resolution: allow }), segment())).status).toBe(200);
    expect(h.recordAgentApproval).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      sessionId: SESSION_ID,
      requestId: 'req_1',
      approvedBy: 'mia@example.com',
      shownInput: { alertId: 'x', action: 'clear' },
    });
    expect(order).toEqual(['record', 'resolve']);
    expect(h.withdrawAgentApproval).not.toHaveBeenCalled();
  });
  it('sends nothing when recording fails, and withdraws the approval when the answer does not reach madison-agentd', async () => {
    const allow = { kind: 'permission', decision: 'allow', shownInput: {} };
    h.recordAgentApproval.mockRejectedValue(
      new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'This card no longer matches' }),
    );
    expect((await respond(json(`/sessions/${SESSION_ID}/respond`, { requestId: 'req_1', resolution: allow }), segment())).status).toBe(409);
    expect(h.resolveAgentRequest).not.toHaveBeenCalled();
    const approval = { workspaceId: WORKSPACE, sessionId: SESSION_ID, toolUseId: 'toolu_1' };
    h.recordAgentApproval.mockResolvedValue(approval);
    h.resolveAgentRequest.mockRejectedValue(
      new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: 502, message: 'madison-agentd is unreachable' }),
    );
    expect((await respond(json(`/sessions/${SESSION_ID}/respond`, { requestId: 'req_1', resolution: allow }), segment())).status).toBe(502);
    expect(h.withdrawAgentApproval).toHaveBeenCalledWith(approval);
  });
  it('a Deny withdraws any unused approval for the card first, and is sent even if that fails', async () => {
    const deny = { kind: 'permission', decision: 'deny' };
    expect((await respond(json(`/sessions/${SESSION_ID}/respond`, { requestId: 'req_1', resolution: deny }), segment())).status).toBe(200);
    expect(h.withdrawAgentApprovalForRequest).toHaveBeenCalledWith({ workspaceId: WORKSPACE, sessionId: SESSION_ID, requestId: 'req_1' });
    expect(h.recordAgentApproval).not.toHaveBeenCalled();
    h.withdrawAgentApprovalForRequest.mockRejectedValue(new Error('db down'));
    expect((await respond(json(`/sessions/${SESSION_ID}/respond`, { requestId: 'req_1', resolution: deny }), segment())).status).toBe(200);
    expect(h.resolveAgentRequest).toHaveBeenCalledTimes(2);
  });
  it('switches the mode, 404 for a chat that is not there, and interrupts the turn', async () => {
    h.setChatMode.mockResolvedValue({ permissionMode: 'plan' });
    const response = await setMode(json(`/sessions/${SESSION_ID}/mode`, { permissionMode: 'plan' }), segment());
    expect(await response.json()).toEqual({ permissionMode: 'plan' });
    expect((await setMode(json(`/sessions/${SESSION_ID}/mode`, { permissionMode: 'acceptEdits' }), segment())).status).toBe(400);
    h.setChatMode.mockResolvedValue(null);
    expect((await setMode(json(`/sessions/${SESSION_ID}/mode`, { permissionMode: 'plan' }), segment())).status).toBe(404);
    expect((await interrupt(json(`/sessions/${SESSION_ID}/interrupt`, {}), segment())).status).toBe(200);
    expect(h.interruptAgentSession).toHaveBeenCalledWith({ sessionId: SESSION_ID });
  });
  it("says the chat's runtime and the runtime of new chats; null for what the agent does not say; 404 for a chat that is not there", async () => {
    const read = async () => readRuntime(new NextRequest(`${BASE}/sessions/${SESSION_ID}/runtime`), segment());
    h.readAgentSessionRuntime.mockResolvedValue('claude');
    h.readAgentProvider.mockResolvedValue({ provider: { running: 'codex' }, codexLogin: null });
    expect(await (await read()).json()).toEqual({ runtime: 'claude', newChats: 'codex' });
    expect(h.readAgentSessionRuntime).toHaveBeenCalledWith({ sessionId: SESSION_ID });
    h.readAgentSessionRuntime.mockRejectedValue(new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503, message: 'down' }));
    h.readAgentProvider.mockResolvedValue({ provider: null, codexLogin: null });
    const unknown = await read();
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toEqual({ runtime: null, newChats: null });
    h.findChatSession.mockResolvedValue(null);
    expect((await read()).status).toBe(404);
  });
  it('takes the chat back to before a message, relays a refusal as it is, and 404s a chat that is not there', async () => {
    h.rewindChatSession.mockResolvedValue({ seq: 12 });
    const response = await rewind(json(`/sessions/${SESSION_ID}/rewind`, { messageId: MESSAGE_ID }), segment());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ seq: 12 });
    expect(h.rewindChatSession).toHaveBeenCalledWith({ workspaceId: WORKSPACE, sessionId: SESSION_ID, messageId: MESSAGE_ID });
    expect((await rewind(json(`/sessions/${SESSION_ID}/rewind`, { messageId: 'nope' }), segment())).status).toBe(400);
    const onceMore = (ifNothingDone: unknown) =>
      rewind(json(`/sessions/${SESSION_ID}/rewind`, { messageId: MESSAGE_ID, ifNothingDone }), segment());
    expect((await onceMore('yes')).status).toBe(400);
    expect((await onceMore(true)).status).toBe(200);
    const message = { workspaceId: WORKSPACE, sessionId: SESSION_ID, messageId: MESSAGE_ID };
    expect(h.rewindChatSession).toHaveBeenLastCalledWith({ ...message, ifNothingDone: true });
    const old = 'Madison cannot go back to this message: it has no record of where the conversation stood before it.';
    h.rewindChatSession.mockRejectedValue(new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: old }));
    const refused = await rewind(json(`/sessions/${SESSION_ID}/rewind`, { messageId: MESSAGE_ID }), segment());
    expect(refused.status).toBe(409);
    expect(JSON.stringify(await refused.json())).toContain(old);
    h.rewindChatSession.mockResolvedValue(null);
    expect((await rewind(json(`/sessions/${SESSION_ID}/rewind`, { messageId: MESSAGE_ID }), segment())).status).toBe(404);
  });
  it('pipes the agent stream through from the seq asked for, tied to the browser connection', async () => {
    h.openAgentEventStream.mockResolvedValue(new Response('id: 41\nevent: turn.completed\ndata: {}\n\n'));
    const request = new NextRequest(`${BASE}/sessions/${SESSION_ID}/stream?after=40`);
    const response = await stream(request, segment());
    expect(response.headers.get('Content-Type')).toBe('text/event-stream; charset=utf-8');
    expect(response.headers.get('Cache-Control')).toBe('no-cache, no-transform');
    expect(await response.text()).toBe('id: 41\nevent: turn.completed\ndata: {}\n\n');
    expect(h.openAgentEventStream).toHaveBeenCalledWith({ sessionId: SESSION_ID, after: 40, signal: request.signal });
    expect((await stream(new NextRequest(`${BASE}/sessions/${SESSION_ID}/stream?after=-1`), segment())).status).toBe(400);
  });
  it('ends the relay cleanly before the platform limit, and cancels the agent stream', async () => {
    let cancelled = false;
    const upstream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('id: 1\n\n'));
      },
      cancel() {
        cancelled = true;
      },
    });
    expect(await new Response(closeAfter(upstream, 20)).text()).toBe('id: 1\n\n\n\nevent: rotate\ndata: {}\n\n');
    expect(cancelled).toBe(true);
  });
  it('ends the relay when the person may not read it any more, and goes on when nobody can tell', async () => {
    vi.useFakeTimers();
    try {
      let cancelled = false;
      const upstream = new ReadableStream<Uint8Array>({ cancel: () => void (cancelled = true) });
      const stays = vi.fn(async () => true);
      const text = new Response(closeAfter(upstream, 285_000, stays)).text();
      await vi.advanceTimersByTimeAsync(30_000);
      stays.mockRejectedValueOnce(new Error('no database'));
      await vi.advanceTimersByTimeAsync(30_000);
      expect([stays.mock.calls.length, cancelled]).toEqual([2, false]);
      stays.mockResolvedValueOnce(false);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await text).toBe('\n\nevent: rotate\ndata: {}\n\n');
      expect(cancelled).toBe(true);
      await vi.advanceTimersByTimeAsync(300_000);
      expect(stays).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
  it('ends the stream at its next look after a log out, and not when the look fails', async () => {
    vi.useFakeTimers();
    try {
      let cancelled = false;
      h.openAgentEventStream.mockResolvedValue(new Response(new ReadableStream({ cancel: () => void (cancelled = true) })));
      const text = (await stream(new NextRequest(`${BASE}/sessions/${SESSION_ID}/stream`), segment())).text();
      await vi.advanceTimersByTimeAsync(30_000);
      h.isOpen.mockRejectedValueOnce(new TypeError('no answer'));
      await vi.advanceTimersByTimeAsync(30_000);
      expect([h.isOpen.mock.calls.length, cancelled]).toEqual([2, false]);
      h.isOpen.mockResolvedValueOnce(false);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(cancelled).toBe(true);
      expect(await text).toBe('\n\nevent: rotate\ndata: {}\n\n');
    } finally {
      vi.useRealTimers();
    }
  });
  it('ends quietly when the browser leaves before the agent answers', async () => {
    const browser = new AbortController();
    h.openAgentEventStream.mockImplementation(async () => {
      browser.abort();
      throw new DOMException('The operation was aborted', 'AbortError');
    });
    const response = await stream(new NextRequest(`${BASE}/sessions/${SESSION_ID}/stream`, { signal: browser.signal }), segment());
    expect(response.status).toBe(499);
  });
  it('asks the agent nothing about a chat the workspace does not have', async () => {
    h.findChatSession.mockResolvedValue(null);
    expect((await stream(new NextRequest(`${BASE}/sessions/${SESSION_ID}/stream`), segment())).status).toBe(404);
    expect((await interrupt(json(`/sessions/${SESSION_ID}/interrupt`, {}), segment())).status).toBe(404);
    expect(
      (
        await respond(
          json(`/sessions/${SESSION_ID}/respond`, { requestId: 'req_1', resolution: { kind: 'plan', decision: 'approve' } }),
          segment(),
        )
      ).status,
    ).toBe(404);
    expect((await decideStaged(json(`/sessions/${SESSION_ID}/staged`, { decision: 'approve' }), segment())).status).toBe(404);
    expect(h.findChatSession).toHaveBeenCalledWith({}, { workspaceId: WORKSPACE, sessionId: SESSION_ID });
    expect(h.openAgentEventStream).not.toHaveBeenCalled();
    expect(h.interruptAgentSession).not.toHaveBeenCalled();
    expect(h.resolveAgentRequest).not.toHaveBeenCalled();
    expect(h.decideAgentStaged).not.toHaveBeenCalled();
  });
  it('does nothing for someone logged out', async () => {
    h.requireStaffApi.mockRejectedValue(signedOut());
    expect((await message()).status).toBe(401);
    expect((await stream(new NextRequest(`${BASE}/sessions/${SESSION_ID}/stream`), segment())).status).toBe(401);
    expect(h.sendChatMessage).not.toHaveBeenCalled();
    expect(h.openAgentEventStream).not.toHaveBeenCalled();
  });
});

describe('chat images', () => {
  const imageSegment = ({ id = SESSION_ID, messageId = MESSAGE_ID, index = '0' } = {}) => ({
    params: Promise.resolve({ id, messageId, index }),
  });
  const read = (parts: Parameters<typeof imageSegment>[0] = {}) =>
    readImage(new Request(`${BASE}/sessions/x/images/y/0`), imageSegment(parts));
  const png = () => new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { 'Content-Type': 'image/png' } });

  it('sends the image of a chat of the workspace, with headers that let it run and load nothing', async () => {
    h.openAgentChatImage.mockResolvedValue(png());
    const response = await read({ index: '3' });
    expect(response.status).toBe(200);
    expect(h.openAgentChatImage).toHaveBeenCalledWith({ sessionId: SESSION_ID, messageId: MESSAGE_ID, index: 3 });
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Security-Policy')).toContain('sandbox');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  });
  it('asks for nobody who is logged out, and for no chat of another workspace', async () => {
    h.requireStaffApi.mockRejectedValue(signedOut());
    expect((await read()).status).toBe(401);
    h.requireStaffApi.mockResolvedValue(STAFF);
    h.findChatSession.mockResolvedValue(null);
    expect((await read()).status).toBe(404);
    expect(h.findChatSession).toHaveBeenCalledWith({}, { workspaceId: WORKSPACE, sessionId: SESSION_ID });
    expect(h.openAgentChatImage).not.toHaveBeenCalled();
  });
  it('rejects every id and index that is not one before it asks the agent', async () => {
    for (const messageId of ['..', '../x', 'A'.repeat(24), `${MESSAGE_ID}.png`, `${MESSAGE_ID}\0`, '']) {
      expect((await read({ messageId })).status, messageId).toBe(404);
    }
    for (const index of ['5', '-1', '00', '1.5', '0/../1', 'x', '']) expect((await read({ index })).status, index).toBe(404);
    expect((await read({ id: '../x' })).status).toBe(400);
    expect(h.openAgentChatImage).not.toHaveBeenCalled();
  });
  it('is a 404 where the agent keeps no such image, and sends nothing that is not an image', async () => {
    h.openAgentChatImage.mockRejectedValue(new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'image not found' }));
    expect((await read()).status).toBe(404);
    h.openAgentChatImage.mockResolvedValue(new Response('<script>alert(1)</script>', { headers: { 'Content-Type': 'text/html' } }));
    expect((await read()).status).toBe(404);
  });
});

describe('chat staged knowledge edits', () => {
  it("approves or rejects them in the staff member's name, and 400s anything else", async () => {
    const decide = (body: object) => decideStaged(json(`/sessions/${SESSION_ID}/staged`, body), segment());
    const about = { sessionId: SESSION_ID, userEmail: 'mia@example.com' };
    // The set-up notes a publish. The files are published also when it cannot.
    h.brainPublished.mockRejectedValueOnce(new Error('no database')).mockResolvedValue(undefined);
    expect((await decide({ decision: 'approve', seen: { version: 'v1', files: {} } })).status).toBe(200);
    expect(h.brainPublished).toHaveBeenLastCalledWith(SESSION_ID, expect.any(Function));
    expect(h.decideAgentStaged).toHaveBeenLastCalledWith({ ...about, decision: 'approve', seen: 'v1' });
    // A card from before the versions: the agent service answers with the set as it is now.
    expect((await decide({ decision: 'approve', seen: { version: null, files: {} } })).status).toBe(200);
    expect(h.decideAgentStaged).toHaveBeenLastCalledWith({ ...about, decision: 'approve', seen: '' });
    h.brainPublished.mockClear();
    expect((await decide({ decision: 'reject', seen: { version: 'v1', files: {} } })).status).toBe(200);
    expect(h.brainPublished).not.toHaveBeenCalled();
    expect(h.decideAgentStaged).toHaveBeenLastCalledWith({ ...about, decision: 'reject' });
    // A page from before the versions sends none.
    h.decideAgentStaged.mockClear();
    const old = await decide({ decision: 'approve' });
    expect([old.status, (await old.json()).error]).toEqual([409, expect.stringContaining('Nothing was published. Reload the page')]);
    expect(h.decideAgentStaged).not.toHaveBeenCalled();
    expect((await decideStaged(json(`/sessions/${SESSION_ID}/staged`, { decision: 'merge' }), segment())).status).toBe(400);
  });
});

describe('chat routines', () => {
  const draft = { name: 'Weekly CPA', prompt: 'Report CPA' };
  it('saves a routine whole, with its scope and schedule, under whoever wrote it', async () => {
    h.createChatRoutine.mockResolvedValue({ id: ROUTINE_ID });
    const schedule = { every: 'week', weekday: 1, hour: 8, timeZone: 'Europe/Madrid' };
    expect((await createRoutine(json('/routines', { ...draft, schedule, thread: 'same' }))).status).toBe(201);
    expect(h.createChatRoutine).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      draft: { ...draft, scope: null, schedule, thread: 'same', enabled: true },
      userEmail: 'mia@example.com',
    });
    expect((await createRoutine(json('/routines', { ...draft, schedule: { ...schedule, weekday: undefined } }))).status).toBe(400);
  });
  it('pauses with `enabled` alone, and takes no half routine', async () => {
    h.updateChatRoutine.mockClear();
    h.setChatRoutineEnabled.mockResolvedValueOnce({ id: ROUTINE_ID }).mockResolvedValueOnce(null);
    const patch = async (body: unknown) =>
      (await updateRoutine(json(`/routines/${ROUTINE_ID}`, body, 'PATCH'), segment(ROUTINE_ID))).status;
    expect(await patch({ enabled: false })).toBe(200);
    expect(h.setChatRoutineEnabled).toHaveBeenCalledWith({ workspaceId: WORKSPACE, routineId: ROUTINE_ID, enabled: false });
    expect(await patch({ enabled: false })).toBe(404);
    expect(await patch({ enabled: false, prompt: 'Only a text' })).toBe(400);
    expect(await patch({})).toBe(400);
    expect(h.updateChatRoutine).not.toHaveBeenCalled();
  });
  it('404s an update or a delete of a routine that is not there', async () => {
    h.updateChatRoutine.mockResolvedValue(null);
    expect((await updateRoutine(json(`/routines/${ROUTINE_ID}`, draft, 'PATCH'), segment(ROUTINE_ID))).status).toBe(404);
    expect(h.updateChatRoutine).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE, editor: STAFF.email }));
    h.removeChatRoutine.mockResolvedValue(false);
    expect(
      (await deleteRoutine(new NextRequest(`${BASE}/routines/${ROUTINE_ID}`, { method: 'DELETE', headers: PAGE }), segment(ROUTINE_ID)))
        .status,
    ).toBe(404);
    expect(h.removeChatRoutine).toHaveBeenCalledWith({ workspaceId: WORKSPACE, routineId: ROUTINE_ID });
  });
  it('moves a routine to Deleted; deletes it for good only with permanent=true', async () => {
    const remove = (query = '') =>
      deleteRoutine(new NextRequest(`${BASE}/routines/${ROUTINE_ID}${query}`, { method: 'DELETE', headers: PAGE }), segment(ROUTINE_ID));
    h.removeChatRoutine.mockResolvedValue(true);
    expect((await remove()).status).toBe(200);
    expect(h.purgeDeletedChatRoutine).not.toHaveBeenCalled();
    h.purgeDeletedChatRoutine.mockResolvedValue(true);
    expect((await remove('?permanent=true')).status).toBe(200);
    expect(h.purgeDeletedChatRoutine).toHaveBeenCalledWith({ workspaceId: WORKSPACE, routineId: ROUTINE_ID, allow: expect.any(Function) });
    expect(h.removeChatRoutine).toHaveBeenCalledTimes(1);
    h.purgeDeletedChatRoutine.mockResolvedValue(false);
    expect((await remove('?permanent=true')).status).toBe(404);
  });
  it('restores a routine from Deleted, 404 when it is not there', async () => {
    const restore = () =>
      restoreRoutine(new NextRequest(`${BASE}/routines/${ROUTINE_ID}/restore`, { method: 'POST', headers: PAGE }), segment(ROUTINE_ID));
    h.restoreDeletedChatRoutine.mockResolvedValue(true);
    expect((await restore()).status).toBe(200);
    expect(h.restoreDeletedChatRoutine).toHaveBeenCalledWith({ workspaceId: WORKSPACE, routineId: ROUTINE_ID });
    h.restoreDeletedChatRoutine.mockResolvedValue(false);
    expect((await restore()).status).toBe(404);
    h.restoreDeletedChatRoutine.mockRejectedValue(
      new ApiError({ code: ErrorCodes.USAGE_LIMIT_REACHED, status: 409, message: 'Delete one, then try again.' }),
    );
    const full = await restore();
    expect([full.status, JSON.stringify(await full.json())]).toEqual([409, expect.stringContaining('Delete one, then try again.')]);
  });
  it('lists the routines in Deleted for the workspace, and only for staff', async () => {
    const page = {
      items: [{ id: ROUTINE_ID, name: 'Weekly check', deletedAt: '2026-12-01T10:00:00.000Z', purgeAt: '2026-12-31T10:00:00.000Z' }],
    };
    h.listDeletedChatRoutines.mockResolvedValue(page);
    expect(await (await listDeletedRoutines()).json()).toEqual(page);
    expect(h.listDeletedChatRoutines).toHaveBeenCalledWith({ workspaceId: WORKSPACE, mayPurge: expect.any(Function) });
    h.requireStaffApi.mockRejectedValue(signedOut());
    expect((await listDeletedRoutines()).status).toBe(401);
  });
  it('runs a routine for whoever clicked, with other dates for that run only', async () => {
    h.runChatRoutine.mockResolvedValue({ id: SESSION_ID });
    const dates = { from: '2026-10-01', to: '2026-10-07' };
    const response = await runRoutine(json(`/routines/${ROUTINE_ID}/run`, { dates, timeZone: 'Europe/Madrid' }), segment(ROUTINE_ID));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ session: { id: SESSION_ID } });
    expect(h.runChatRoutine).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      routineId: ROUTINE_ID,
      userEmail: 'mia@example.com',
      dates,
      timeZone: 'Europe/Madrid',
      later: expect.any(Function),
    });
    h.runChatRoutine.mockResolvedValue(null);
    expect((await runRoutine(json(`/routines/${ROUTINE_ID}/run`, {}), segment(ROUTINE_ID))).status).toBe(404);
  });
  it('sets a follow-up in a chat for a time ahead, lists them, and 404s a chat that is not there', async () => {
    const at = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    h.createChatFollowup.mockResolvedValueOnce({ id: ROUTINE_ID }).mockResolvedValueOnce(null);
    expect(
      (
        await createFollowup(
          json(`/sessions/${SESSION_ID}/followups`, { at, timeZone: 'Europe/Madrid', note: 'Did CPA recover?' }),
          segment(),
        )
      ).status,
    ).toBe(201);
    expect(h.createChatFollowup).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      sessionId: SESSION_ID,
      draft: { at, timeZone: 'Europe/Madrid', note: 'Did CPA recover?' },
      userEmail: 'mia@example.com',
    });
    expect((await createFollowup(json(`/sessions/${SESSION_ID}/followups`, { at, timeZone: 'Europe/Madrid' }), segment())).status).toBe(
      404,
    );
    expect(
      (
        await createFollowup(
          json(`/sessions/${SESSION_ID}/followups`, { at: '2020-01-01T00:00:00Z', timeZone: 'Europe/Madrid' }),
          segment(),
        )
      ).status,
    ).toBe(400);
    h.listChatFollowups.mockResolvedValue({ items: [] });
    expect(await (await listFollowups(new NextRequest(`${BASE}/sessions/${SESSION_ID}/followups`), segment())).json()).toEqual({
      items: [],
    });
    h.findChatSession.mockResolvedValue(null);
    expect((await listFollowups(new NextRequest(`${BASE}/sessions/${SESSION_ID}/followups`), segment())).status).toBe(404);
  });
});

describe('chat catalog', () => {
  it('hands staff what / and @ can name for their workspace, uncached', async () => {
    const catalog = { commands: [], references: [] };
    h.readChatCatalog.mockResolvedValue(catalog);
    const response = await readCatalog();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(catalog);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(h.readChatCatalog).toHaveBeenCalledWith({ workspaceId: WORKSPACE });
  });
  it('reads nothing for someone who is not staff', async () => {
    h.requireStaffApi.mockRejectedValue(
      new ApiError({
        code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
        status: 403,
        message: 'This account is not on this Madison’s list. Log in with another account, or ask its admin.',
      }),
    );
    expect((await readCatalog()).status).toBe(403);
    expect(h.readChatCatalog).not.toHaveBeenCalled();
  });
});

describe('chat reports as JSON', () => {
  const REPORT_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
  const read = (id: string) => readReport(new Request(`https://madison.test/api/reports/chat/${id}`), segment(id));

  it('answers the report of the staff workspace, never cached', async () => {
    h.readChatReport.mockResolvedValue({ id: REPORT_ID, title: 'Weekly report' });
    const response = await read(REPORT_ID);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: REPORT_ID, title: 'Weekly report' });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(h.readChatReport).toHaveBeenCalledWith({ workspaceId: WORKSPACE, reportId: REPORT_ID });
  });

  it('404s an unknown report and 400s an id that is not 24 lowercase hex', async () => {
    h.readChatReport.mockResolvedValue(null);
    expect((await read(REPORT_ID)).status).toBe(404);
    expect((await read('AAAAAAAAAAAAAAAAAAAAAAAA')).status).toBe(400);
    expect(h.readChatReport).toHaveBeenCalledTimes(1);
  });

  it('lets only logged-in staff read it', async () => {
    h.requireStaffApi.mockRejectedValue(signedOut());
    expect((await read(REPORT_ID)).status).toBe(401);
    expect(h.readChatReport).not.toHaveBeenCalled();
  });
});
