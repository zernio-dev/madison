import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { withRequestWorkspace } from '@madison/core/db/client';
import {
  AD_CHANGE_CALL_MS,
  agentBackend,
  chatsInCloud,
  OBJECT_CALL_MS,
  STAGED_BRAIN_CALL_MS,
  setCloudChatObjects,
  UNREAD_MAX,
  type WorkspaceChatObject,
} from '../chat/agent-backend';

const store = vi.hoisted(() => ({ publish: vi.fn() }));
vi.mock('../brain/store', () => ({ brainStore: async () => store }));

const SESSION = '65f0000000000000000000ab';

/** A socket as a Worker's `Response.webSocket`: the test plays the object's side. */
class FakeSocket {
  readonly sent: string[] = [];
  accepted = false;
  closed = false;
  private listeners = new Map<string, Array<(event: { data: unknown; reason?: string }) => void>>();
  accept() {
    this.accepted = true;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    // As a Worker's socket: one from a fetch must be accepted first.
    if (!this.accepted) throw new Error('accept() before close()');
    this.closed = true;
  }
  addEventListener(type: string, listener: (event: { data: unknown; reason?: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string, data?: unknown, reason?: string) {
    for (const listener of this.listeners.get(type) ?? []) listener({ data, ...(reason === undefined ? {} : { reason }) });
  }
}

const event = (seq: number, type = 'assistant.message', sessionId = SESSION) =>
  JSON.stringify({ seq, sessionId, ts: '2026-12-21T10:00:00.000Z', type, payload: { messageId: `m${seq}`, content: [] } });

function fakeObject() {
  const socket = new FakeSocket();
  const requests: Request[] = [];
  const object = {
    sendMessage: vi.fn(),
    chatImage: vi.fn(),
    answerCard: vi.fn(),
    answerQuestion: vi.fn(),
    answerPlan: vi.fn(),
    setChatMode: vi.fn(),
    setChatModel: vi.fn(),
    rewindChat: vi.fn(),
    writeTitle: vi.fn(),
    draftRule: vi.fn(),
    interruptChat: vi.fn(),
    closeChat: vi.fn(),
    chatRuntime: vi.fn(),
    purgeChat: vi.fn(),
    adChanges: vi.fn(),
    decideAdChange: vi.fn(),
    adChangeResults: vi.fn(),
    prepareAdChanges: vi.fn(),
    startAdChanges: vi.fn(),
    stopAdChanges: vi.fn(),
    stagedBrain: vi.fn(),
    stagedBrainDecided: vi.fn(),
    brainRun: vi.fn(),
    fetch: vi.fn(async (request: Request) => {
      requests.push(request);
      return { status: 101, webSocket: socket, body: null } as unknown as Response;
    }),
  };
  return { object, socket, requests };
}

let fake: ReturnType<typeof fakeObject>;
const named: string[] = [];

beforeEach(() => {
  fake = fakeObject();
  named.length = 0;
  setCloudChatObjects((workspaceId) => {
    named.push(workspaceId);
    return fake.object as unknown as WorkspaceChatObject;
  });
});
afterEach(() => {
  setCloudChatObjects(null);
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const inW1 = <T>(run: () => Promise<T>) => withRequestWorkspace('w1', run, {});

async function read(body: ReadableStream<Uint8Array>, parts: number): Promise<string> {
  const reader = body.getReader();
  let text = '';
  for (let i = 0; i < parts; i++) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  return text;
}

describe('the chat backend', () => {
  it('is madison-agentd on a self-hosted install, where every chat feature is on', () => {
    setCloudChatObjects(null);
    expect(agentBackend().kind).toBe('self-hosted');
    expect(chatsInCloud()).toBe(false);
  });

  it('answers 503 in the cloud with no object binding, and never falls back to madison-agentd', () => {
    setCloudChatObjects(null);
    vi.stubEnv('MADISON_MODE', 'cloud');
    expect(() => agentBackend()).toThrow(expect.objectContaining({ status: 503 }));
  });

  it("is the object of the request's workspace, and outside a request it refuses", async () => {
    expect(() => agentBackend()).toThrow(expect.objectContaining({ status: 403 }));
    fake.object.sendMessage.mockResolvedValue({ ok: true, seq: 3 });
    const sent = await inW1(() =>
      agentBackend().sendMessage({ sessionId: SESSION, messageId: 'm1', text: 'Hi', images: [], userEmail: 'mia@example.com' }),
    );
    expect(sent).toEqual({ seq: 3 });
    expect(named).toEqual(['w1']);
    expect(fake.object.sendMessage).toHaveBeenCalledWith('w1', {
      chatId: SESSION,
      messageId: 'm1',
      text: 'Hi',
      images: [],
      userEmail: 'mia@example.com',
    });
    const held = { sessionId: SESSION, messageId: 'm2', text: 'Hi', images: [], onWorkspaceModel: true, userEmail: 'mia@example.com' };
    await inW1(() => agentBackend().sendMessage(held));
    expect(fake.object.sendMessage).toHaveBeenLastCalledWith('w1', expect.objectContaining({ messageId: 'm2', onWorkspaceModel: true }));
  });

  it('takes no message of an app: the agent there has no limits for one', async () => {
    const message = { sessionId: SESSION, messageId: 'm1', text: 'Hi', images: [], userEmail: 'mia@example.com', fromApp: 'Laptop' };
    await expect(inW1(() => agentBackend().sendMessage(message))).rejects.toThrow('self-hosted');
    expect(fake.object.sendMessage).not.toHaveBeenCalled();
  });

  it("gives the object's refusals their status", async () => {
    fake.object.sendMessage.mockResolvedValue({ ok: false, status: 409, message: 'Madison is busy' });
    const send = () =>
      inW1(() => agentBackend().sendMessage({ sessionId: SESSION, messageId: 'm1', text: 'Hi', images: [], userEmail: 'mia@example.com' }));
    await expect(send()).rejects.toMatchObject({ status: 409, message: 'Madison is busy' });
    fake.object.sendMessage.mockResolvedValue({ ok: false, status: 429, message: 'No more turns today' });
    await expect(send()).rejects.toMatchObject({ status: 429 });
    fake.object.sendMessage.mockResolvedValue({ ok: false, status: 503, message: 'Madison is restarting' });
    await expect(send()).rejects.toMatchObject({ status: 503, code: 'temporarily_unavailable', message: 'Madison is restarting' });
  });

  it('sends the bytes of an image, and gives one back or its 404', async () => {
    fake.object.sendMessage.mockResolvedValue({ ok: true, seq: 1 });
    const images = [{ data: 'AAEC', mediaType: 'image/png' as const }];
    await inW1(() => agentBackend().sendMessage({ sessionId: SESSION, messageId: 'm1', text: '', images, userEmail: 'mia@example.com' }));
    expect(fake.object.sendMessage.mock.calls[0]![1].images).toEqual([new Uint8Array([0, 1, 2])]);
    fake.object.chatImage.mockResolvedValue({ ok: true, mediaType: 'image/png', data: new Uint8Array([0, 1, 2]) });
    const open = () => inW1(() => agentBackend().openImage({ sessionId: SESSION, messageId: 'm1', index: 0 }));
    const image = await open();
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(new Uint8Array([0, 1, 2]));
    expect(fake.object.chatImage).toHaveBeenCalledWith('w1', { chatId: SESSION, messageId: 'm1', index: 0 });
    fake.object.chatImage.mockResolvedValue({ ok: false, status: 404, message: 'Image not found' });
    await expect(open()).rejects.toMatchObject({ status: 404 });
  });

  it('sends an answer to a permission card with the member', async () => {
    fake.object.answerCard.mockResolvedValue({ ok: true });
    await inW1(() =>
      agentBackend().resolveRequest({
        sessionId: SESSION,
        requestId: 'card-1',
        resolution: { kind: 'permission', decision: 'deny', message: 'Not now' },
        userEmail: 'mia@example.com',
        userId: 'u1',
      }),
    );
    expect(fake.object.answerCard).toHaveBeenCalledWith('w1', {
      chatId: SESSION,
      cardId: 'card-1',
      allow: false,
      message: 'Not now',
      userId: 'u1',
      userEmail: 'mia@example.com',
    });
    fake.object.answerCard.mockResolvedValue({ ok: false, status: 404, message: 'No such card' });
    await expect(
      inW1(() =>
        agentBackend().resolveRequest({
          sessionId: SESSION,
          requestId: 'card-2',
          resolution: { kind: 'permission', decision: 'allow' },
          userEmail: 'mia@example.com',
          userId: 'u1',
        }),
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("sends a member's answers to a question card, and gives the object's refusal its status", async () => {
    const answers = { 'Which budget do you want?': 'Low' };
    const answer = () =>
      inW1(() =>
        agentBackend().resolveRequest({
          sessionId: SESSION,
          requestId: 'card-1',
          resolution: { kind: 'question', answers },
          userEmail: 'mia@example.com',
          userId: 'u1',
        }),
      );
    fake.object.answerQuestion.mockResolvedValue({ ok: true });
    await answer();
    expect(fake.object.answerQuestion).toHaveBeenCalledWith('w1', {
      chatId: SESSION,
      cardId: 'card-1',
      answers,
      userId: 'u1',
      userEmail: 'mia@example.com',
    });
    expect(fake.object.answerCard).not.toHaveBeenCalled();
    fake.object.answerQuestion.mockResolvedValue({ ok: false, status: 409, message: 'This card is already closed.' });
    await expect(answer()).rejects.toMatchObject({ status: 409, message: 'This card is already closed.' });
  });

  it('answers a plan card, and sets plan mode also for a chat that is created in it', async () => {
    fake.object.answerPlan.mockResolvedValue({ ok: true });
    fake.object.setChatMode.mockResolvedValue({ ok: true });
    const answer = (resolution: { decision: 'approve' } | { decision: 'reject'; feedback: string }) =>
      inW1(() =>
        agentBackend().resolveRequest({
          sessionId: SESSION,
          requestId: 'card-1',
          resolution: { kind: 'plan', ...resolution },
          userEmail: 'mia@example.com',
          userId: 'u1',
        }),
      );
    const card = { chatId: SESSION, cardId: 'card-1', userId: 'u1', userEmail: 'mia@example.com' };
    await answer({ decision: 'approve' });
    expect(fake.object.answerPlan).toHaveBeenCalledWith('w1', { ...card, approve: true });
    await answer({ decision: 'reject', feedback: 'Smaller' });
    expect(fake.object.answerPlan).toHaveBeenLastCalledWith('w1', { ...card, approve: false, feedback: 'Smaller' });

    expect(await inW1(() => agentBackend().setMode({ sessionId: SESSION, permissionMode: 'default' }))).toBe('default');
    const chat = { id: SESSION, userEmail: 'mia@example.com' };
    await inW1(() => agentBackend().createSession({ ...chat, permissionMode: 'default' }));
    expect(fake.object.setChatMode.mock.calls).toEqual([['w1', { chatId: SESSION, permissionMode: 'default' }]]);
    await inW1(() => agentBackend().createSession({ ...chat, permissionMode: 'plan' }));
    expect(fake.object.setChatMode).toHaveBeenLastCalledWith('w1', { chatId: SESSION, permissionMode: 'plan' });
    fake.object.setChatMode.mockResolvedValue({ ok: false, status: 400, message: 'Not a chat id.' });
    await expect(inW1(() => agentBackend().setMode({ sessionId: SESSION, permissionMode: 'plan' }))).rejects.toMatchObject({ status: 400 });
  });

  it('takes a chat back to before a message, and gives the reason when it cannot', async () => {
    const rewind = () => inW1(() => agentBackend().rewind({ sessionId: SESSION, messageId: 'm1' }));
    fake.object.rewindChat.mockResolvedValue({ ok: true, seq: 9 });
    expect(await rewind()).toEqual({ seq: 9 });
    expect(fake.object.rewindChat).toHaveBeenCalledWith('w1', { chatId: SESSION, messageId: 'm1' });
    await inW1(() => agentBackend().rewind({ sessionId: SESSION, messageId: 'm1', ifNothingDone: true }));
    expect(fake.object.rewindChat).toHaveBeenLastCalledWith('w1', { chatId: SESSION, messageId: 'm1', ifNothingDone: true });
    fake.object.rewindChat.mockResolvedValue({ ok: false, status: 404, message: 'This message is not in the chat any more.' });
    await expect(rewind()).rejects.toMatchObject({ status: 404 });
  });

  it('writes a title and a rule from words in the object, which gets no email', async () => {
    fake.object.writeTitle.mockResolvedValue({ ok: true, title: 'Meta CPA' });
    expect(await inW1(() => agentBackend().writeTitle({ sessionId: 'c1', text: 'Why?' }))).toBe('Meta CPA');
    expect(fake.object.writeTitle).toHaveBeenCalledWith('w1', { chatId: 'c1', text: 'Why?' });
    const words = { text: 'Twice the usual', customerId: '1', context: { platform: 'google' } };
    const draft = { rule: null, problem: 'No such metric.' };
    fake.object.draftRule.mockResolvedValue({ ok: true, draft });
    const write = () => inW1(() => agentBackend().draftRule({ ...words, userEmail: 'mia@example.com' }));
    expect(await write()).toEqual(draft);
    expect(fake.object.draftRule).toHaveBeenCalledWith('w1', words);
    fake.object.draftRule.mockResolvedValue({ ok: false, status: 409, message: 'Add your key.' });
    await expect(write()).rejects.toMatchObject({ status: 409, message: 'Add your key.' });
  });

  it('stops a deleted chat in the object, and keeps its events for a restore', async () => {
    fake.object.closeChat.mockResolvedValue(undefined);
    await inW1(() => agentBackend().closeSession({ sessionId: SESSION }));
    expect(fake.object.closeChat).toHaveBeenCalledWith('w1', SESSION);
    expect(fake.object.purgeChat).not.toHaveBeenCalled();
  });

  it("reads the chat's staged ad changes from the object, and a refusal keeps its status and words", async () => {
    const change = {
      id: 'a'.repeat(24),
      type: 'campaign_update',
      platform: 'google',
      adAccountId: '1',
      targetId: '2',
      targetName: 'Search',
      creates: false,
      createdAt: '2026-01-01T10:00:00.000Z',
      diff: [],
    };
    fake.object.adChanges.mockResolvedValue({ status: 200, body: { changes: [change] } });
    expect(await inW1(() => agentBackend().listAdChanges({ sessionId: SESSION }))).toEqual({ changes: [change], alsoIn: {} });
    const alsoIn = { [change.id]: ['chat-2'] };
    fake.object.adChanges.mockResolvedValue({ status: 200, body: { changes: [change], alsoIn } });
    expect(await inW1(() => agentBackend().listAdChanges({ sessionId: SESSION }))).toEqual({ changes: [change], alsoIn });
    // The chat's own changes show also when that part cannot be read.
    fake.object.adChanges.mockResolvedValue({ status: 200, body: { changes: [change], alsoIn: ['chat-2'] } });
    expect(await inW1(() => agentBackend().listAdChanges({ sessionId: SESSION }))).toEqual({ changes: [change], alsoIn: {} });
    fake.object.adChanges.mockResolvedValue({ status: 503, body: { error: 'Zernio is not connected for this workspace.' } });
    await expect(inW1(() => agentBackend().listAdChanges({ sessionId: SESSION }))).rejects.toMatchObject({
      status: 503,
      message: 'Zernio is not connected for this workspace.',
    });
    // Zernio refuses the login of the workspace: no 401, which is the person's own login for the page.
    fake.object.adChanges.mockResolvedValue({ status: 401, body: { error: 'Invalid API key' } });
    await expect(inW1(() => agentBackend().listAdChanges({ sessionId: SESSION }))).rejects.toMatchObject({
      status: 502,
      message: 'Zernio does not accept this Madison. Check Zernio in Settings.',
    });
    // An answer that is not a list of changes is not shown as one.
    fake.object.adChanges.mockResolvedValue({ status: 200, body: { changes: [{ id: 1 }] } });
    await expect(inW1(() => agentBackend().listAdChanges({ sessionId: SESSION }))).rejects.toMatchObject({ status: 502 });
  });

  it("decides a change in the object, of the chat named, with the route's owner check; no chat, no call", async () => {
    fake.object.decideAdChange.mockResolvedValue({ status: 200, body: { ok: true }, asked: true });
    const decide = (sessionId: string | null) =>
      inW1(() =>
        agentBackend().decideAdChange({
          sessionId,
          changeId: 'a'.repeat(24),
          decision: 'approve',
          userEmail: 'mia@example.com',
          owner: true,
          seen: 'v1',
        }),
      );
    expect(await decide(SESSION)).toEqual({ status: 200, body: { ok: true }, asked: true, change: null, changeStatus: null });
    expect(fake.object.decideAdChange).toHaveBeenCalledWith('w1', {
      chatId: SESSION,
      changeId: 'a'.repeat(24),
      decision: 'approve',
      owner: true,
      seen: 'v1',
    });
    await expect(decide(null)).rejects.toMatchObject({ status: 400 });
    expect(fake.object.decideAdChange).toHaveBeenCalledTimes(1);
  });

  it('reads the results of confirms from the object, and none from an object of before or of now that fails', async () => {
    const confirms = [{ chatId: SESSION, changeId: 'a'.repeat(24), jobId: 'job_1', batchId: null }];
    const read = () => inW1(() => agentBackend().adChangeResults({ confirms }));
    fake.object.adChangeResults.mockResolvedValue({ results: [{ changeId: 'a'.repeat(24), state: 'failed', reason: 'It failed.' }] });
    expect(await read()).toEqual([{ changeId: 'a'.repeat(24), state: 'failed', reason: 'It failed.' }]);
    expect(fake.object.adChangeResults).toHaveBeenCalledWith('w1', confirms);
    fake.object.adChangeResults.mockRejectedValue(new TypeError('The RPC receiver does not implement the method "adChangeResults".'));
    expect(await read()).toEqual([]);
  });

  it('prepares, starts and stops changes that were confirmed together in the object; one of before takes them one by one', async () => {
    const changes = [{ changeId: 'a'.repeat(24), seen: 'v1' }];
    const prepare = () =>
      inW1(() =>
        agentBackend().prepareAdChanges({ sessionId: SESSION, changes, userEmail: 'mia@example.com', userId: 'user-1', owner: true }),
      );
    fake.object.prepareAdChanges.mockResolvedValue({ prepared: { oneByOne: false, batchId: 'b1', accepted: [], refused: [] } });
    expect(await prepare()).toEqual({ batchId: 'b1', accepted: [], refused: [] });
    expect(fake.object.prepareAdChanges).toHaveBeenCalledWith('w1', { chatId: SESSION, userId: 'user-1', owner: true, changes });
    fake.object.prepareAdChanges.mockResolvedValue({ prepared: { oneByOne: true } });
    expect(await prepare()).toBeNull();
    // A refusal of the whole click is one of each change.
    const refusal = { status: 403, body: { error: 'This workspace is suspended.' } };
    fake.object.prepareAdChanges.mockResolvedValue({ refusal });
    expect(await prepare()).toEqual({ batchId: '', accepted: [], refused: [{ changeId: 'a'.repeat(24), ...refusal }] });
    fake.object.prepareAdChanges.mockRejectedValue(new TypeError('The RPC receiver does not implement the method "prepareAdChanges".'));
    expect(await prepare()).toBeNull();
    fake.object.prepareAdChanges.mockRejectedValue(new Error('Network connection lost.'));
    await expect(prepare()).rejects.toThrow('Network connection lost.');

    fake.object.startAdChanges.mockResolvedValue(true);
    await inW1(() => agentBackend().startAdChanges({ batchId: 'b1' }));
    expect(fake.object.startAdChanges).toHaveBeenCalledWith('w1', 'b1');
    const confirms = [{ chatId: SESSION, changeId: 'a'.repeat(24), batchId: 'b1' }];
    fake.object.stopAdChanges.mockResolvedValue(['a'.repeat(24)]);
    expect(await inW1(() => agentBackend().stopAdChanges({ confirms }))).toEqual(['a'.repeat(24)]);
    expect(fake.object.stopAdChanges).toHaveBeenCalledWith('w1', confirms);
  });

  it('takes the note of the app with a message, and no empty one', async () => {
    fake.object.sendMessage.mockResolvedValue({ ok: true, value: { seq: 3 } });
    const send = (note?: string) =>
      inW1(() =>
        agentBackend().sendMessage({ sessionId: SESSION, messageId: 'm1', text: 'Hi', images: [], userEmail: 'mia@example.com', note }),
      );
    await send('[Madison: done.]');
    expect(fake.object.sendMessage.mock.lastCall?.[1]).toMatchObject({ text: 'Hi', note: '[Madison: done.]' });
    await send();
    expect(fake.object.sendMessage.mock.lastCall?.[1]).not.toHaveProperty('note');
  });

  it('gives the object the model of a chat, also before its first message, and says what it runs on', async () => {
    fake.object.setChatModel.mockResolvedValue({ ok: true });
    const choice = { provider: 'gemini' as const, model: 'gemini-x' };
    await inW1(() => agentBackend().createSession({ id: SESSION, userEmail: 'mia@example.com', permissionMode: 'default', choice }));
    await inW1(() => agentBackend().setModel({ sessionId: SESSION, provider: 'gemini', model: null }));
    expect(fake.object.setChatModel.mock.calls).toEqual([
      ['w1', { chatId: SESSION, ...choice }],
      ['w1', { chatId: SESSION, provider: 'gemini', model: null }],
    ]);
    fake.object.setChatModel.mockResolvedValue({ ok: false, status: 409, message: 'This chat stays with its provider.' });
    await expect(inW1(() => agentBackend().setModel({ sessionId: SESSION, ...choice }))).rejects.toMatchObject({ status: 409 });
    fake.object.chatRuntime.mockResolvedValue({ runtime: 'gemini', newChats: 'claude', chosen: choice });
    expect(await inW1(() => agentBackend().readRuntimes({ sessionId: SESSION }))).toEqual({
      runtime: 'gemini',
      newChats: 'claude',
      chosen: choice,
    });
  });

  it('reads no runtime when the object fails, rather than failing the dialog', async () => {
    fake.object.chatRuntime.mockRejectedValue(new Error('down'));
    expect(await inW1(() => agentBackend().readRuntimes({ sessionId: SESSION }))).toEqual({ runtime: null, newChats: null, chosen: null });
  });

  it("relays the chat's socket as madison-agentd's SSE: this chat's events only, each once, in order", async () => {
    const abort = new AbortController();
    const response = await inW1(() => agentBackend().openEventStream({ sessionId: SESSION, after: 2, signal: abort.signal, userId: 'u1' }));
    expect(response.headers.get('Content-Type')).toBe('text/event-stream; charset=utf-8');
    const [request] = fake.requests;
    expect(request?.headers.get('Upgrade')).toBe('websocket');
    expect(request?.headers.get('x-madison-workspace')).toBe('w1');
    expect(request?.headers.get('x-madison-user')).toBe('u1');
    expect(request?.headers.get('x-madison-chat')).toBe(SESSION);
    expect(request?.headers.get('x-madison-after')).toBe('2');
    expect(fake.socket.accepted).toBe(true);
    fake.socket.emit('message', event(2));
    fake.socket.emit('message', event(3, 'assistant.message', '65f0000000000000000000cd'));
    fake.socket.emit('message', 'not json');
    fake.socket.emit('message', event(3, 'user.message'));
    fake.socket.emit('message', event(3, 'user.message'));
    fake.socket.emit('message', event(4, 'turn.completed'));
    const text = await read(response.body!, 2);
    expect(text).toBe(
      `id: 3\nevent: user.message\ndata: ${event(3, 'user.message')}\n\n` +
        `id: 4\nevent: turn.completed\ndata: ${event(4, 'turn.completed')}\n\n`,
    );
    abort.abort();
    expect(fake.socket.closed).toBe(true);
  });

  it('keeps a fixed amount for a browser that does not read, and the browser then gets each event once', async () => {
    const size = 50_000;
    const big = (seq: number) =>
      JSON.stringify({
        seq,
        sessionId: SESSION,
        ts: '2026-12-21T10:00:00.000Z',
        type: 'assistant.message',
        payload: { text: 'ü'.repeat(size / 2) },
      });
    const total = 100;
    const got: number[] = [];
    let after = 0;
    let streams = 0;
    for (let open = true; open && streams < 50; streams++) {
      const own = fakeObject();
      setCloudChatObjects(() => own.object as unknown as WorkspaceChatObject);
      const abort = new AbortController();
      const response = await inW1(() => agentBackend().openEventStream({ sessionId: SESSION, after, signal: abort.signal, userId: 'u1' }));
      // Nobody reads while the object sends all it has.
      for (let seq = after + 1; seq <= total; seq++) own.socket.emit('message', big(seq));
      open = own.socket.closed;
      if (!open) abort.abort();
      const text = await response.text();
      expect(new TextEncoder().encode(text).length).toBeLessThan(UNREAD_MAX + 2 * size);
      got.push(...[...text.matchAll(/^id: (\d+)$/gm)].map((match) => Number(match[1])));
      expect(/event: rotate\ndata: (.*)\n\n$/.exec(text)?.[1]).toBe(open ? JSON.stringify({ after: got.at(-1) }) : undefined);
      after = got.at(-1)!;
    }
    expect(streams).toBeGreaterThan(3);
    expect(got).toEqual(Array.from({ length: total }, (_, i) => i + 1));
  });

  it('never ends the stream of a browser that reads, and passes on that the object has more', async () => {
    const response = await inW1(() =>
      agentBackend().openEventStream({ sessionId: SESSION, after: 0, signal: new AbortController().signal, userId: 'u1' }),
    );
    const reader = response.body!.getReader();
    for (let seq = 1; seq <= 60; seq++) {
      const text = JSON.stringify({ ...JSON.parse(event(seq)), payload: { text: 'x'.repeat(50_000) } });
      fake.socket.emit('message', text);
      expect(new TextDecoder().decode((await reader.read()).value)).toContain(`id: ${seq}\n`);
    }
    expect(fake.socket.closed).toBe(false);
    fake.socket.emit('close', undefined, 'more');
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('\n\nevent: rotate\ndata: {"after":60}\n\n');
    expect((await reader.read()).done).toBe(true);
  });

  it('ends without that word when the socket drops', async () => {
    const response = await inW1(() =>
      agentBackend().openEventStream({ sessionId: SESSION, after: 0, signal: new AbortController().signal, userId: 'u1' }),
    );
    fake.socket.emit('close', undefined, 'closed');
    expect(await response.text()).toBe('');
  });

  it('fails the stream when the object does not upgrade it', async () => {
    fake.object.fetch.mockResolvedValue(new Response('no', { status: 400 }));
    await expect(
      inW1(() => agentBackend().openEventStream({ sessionId: SESSION, after: 0, signal: new AbortController().signal, userId: 'u1' })),
    ).rejects.toMatchObject({ status: 502 });
    // The person has the most chats open that the workspace streams.
    fake.object.fetch.mockResolvedValue(new Response('Too many open chats', { status: 429 }));
    await expect(
      inW1(() => agentBackend().openEventStream({ sessionId: SESSION, after: 0, signal: new AbortController().signal, userId: 'u1' })),
    ).rejects.toMatchObject({
      status: 429,
      message: 'You have too many chats open in Madison. Close some of them, and this chat goes on by itself.',
    });
  });
});

describe('a call of the object that hangs', () => {
  const never = () => new Promise<never>(() => {});
  const ERROR_TEXT = /^The workspace did not answer in time \((.+)\)\. .+ \(Error ID: [2-9A-Z]{8}\)$/;

  /** Runs `call` with fake timers past the limit: it must fail with a 504 in time, its text with an error id. */
  async function late(call: () => Promise<unknown>, ms = OBJECT_CALL_MS): Promise<{ status: number; message: string }> {
    vi.useFakeTimers();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    let settled = false;
    const failed = inW1(call)
      .then(
        () => {
          throw new Error('the call did not fail');
        },
        (error: { status: number; message: string }) => error,
      )
      .finally(() => (settled = true));
    // Not one moment before its limit.
    await vi.advanceTimersByTimeAsync(ms - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await failed;
    expect(error.status).toBe(504);
    expect(error.message).toMatch(ERROR_TEXT);
    // The log line has the same id, and says what hung.
    const id = /Error ID: ([2-9A-Z]{8})/.exec(error.message)?.[1];
    expect(logged.mock.calls.map(String).join('\n')).toContain(`error ${id} chat: `);
    return error;
  }

  it('ends every chat call with a plain error and an id, never a page that waits for ever', async () => {
    for (const method of ['sendMessage', 'answerCard', 'interruptChat', 'closeChat', 'purgeChat'] as const)
      fake.object[method].mockImplementation(never);
    const backend = () => agentBackend();
    const calls: Array<[string, () => Promise<unknown>]> = [
      [
        'sending the message',
        () => backend().sendMessage({ sessionId: SESSION, messageId: 'm1', text: 'Hi', images: [], userEmail: 'mia@example.com' }),
      ],
      [
        'answering the card',
        () =>
          backend().resolveRequest({
            sessionId: SESSION,
            requestId: 'c1',
            resolution: { kind: 'permission', decision: 'allow' },
            userEmail: 'mia@example.com',
            userId: 'u1',
          }),
      ],
      ['stopping the turn', () => backend().interrupt({ sessionId: SESSION })],
      ['closing the chat', () => backend().closeSession({ sessionId: SESSION })],
      ['deleting the chat', () => backend().purgeSession({ sessionId: SESSION })],
    ];
    for (const [what, call] of calls) expect((await late(call)).message).toContain(`(${what})`);
  });

  const isOwner = async () => true;
  it("ends the staged brain calls too: the Brain step's read, and a decision (the set's read waits longer)", async () => {
    fake.object.brainRun.mockImplementation(never);
    fake.object.stagedBrain.mockImplementation(never);
    expect((await late(() => agentBackend().brainRun({ workspaceId: 'w1', sessionId: SESSION }))).message).toContain(
      "(reading the Brain step's chat)",
    );
    const read = await late(
      () => agentBackend().decideStaged({ sessionId: SESSION, decision: 'reject', userEmail: 'mia@example.com', isOwner }),
      STAGED_BRAIN_CALL_MS,
    );
    expect(read.message).toContain('(reading the staged brain files)');

    // Telling the chat hangs twice: the person is told so, with the error id of the call that hung.
    fake.object.stagedBrain.mockResolvedValue({ ok: true, entries: [], files: [], version: 'm1', missing: ['knowledge/a.md'] });
    fake.object.stagedBrainDecided.mockImplementation(never);
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const telling = inW1(() =>
      agentBackend().decideStaged({ sessionId: SESSION, decision: 'reject', userEmail: 'mia@example.com', isOwner }),
    ).catch((error: { status: number; message: string }) => error);
    await vi.advanceTimersByTimeAsync(2 * OBJECT_CALL_MS);
    const told = (await telling) as { status: number; message: string };
    expect(told.status).toBe(503);
    expect(told.message).toMatch(
      /^The workspace did not answer in time \(telling the chat of the decision\)\. Try again\. \(Error ID: [2-9A-Z]{8}\)$/,
    );
    expect(fake.object.stagedBrainDecided).toHaveBeenCalledTimes(2);

    // After a publish: the person is told to reload the chat, never to approve again.
    fake.object.stagedBrainDecided.mockReset();
    fake.object.stagedBrainDecided.mockImplementation(never);
    fake.object.stagedBrain.mockResolvedValue({
      ok: true,
      entries: [{ path: 'knowledge/a.md', status: 'modified', base: 'e1' }],
      files: [['knowledge/a.md', new TextEncoder().encode('two\n')]],
      version: 'm1',
    });
    store.publish.mockResolvedValue({ id: 'v-9', added: 0, changed: 1, removed: 0 });
    const approving = inW1(() =>
      agentBackend().decideStaged({
        sessionId: SESSION,
        decision: 'approve',
        userEmail: 'mia@example.com',
        seen: { version: 'm1', files: {} },
        isOwner,
      }),
    ).catch((error: { status: number; message: string }) => error);
    await vi.advanceTimersByTimeAsync(2 * OBJECT_CALL_MS);
    const published = (await approving) as { status: number; message: string };
    expect(store.publish).toHaveBeenCalledTimes(1);
    expect(published.status).toBe(503);
    expect(published.message).toMatch(
      /^The workspace did not answer in time \(telling the chat of the decision\)\. The brain was published: reload the chat\. \(Error ID: [2-9A-Z]{8}\)$/,
    );

    // The first hangs, the retry answers: done.
    fake.object.stagedBrainDecided.mockReset();
    fake.object.stagedBrainDecided.mockImplementationOnce(never).mockResolvedValueOnce({ ok: true });
    vi.useFakeTimers();
    const done = inW1(() => agentBackend().decideStaged({ sessionId: SESSION, decision: 'reject', userEmail: 'mia@example.com', isOwner }));
    await vi.advanceTimersByTimeAsync(OBJECT_CALL_MS);
    await expect(done).resolves.toBeUndefined();
  });

  it('takes a decision whose object stopped as one that Zernio may have got', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const decide = () =>
      inW1(() =>
        agentBackend().decideAdChange({
          sessionId: SESSION,
          changeId: 'a'.repeat(24),
          decision: 'approve',
          userEmail: 'mia@example.com',
          owner: true,
        }),
      );
    fake.object.decideAdChange.mockRejectedValueOnce(new Error('Durable Object reset because its code was updated.'));
    expect(await decide()).toMatchObject({
      status: 502,
      asked: true,
      change: null,
      changeStatus: null,
      body: { error: expect.stringMatching(/^Madison did not answer\..+\(Error ID: /) },
    });
  });

  it('waits longer for the staged ad changes, which call Zernio; a late decision is still audited', async () => {
    fake.object.adChanges.mockImplementation(never);
    fake.object.decideAdChange.mockImplementation(never);
    const listed = await late(() => agentBackend().listAdChanges({ sessionId: SESSION }), AD_CHANGE_CALL_MS);
    expect(listed.message).toContain('(reading the staged ad changes)');
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const decided = inW1(() =>
      agentBackend().decideAdChange({
        sessionId: SESSION,
        changeId: 'a'.repeat(24),
        decision: 'approve',
        userEmail: 'mia@example.com',
        owner: true,
      }),
    );
    let settled = false;
    void decided.finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(AD_CHANGE_CALL_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    // Zernio may have been asked: the route writes the audit row (asked) and answers the 504 with its id.
    expect(await decided).toEqual({
      status: 504,
      body: { error: expect.stringMatching(ERROR_TEXT), code: 'temporarily_unavailable' },
      asked: true,
      change: null,
      changeStatus: null,
    });
  });

  it('leaves no timer behind a call that answers in time', async () => {
    vi.useFakeTimers();
    fake.object.sendMessage.mockResolvedValue({ ok: true, seq: 5 });
    fake.object.closeChat.mockRejectedValue(new Error('down'));
    await inW1(() =>
      agentBackend().sendMessage({ sessionId: SESSION, messageId: 'm1', text: 'Hi', images: [], userEmail: 'mia@example.com' }),
    );
    await expect(inW1(() => agentBackend().closeSession({ sessionId: SESSION }))).rejects.toThrow('down');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reads no runtime when the object hangs', async () => {
    fake.object.chatRuntime.mockImplementation(never);
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const read = inW1(() => agentBackend().readRuntimes({ sessionId: SESSION }));
    await vi.advanceTimersByTimeAsync(OBJECT_CALL_MS);
    expect(await read).toEqual({ runtime: null, newChats: null, chosen: null });
  });

  it('fails a stream that does not open in time, and closes the socket that comes too late', async () => {
    let open: (response: Response) => void = () => {};
    fake.object.fetch.mockImplementation(() => new Promise<Response>((resolve) => (open = resolve)));
    const error = await late(() =>
      agentBackend().openEventStream({ sessionId: SESSION, after: 0, signal: new AbortController().signal, userId: 'u1' }),
    );
    expect(error.message).toContain('(opening the chat)');
    open({ status: 101, webSocket: fake.socket, body: null } as unknown as Response);
    await vi.runAllTimersAsync();
    // Accepted first: a Worker's socket cannot be closed before.
    expect(fake.socket.accepted).toBe(true);
    expect(fake.socket.closed).toBe(true);
  });

  it('lets the next call through once the object answers again', async () => {
    fake.object.sendMessage.mockImplementationOnce(never).mockResolvedValue({ ok: true, seq: 4 });
    const send = () =>
      agentBackend().sendMessage({ sessionId: SESSION, messageId: 'm1', text: 'Hi', images: [], userEmail: 'mia@example.com' });
    await late(send);
    expect(await inW1(send)).toEqual({ seq: 4 });
  });
});
