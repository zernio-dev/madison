import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { withRequestWorkspace } from '@madison/core/db/client';
import { WorkspaceDeletedError } from '@madison/core/db/workspace-deleted';
import { logger } from '@madison/core/logger';
import { setCloudChatObjects, type WorkspaceChatObject } from '@madison/core/madison/chat/agent-backend';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  findChatSession: vi.fn(),
  updateChatSession: vi.fn(),
  recordAgentApproval: vi.fn(),
  resolveAgentRequest: vi.fn(),
  requireBearerSecret: vi.fn(),
  brainStore: vi.fn(),
  ownsWorkspace: vi.fn(),
  roleOf: vi.fn(),
  memberHasRight: vi.fn(),
  isOpen: vi.fn(async () => true),
}));
vi.mock('@madison/core/db/client', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  withWorkspace: (_workspaceId: string, run: (db: object) => unknown) => run({}),
}));
vi.mock('@madison/core/madison/members/members', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  roleOf: h.roleOf,
  memberHasRight: h.memberHasRight,
}));
vi.mock('@/libs/auth/workspace-owner', () => ({ ownsWorkspace: h.ownsWorkspace }));
// The brain store of the cloud (R2, with the workspace's caps): a chat's staged brain files are published through it.
vi.mock('@madison/core/madison/brain/store', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  brainStore: h.brainStore,
}));
vi.mock('@/libs/auth', () => ({
  staffWorkspaceId: ({ workspaceId }: { workspaceId: string }) => workspaceId,
  requireStaffApi: h.requireStaffApi,
  openSessionLook: async () => h.isOpen,
}));
vi.mock('@/libs/api/bearer', () => ({ requireBearerSecret: h.requireBearerSecret }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
vi.mock('@madison/core/madison/repositories/chat.repository', () => ({
  findChatSession: h.findChatSession,
  updateChatSession: h.updateChatSession,
}));
// The route wrapper opens the session's workspace (in the database in production); here it only names it, as it would.
vi.mock('@madison/core/madison/workspaces', () => ({
  withMadisonRequest: (workspaceId: string, run: () => Promise<unknown>) => withRequestWorkspace(workspaceId, run, {}),
}));
// madison-agentd must never be called in the cloud: any call fails the test.
vi.mock('@madison/core/madison/services/agent-client', async (actual) => {
  const real = await actual<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(real).map(([name, value]) => [
      name,
      typeof value === 'function' && /Agent/.test(name)
        ? () => {
            throw new Error(`madison-agentd called in the cloud: ${name}`);
          }
        : value,
    ]),
  );
});
vi.mock('@madison/core/madison/agent-actions/approvals', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  recordAgentApproval: h.recordAgentApproval,
}));

import { POST as decideAdChange } from '../../ad-changes/[changeId]/route';
import { GET as readZernioKey } from '../../internal/madison/zernio-key/route';
import { POST as agentEvents } from '../../internal/madison/agent-events/route';
import { GET as readImage } from '../sessions/[id]/images/[messageId]/[index]/route';
import { POST as interrupt } from '../sessions/[id]/interrupt/route';
import { POST as setMode } from '../sessions/[id]/mode/route';
import { POST as respond } from '../sessions/[id]/respond/route';
import { POST as rewind } from '../sessions/[id]/rewind/route';
import { GET as readRuntime } from '../sessions/[id]/runtime/route';
import { POST as decideStaged } from '../sessions/[id]/staged/route';
import { GET as readBrainRun } from '../../setup/brain/[id]/route';
import { GET as stream } from '../sessions/[id]/stream/route';

const SESSION = '65f0000000000000000000ab';
/** The staged set of most tests, as its card shows it. */
const SEEN = { version: 'm1', files: {} };
const BASE = 'https://cloud.madison.test/api/chat';
const segment = () => ({ params: Promise.resolve({ id: SESSION }) });
/** A POST from no page of this app. */
const post = (path: string, body: unknown) =>
  new NextRequest(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
/** A POST from a page of this app (its Origin is the app's host). */
const fromApp = (path: string, body: unknown) =>
  new NextRequest(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', origin: 'https://cloud.madison.test', host: 'cloud.madison.test' },
    body: JSON.stringify(body),
  });

let object: Record<
  | 'sendMessage'
  | 'chatImage'
  | 'answerCard'
  | 'setChatMode'
  | 'rewindChat'
  | 'interruptChat'
  | 'chatRuntime'
  | 'purgeChat'
  | 'fetch'
  | 'brainRun'
  | 'stagedBrain'
  | 'stagedBrainDecided',
  ReturnType<typeof vi.fn>
>;
const named: string[] = [];

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MADISON_MODE', 'cloud');
  vi.stubEnv('MADISON_AUTH', 'zernio');
  h.requireStaffApi.mockResolvedValue({ userId: 'u1', email: 'mia@example.com', name: 'Mia', image: null, workspaceId: 'w1' });
  h.findChatSession.mockResolvedValue({ id: SESSION });
  h.ownsWorkspace.mockResolvedValue(true);
  h.memberHasRight.mockResolvedValue(true);
  object = {
    sendMessage: vi.fn(),
    chatImage: vi.fn(),
    answerCard: vi.fn(),
    setChatMode: vi.fn(),
    rewindChat: vi.fn(),
    interruptChat: vi.fn(),
    chatRuntime: vi.fn(),
    purgeChat: vi.fn(),
    fetch: vi.fn(),
    brainRun: vi.fn(),
    stagedBrain: vi.fn(),
    stagedBrainDecided: vi.fn(),
  };
  named.length = 0;
  setCloudChatObjects((workspaceId) => {
    named.push(workspaceId);
    return object as unknown as WorkspaceChatObject;
  });
});
afterEach(() => {
  setCloudChatObjects(null);
  vi.unstubAllEnvs();
});

describe('the chat routes in the cloud', () => {
  it("interrupt and runtime go to the object of the session's workspace", async () => {
    object.interruptChat.mockResolvedValue(undefined);
    expect((await interrupt(fromApp(`/sessions/${SESSION}/interrupt`, {}), segment())).status).toBe(200);
    expect(object.interruptChat).toHaveBeenCalledWith('w1', SESSION);
    object.chatRuntime.mockResolvedValue({ runtime: 'claude', newChats: 'codex' });
    const runtime = await readRuntime(new NextRequest(`${BASE}/sessions/${SESSION}/runtime`), segment());
    expect(await runtime.json()).toEqual({ runtime: 'claude', newChats: 'codex' });
    expect(named).toEqual(['w1', 'w1']);
  });

  it("checks the chat is the workspace's before the object hears of it", async () => {
    h.findChatSession.mockResolvedValue(null);
    expect((await interrupt(fromApp(`/sessions/${SESSION}/interrupt`, {}), segment())).status).toBe(404);
    expect(object.interruptChat).not.toHaveBeenCalled();
  });

  it('answers a permission card through the object, with the member, and records no agent-action approval', async () => {
    object.answerCard.mockResolvedValue({ ok: true });
    const shownInput = { accountId: 'a1' };
    const answer = { requestId: 'card-1', resolution: { kind: 'permission', decision: 'allow', shownInput } };
    expect((await respond(fromApp(`/sessions/${SESSION}/respond`, answer), segment())).status).toBe(200);
    expect(object.answerCard).toHaveBeenCalledWith('w1', {
      chatId: SESSION,
      cardId: 'card-1',
      allow: true,
      userId: 'u1',
      userEmail: 'mia@example.com',
    });
    expect(h.recordAgentApproval).not.toHaveBeenCalled();
    object.answerCard.mockResolvedValue({ ok: false, status: 404, message: 'No such card' });
    expect((await respond(fromApp(`/sessions/${SESSION}/respond`, answer), segment())).status).toBe(404);
  });

  it("relays the object's events as the stream the browser reads", async () => {
    let listener: ((event: { data: unknown }) => void) | undefined;
    const socket = {
      accept: vi.fn(),
      send: vi.fn(),
      close: vi.fn(),
      addEventListener: (type: string, on: (event: { data: unknown }) => void) => {
        if (type === 'message') listener = on;
      },
    };
    object.fetch.mockResolvedValue({ status: 101, webSocket: socket, body: null });
    const response = await stream(new NextRequest(`${BASE}/sessions/${SESSION}/stream?after=4`), segment());
    expect(response.headers.get('Content-Type')).toBe('text/event-stream; charset=utf-8');
    const request = object.fetch.mock.calls[0]?.[0] as Request;
    expect(request.headers.get('x-madison-workspace')).toBe('w1');
    expect(request.headers.get('x-madison-after')).toBe('4');
    const event = {
      seq: 5,
      sessionId: SESSION,
      ts: '2026-12-21T10:00:00.000Z',
      type: 'turn.completed',
      payload: { status: 'success', result: null },
    };
    listener?.({ data: JSON.stringify(event) });
    const { value } = await response.body!.getReader().read();
    expect(new TextDecoder().decode(value)).toBe(`id: 5\nevent: turn.completed\ndata: ${JSON.stringify(event)}\n\n`);
  });

  it('goes on when one look at the member fails, and writes that in the log with no word of the error', async () => {
    vi.useFakeTimers();
    try {
      const socket = { accept: vi.fn(), send: vi.fn(), close: vi.fn(), addEventListener: vi.fn() };
      object.fetch.mockResolvedValue({ status: 101, webSocket: socket, body: null });
      h.roleOf.mockRejectedValueOnce(new TypeError('no answer for ana@example.org')).mockResolvedValue(null);
      const response = await stream(new NextRequest(`${BASE}/sessions/${SESSION}/stream`), segment());
      let ended = false;
      void response.text().finally(() => (ended = true));
      await vi.advanceTimersByTimeAsync(30_000);
      expect(ended).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith('[chat/stream] could not check the member', { error: 'TypeError' });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(ended).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['the person is no member any more', async () => null],
    ['the workspace is being deleted', async () => Promise.reject(new WorkspaceDeletedError())],
  ])('ends the stream at its next look when %s, and not while they are a member', async (_, gone) => {
    vi.useFakeTimers();
    try {
      const socket = { accept: vi.fn(), send: vi.fn(), close: vi.fn(), addEventListener: vi.fn() };
      object.fetch.mockResolvedValue({ status: 101, webSocket: socket, body: null });
      h.roleOf.mockResolvedValue('member');
      const response = await stream(new NextRequest(`${BASE}/sessions/${SESSION}/stream`), segment());
      let ended = false;
      const text = response.text().finally(() => (ended = true));
      await vi.advanceTimersByTimeAsync(30_000);
      expect(ended).toBe(false);
      expect(h.roleOf).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'w1', 'u1');
      h.roleOf.mockImplementation(gone);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(ended).toBe(true);
      expect(await text).toContain('event: rotate');
    } finally {
      vi.useRealTimers();
    }
  });

  it('publishes the brain files a chat staged through the brain store, in the name of the staff member who approved', async () => {
    const entries = [
      { path: 'knowledge/a.md', status: 'modified', base: 'e1' },
      { path: 'knowledge/old.md', status: 'deleted', base: 'e2' },
    ];
    object.stagedBrain.mockResolvedValue({
      ok: true,
      entries,
      files: [['knowledge/a.md', new TextEncoder().encode('two\n')]],
      version: 'm1',
    });
    object.stagedBrainDecided.mockResolvedValue({ ok: true });
    const publish = vi.fn().mockResolvedValue({ id: 'v-9', added: 0, changed: 1, removed: 1 });
    h.brainStore.mockResolvedValue({ publish });
    expect((await decideStaged(fromApp(`/sessions/${SESSION}/staged`, { decision: 'approve', seen: SEEN }), segment())).status).toBe(200);
    const change = publish.mock.calls[0]![0] as {
      writes: { path: string }[];
      deletes: string[];
      base: Record<string, string | null>;
      author: string;
      source: string;
    };
    expect(change.writes.map((w) => w.path)).toEqual(['knowledge/a.md']);
    expect(change.deletes).toEqual(['knowledge/old.md']);
    expect(change.base).toEqual({ 'knowledge/a.md': 'e1', 'knowledge/old.md': 'e2' });
    expect(change).toMatchObject({ author: 'mia@example.com', source: 'chat' });
    expect(object.stagedBrainDecided).toHaveBeenCalledWith('w1', {
      chatId: SESSION,
      decision: 'approve',
      userEmail: 'mia@example.com',
      id: 'v-9',
      version: 'm1',
      files: ['knowledge/a.md', 'knowledge/old.md'],
    });

    // A reject publishes nothing.
    publish.mockClear();
    expect((await decideStaged(fromApp(`/sessions/${SESSION}/staged`, { decision: 'reject' }), segment())).status).toBe(200);
    expect(publish).not.toHaveBeenCalled();
    expect(object.stagedBrainDecided).toHaveBeenLastCalledWith('w1', expect.objectContaining({ decision: 'reject', id: null }));

    // While the chat runs, the object refuses: nothing is published.
    object.stagedBrain.mockResolvedValue({ ok: false, status: 409, message: 'Madison is still working in this chat.' });
    expect((await decideStaged(fromApp(`/sessions/${SESSION}/staged`, { decision: 'approve', seen: SEEN }), segment())).status).toBe(409);
    expect(publish).not.toHaveBeenCalled();
  });

  it('keeps the files staged when the store refuses the publish, and needs a page of this app', async () => {
    const entries = [{ path: 'knowledge/a.md', status: 'modified', base: 'e1' }];
    object.stagedBrain.mockResolvedValue({ ok: true, entries, files: [['knowledge/a.md', new Uint8Array([1])]], version: 'm1' });
    const publish = vi
      .fn()
      .mockRejectedValue(new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'knowledge/a.md changed since' }));
    h.brainStore.mockResolvedValue({ publish });
    expect((await decideStaged(fromApp(`/sessions/${SESSION}/staged`, { decision: 'approve', seen: SEEN }), segment())).status).toBe(409);
    expect(object.stagedBrainDecided).not.toHaveBeenCalled();
    // A store with no publish (not the cloud's R2 store): 503, nothing decided.
    h.brainStore.mockResolvedValue({});
    expect((await decideStaged(fromApp(`/sessions/${SESSION}/staged`, { decision: 'approve', seen: SEEN }), segment())).status).toBe(503);
    expect(object.stagedBrainDecided).not.toHaveBeenCalled();
    // Published, but the object cannot be told (twice): the person is told so, not a plain error.
    h.brainStore.mockResolvedValue({ publish: vi.fn().mockResolvedValue({ id: 'v-4', added: 0, changed: 1, removed: 0 }) });
    object.stagedBrainDecided.mockRejectedValue(new Error('object reset'));
    const told = await decideStaged(fromApp(`/sessions/${SESSION}/staged`, { decision: 'approve', seen: SEEN }), segment());
    expect(told.status).toBe(503);
    expect(JSON.stringify(await told.json())).toContain('The brain was published');
    expect(object.stagedBrainDecided).toHaveBeenCalledTimes(2);
    // A staged file that could not be read as staged: no part of the set is published; a Reject still drops it.
    object.stagedBrainDecided.mockReset();
    object.stagedBrainDecided.mockResolvedValue({ ok: true });
    const partial = vi.fn();
    h.brainStore.mockResolvedValue({ publish: partial });
    object.stagedBrain.mockResolvedValue({
      ok: true,
      entries,
      files: [['knowledge/a.md', new Uint8Array([1])]],
      version: 'm1',
      missing: ['knowledge/b.md'],
    });
    const refusedPart = await decideStaged(fromApp(`/sessions/${SESSION}/staged`, { decision: 'approve', seen: SEEN }), segment());
    expect(refusedPart.status).toBe(409);
    expect(JSON.stringify(await refusedPart.json())).toContain('knowledge/b.md');
    expect(partial).not.toHaveBeenCalled();
    expect(object.stagedBrainDecided).not.toHaveBeenCalled();
    expect((await decideStaged(fromApp(`/sessions/${SESSION}/staged`, { decision: 'reject' }), segment())).status).toBe(200);
    expect(object.stagedBrainDecided).toHaveBeenCalledWith(
      'w1',
      expect.objectContaining({ decision: 'reject', files: ['knowledge/a.md', 'knowledge/b.md'] }),
    );
    // From anywhere but a page of this app: refused before the object hears of it.
    object.stagedBrain.mockClear();
    expect((await decideStaged(post(`/sessions/${SESSION}/staged`, { decision: 'approve' }), segment())).status).toBe(403);
    expect(object.stagedBrain).not.toHaveBeenCalled();
  });

  it('refuses a file that changed in the brain with a look at it, then publishes over exactly the version the person saw', async () => {
    object.stagedBrain.mockResolvedValue({
      ok: true,
      entries: [{ path: 'knowledge/a.md', status: 'modified', base: 'e1', sha256: 'f'.repeat(64) }],
      files: [['knowledge/a.md', new TextEncoder().encode('mine\n')]],
      version: 'm1',
    });
    object.stagedBrainDecided.mockResolvedValue({ ok: true });
    const publish = vi.fn().mockResolvedValue({ id: 'v-2', added: 0, changed: 1, removed: 0 });
    let etag = 'e2';
    h.brainStore.mockImplementation(async () => ({
      publish,
      list: async () => new Map([['knowledge/a.md', { path: 'knowledge/a.md', size: 7, modified: new Date(0), etag, sha256: null }]]),
      getAtMost: async () => new TextEncoder().encode('theirs\n'),
    }));
    const approve = (body: object) => decideStaged(fromApp(`/sessions/${SESSION}/staged`, { decision: 'approve', ...body }), segment());
    const refused = await approve({ seen: SEEN });
    expect(refused.status).toBe(409);
    const body = (await refused.json()) as {
      error: string;
      details: { conflict: { version: string; files: { now: string; diff: string }[] } };
    };
    expect(body.error).toContain('knowledge/a.md changed after Madison started this edit');
    expect(body.details.conflict).toMatchObject({ version: 'm1', files: [{ now: 'e2' }] });
    expect(body.details.conflict.files[0]!.diff).toContain('-theirs\n+mine');
    // Changed again since the person looked: another look, no publish.
    etag = 'e3';
    expect((await approve({ seen: { version: 'm1', files: { 'knowledge/a.md': 'e2' } } })).status).toBe(409);
    expect(publish).not.toHaveBeenCalled();
    expect(object.stagedBrainDecided).not.toHaveBeenCalled();
    expect((await approve({ seen: { version: 'm1', files: { 'knowledge/a.md': 'e3' } } })).status).toBe(200);
    expect((publish.mock.calls[0]![0] as { base: object }).base).toEqual({ 'knowledge/a.md': 'e3' });
    expect((await approve({ seen: { version: 'm1', files: { 'knowledge/a.md': 7 } } })).status).toBe(400);
    // A Discard from a comparison drops the set the person saw, not one that a turn staged since.
    object.stagedBrainDecided.mockClear();
    const reject = (version: string) =>
      decideStaged(fromApp(`/sessions/${SESSION}/staged`, { decision: 'reject', seen: { version, files: {} } }), segment());
    expect((await reject('m0')).status).toBe(409);
    expect(object.stagedBrainDecided).not.toHaveBeenCalled();
    expect((await reject('m1')).status).toBe(200);
  });

  it('publishes only the staged set that the person saw', async () => {
    object.stagedBrain.mockResolvedValue({
      ok: true,
      entries: [{ path: 'knowledge/a.md', status: 'added', base: null }],
      files: [['knowledge/a.md', new Uint8Array([1])]],
      version: 'm2',
    });
    object.stagedBrainDecided.mockResolvedValue({ ok: true });
    const publish = vi.fn().mockResolvedValue({ id: 'v-1', added: 1, changed: 0, removed: 0 });
    h.brainStore.mockResolvedValue({ publish });
    const approve = (body: object) => decideStaged(fromApp(`/sessions/${SESSION}/staged`, { decision: 'approve', ...body }), segment());
    // A page from before the version: it says to reload.
    const old = await approve({});
    expect(old.status).toBe(409);
    expect(JSON.stringify(await old.json())).toContain('Reload the page');
    for (const version of ['m1', null]) {
      const other = await approve({ seen: { version, files: {} } });
      expect(other.status).toBe(409);
      expect(JSON.stringify(await other.json())).toContain(version ? 'Look at them again' : 'Look at the edits again');
      // The object shows the set of now on the card when it hears another version.
      expect(object.stagedBrain).toHaveBeenLastCalledWith('w1', SESSION, version);
    }
    expect(publish).not.toHaveBeenCalled();
    expect((await approve({ seen: { version: 'm2', files: {} } })).status).toBe(200);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('publishes a removal of brain files for an owner only, and never one of CLAUDE.md', async () => {
    const removes = (path: string) =>
      object.stagedBrain.mockResolvedValue({ ok: true, entries: [{ path, status: 'deleted', base: 'e1' }], files: [], version: 'm1' });
    object.stagedBrainDecided.mockResolvedValue({ ok: true });
    const publish = vi.fn().mockResolvedValue({ id: 'v-1', added: 0, changed: 0, removed: 1 });
    let brain = new Map([['knowledge/a.md', { path: 'knowledge/a.md', size: 1, modified: new Date(0), etag: 'e1', sha256: null }]]);
    h.brainStore.mockImplementation(async () => ({ publish, list: async () => brain, getAtMost: async () => null }));
    const decide = (decision: string) => decideStaged(fromApp(`/sessions/${SESSION}/staged`, { decision, seen: SEEN }), segment());
    removes('knowledge/a.md');
    h.ownsWorkspace.mockResolvedValue(false);
    const refused = await decide('approve');
    expect(refused.status).toBe(403);
    expect(JSON.stringify(await refused.json())).toContain('Only the owner of the workspace');
    expect(publish).not.toHaveBeenCalled();
    // A member can still discard it, and publish it when the file is gone already.
    expect((await decide('reject')).status).toBe(200);
    brain = new Map();
    expect((await decide('approve')).status).toBe(200);
    publish.mockClear();
    h.ownsWorkspace.mockResolvedValue(true);
    brain = new Map([['knowledge/a.md', { path: 'knowledge/a.md', size: 1, modified: new Date(0), etag: 'e1', sha256: null }]]);
    expect((await decide('approve')).status).toBe(200);
    expect(publish.mock.calls[0]![0]).toMatchObject({ deletes: ['knowledge/a.md'] });
    publish.mockClear();
    brain = new Map([['CLAUDE.md', { path: 'CLAUDE.md', size: 1, modified: new Date(0), etag: 'e1', sha256: null }]]);
    removes('CLAUDE.md');
    expect((await decide('approve')).status).toBe(409);
    expect(publish).not.toHaveBeenCalled();
  });

  it("gives the Brain step its chat's state and staged files, from the object", async () => {
    const staged = [{ path: 'knowledge/a.md', status: 'added', additions: 1, deletions: 0, diff: '+a' }];
    const last = [{ type: 'error', payload: { code: 'cloud_notice', message: 'No credit left.' } }];
    object.brainRun.mockResolvedValue({ ok: true, status: 'idle', staged, version: 'm1', diffs: true, last });
    const answer = await readBrainRun(new NextRequest(`${BASE}/setup/brain/${SESSION}`), segment());
    expect(await answer.json()).toEqual({
      status: 'idle',
      staged,
      version: 'm1',
      diffs: true,
      end: { text: 'No credit left.', error: true, failed: true },
    });
    // An object from before `diffs` gives paths only.
    object.brainRun.mockResolvedValue({ ok: true, status: 'idle', staged, version: 'm1' });
    const older = await readBrainRun(new NextRequest(`${BASE}/setup/brain/${SESSION}`), segment());
    expect(await older.json()).toMatchObject({ version: 'm1', diffs: false });
    expect(object.brainRun).toHaveBeenCalledWith('w1', SESSION);
    object.brainRun.mockResolvedValue({ ok: false, status: 400, message: 'Not a chat id.' });
    expect((await readBrainRun(new NextRequest(`${BASE}/setup/brain/${SESSION}`), segment())).status).toBe(404);
  });

  it("gives an image of the workspace's chat from its object, and none of a chat that is not the workspace's", async () => {
    const messageId = '65f0000000000000000000ef';
    const image = () =>
      readImage(new NextRequest(`${BASE}/sessions/${SESSION}/images/${messageId}/0`), {
        params: Promise.resolve({ id: SESSION, messageId, index: '0' }),
      } as never);
    object.chatImage.mockResolvedValue({ ok: true, mediaType: 'image/png', data: new Uint8Array([1, 2]) });
    const found = await image();
    expect([found.status, found.headers.get('content-type'), found.headers.get('x-content-type-options')]).toEqual([
      200,
      'image/png',
      'nosniff',
    ]);
    expect(object.chatImage).toHaveBeenCalledWith('w1', { chatId: SESSION, messageId, index: 0 });
    object.chatImage.mockResolvedValue({ ok: false, status: 404, message: 'Image not found' });
    expect((await image()).status).toBe(404);
    object.chatImage.mockClear();
    h.findChatSession.mockResolvedValue(null);
    expect((await image()).status).toBe(404);
    expect(object.chatImage).not.toHaveBeenCalled();
  });

  it('sets plan mode and rewinds in the object; a staged ad change is decided only from a page of this app', async () => {
    object.setChatMode.mockResolvedValue({ ok: true });
    expect((await setMode(fromApp(`/sessions/${SESSION}/mode`, { permissionMode: 'plan' }), segment())).status).toBe(200);
    expect(object.setChatMode).toHaveBeenCalledWith('w1', { chatId: SESSION, permissionMode: 'plan' });
    const messageId = '65f0000000000000000000ef';
    object.chatRuntime.mockResolvedValue({ runtime: null, newChats: null });
    object.rewindChat.mockResolvedValue({ ok: true, seq: 9 });
    const rewound = await rewind(fromApp(`/sessions/${SESSION}/rewind`, { messageId }), segment());
    expect([rewound.status, await rewound.json()]).toEqual([200, { seq: 9 }]);
    expect(object.rewindChat).toHaveBeenCalledWith('w1', { chatId: SESSION, messageId });
    // The cloud's ad changes go to the workspace object (ad-changes.test.ts): an owner decides, from this app's pages only,
    // so a request with no Origin is refused before the object hears of it.
    const decide = decideAdChange(post('/ad-changes/c1', { decision: 'approve', sessionId: SESSION }), {
      params: Promise.resolve({ changeId: 'c1' }),
    });
    // The fake object has no decideAdChange: a call to it would be a 500.
    expect((await decide).status).toBe(403);
  });

  it("404s madison-agentd's callbacks before any check of the caller", async () => {
    expect((await readZernioKey(new Request('https://cloud.madison.test/api/internal/madison/zernio-key'))).status).toBe(404);
    const events = await agentEvents(
      new NextRequest('https://cloud.madison.test/api/internal/madison/agent-events', { method: 'POST', body: '{}' }),
    );
    expect(events.status).toBe(404);
    expect(h.requireBearerSecret).not.toHaveBeenCalled();
    expect(h.requireStaffApi).not.toHaveBeenCalled();
  });
});
