import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The MCP address on the real tables, with an agent that is not there: who gets in, what an app may do, and that no answer is lost.

const h = vi.hoisted(() => ({
  db: null as unknown,
  open: true,
  staged: [] as { id: string }[],
  onStaged: async (_sessionId: string): Promise<void> => {},
  sent: [] as Record<string, unknown>[],
  onSend: async (_message: Record<string, unknown>): Promise<{ seq: number }> => ({ seq: 1 }),
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@madison/core/db/client', async (original) => ({
  ...(await original<object>()),
  getDb: () => h.db,
  withWorkspace: (_workspace: string, run: (db: unknown) => unknown) => run(h.db),
}));
vi.mock('@madison/core/madison/setup/setup-gate', () => ({ isAppOpen: async () => h.open }));
vi.mock('@/libs/setup/take-account-changes', () => ({ takeAccountChanges: async () => {} }));
vi.mock('@madison/core/madison/services/require-model', () => ({ requireModel: async () => {} }));
vi.mock('@madison/core/madison/chat/write-title', () => ({ writeChatTitle: async () => {} }));
vi.mock('@madison/core/madison/chat/agent-backend', async (original) => ({
  ...(await original<object>()),
  agentBackend: () => ({
    kind: 'self-hosted',
    createSession: async () => {},
    closeSession: async () => {},
    listAdChanges: async ({ sessionId }: { sessionId: string }) => {
      await h.onStaged(sessionId);
      return { changes: h.staged, alsoIn: {} };
    },
    sendMessage: async (message: Record<string, unknown>) => {
      h.sent.push(message);
      return h.onSend(message);
    },
  }),
}));

import { madisonAppKeys, madisonAuthUsers, madisonChatEvents, madisonChatSessions, madisonSecrets } from '@madison/core/db';
import { activeWorkspaceId } from '@madison/core/madison/active-workspace';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { recordAudits } from '@madison/core/madison/audit-log';
import { createAppKey, endAppKeys, listAppKeys } from '@madison/core/madison/app-keys/app-keys';
import { APP_KEYS_MAX } from '@madison/core/madison/app-keys/contract';
import type { MadisonDb } from '@madison/core/madison/types';

import { DELETE, GET, POST } from '../route';

const client = new PGlite();
const db = drizzle(client, { casing: 'snake_case' }) as unknown as MadisonDb;
const HOST = '127.0.0.1:3000';
const OWNER = 'local-owner';
const now = new Date('2026-12-29T10:00:00.000Z');
const workspaceId = activeWorkspaceId();
let key = '';

const send = (body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new Request(`http://${HOST}/mcp`, {
      method: 'POST',
      headers: { host: HOST, 'content-type': 'application/json', authorization: `Bearer ${key}`, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
const PING = { jsonrpc: '2.0', id: 1, method: 'ping' };
async function call(name: string, input: Record<string, unknown> = {}) {
  const response = await send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: input } });
  expect(response.status).toBe(200);
  const { result } = (await response.json()) as { result: { content: { text: string }[]; isError?: boolean } };
  return { text: result.content[0]!.text, note: result.content[1]?.text ?? '', failed: result.isError === true };
}
const questionIdOf = (note: string) => /questionId: ([a-f0-9]{24})/.exec(note)![1]!;
const chatIdOf = (note: string) => /chatId: ([a-f0-9]{24})/.exec(note)![1]!;

/** What the agent service would send back for a message, from the next free number of the chat on. */
async function store(sessionId: string, events: [type: string, payload: Record<string, unknown>][]): Promise<number> {
  const last = await db.select({ seq: madisonChatEvents.seq }).from(madisonChatEvents).where(eq(madisonChatEvents.sessionId, sessionId));
  const from = Math.max(0, ...last.map(({ seq }) => seq)) + 1;
  await db
    .insert(madisonChatEvents)
    .values(events.map(([type, payload], index) => ({ workspaceId, sessionId, seq: from + index, type, payload, ts: now })));
  return from;
}
const said = (text: string): [string, Record<string, unknown>] => ['assistant.message', { content: [{ type: 'text', text }] }];
const DONE: [string, Record<string, unknown>] = ['turn.completed', { status: 'success' }];
/** An agent that answers each message at once. */
const answers =
  (...events: [string, Record<string, unknown>][]) =>
  async ({ sessionId, messageId, text, userEmail, fromApp }: Record<string, unknown>) => ({
    seq: await store(sessionId as string, [['user.message', { messageId, text, userEmail, ...(fromApp ? { fromApp } : {}) }], ...events]),
  });
async function chatOfPerson(): Promise<string> {
  const [row] = await db.insert(madisonChatSessions).values({ workspaceId, userEmail: OWNER, title: 'Mine' }).returning();
  await store(row!.id, [['user.message', { text: 'How are my ads?', userEmail: OWNER }], said('Fine.'), DONE]);
  return row!.id;
}

beforeAll(async () => {
  await migrate(drizzle(client), { migrationsFolder: fileURLToPath(new URL('../../../../../packages/core/drizzle', import.meta.url)) });
  h.db = db;
}, 60_000);

beforeEach(async () => {
  vi.stubEnv('MADISON_AUTH', 'local');
  vi.stubEnv('MADISON_MODE', '');
  vi.stubEnv('MADISON_MCP_ADDRESS', 'true');
  vi.stubEnv('MADISON_LOCAL_PUBLISHED', 'loopback');
  for (const table of [madisonAppKeys, madisonChatEvents, madisonChatSessions, madisonSecrets, madisonAuthUsers]) await db.delete(table);
  await db.insert(madisonAuthUsers).values({ id: 'u1', name: 'Ana', email: OWNER, emailVerified: true, createdAt: now, updatedAt: now });
  key = (await createAppKey(db, { workspaceId, userId: 'u1', name: 'Laptop' })).key;
  Object.assign(h, { open: true, staged: [], onStaged: async () => {}, sent: [], onSend: answers(said('Spend is up 4%.'), DONE) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('who gets in', () => {
  it('nobody while the switch is off, in the cloud, and in a Madison that is not self-hosted', async () => {
    for (const settings of [
      { MADISON_MCP_ADDRESS: '' },
      { MADISON_MCP_ADDRESS: 'false' },
      { MADISON_MODE: 'cloud', MADISON_AUTH: '' },
      { MADISON_AUTH: '' },
    ]) {
      vi.stubEnv('MADISON_MCP_ADDRESS', 'true');
      for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
      const get = new Request(`http://${HOST}/mcp`, { headers: { host: HOST, authorization: `Bearer ${key}` } });
      expect([(await send(PING)).status, (await GET(get)).status, (await DELETE(get)).status]).toEqual([404, 404, 404]);
      vi.stubEnv('MADISON_AUTH', 'local');
      vi.stubEnv('MADISON_MODE', '');
    }
  });

  it('a key as a bearer token, and nothing else', async () => {
    expect((await send(PING)).status).toBe(200);
    for (const headers of <Record<string, string>[]>[
      { authorization: '' },
      { authorization: key },
      { authorization: `Basic ${key}` },
      { authorization: 'Bearer mdk_wrong' },
      { authorization: `Bearer ${key.slice(0, -1)}${key.endsWith('A') ? 'B' : 'A'}` },
      { authorization: '', cookie: `better-auth.session_token=${key}` },
    ]) {
      const refused = await send(PING, headers);
      expect([refused.status, refused.headers.get('www-authenticate')]).toEqual([401, 'Bearer']);
    }
  });

  it('only from this computer, and never from a page of another site', async () => {
    for (const headers of <Record<string, string>[]>[
      { origin: 'https://evil.example' },
      { origin: 'http://127.0.0.1:4000' },
      { origin: 'null' },
      { host: 'evil.example:3000' },
      { 'x-forwarded-for': '203.0.113.9' },
      { 'x-forwarded-proto': 'https' },
    ])
      expect((await send(PING, headers)).status, JSON.stringify(headers)).toBe(403);
    expect((await send(PING, { origin: `http://${HOST}` })).status).toBe(200);
    // A form of another site can send only these.
    expect((await send(PING, { 'content-type': 'text/plain' })).status).toBe(415);
  });

  it('only as long as its person may use this Madison', async () => {
    await db.update(madisonAuthUsers).set({ emailVerified: false });
    expect((await send(PING)).status).toBe(401);
    await db.update(madisonAuthUsers).set({ emailVerified: true, email: 'someone@example.org' });
    expect((await send(PING)).status).toBe(401);
    await db.update(madisonAuthUsers).set({ email: OWNER });
    expect((await send(PING)).status).toBe(200);
    // scripts/new-owner ran, and nobody connected yet.
    await db
      .insert(madisonSecrets)
      .values({ workspaceId, name: 'zernio-owner-open', sealed: 'x', last4: '', createdAt: now, updatedAt: now });
    expect((await send(PING)).status).toBe(401);
    await db.delete(madisonSecrets);
    await db.delete(madisonAuthUsers);
    expect(await listAppKeys(db, { workspaceId })).toEqual([]);
    expect((await send(PING)).status).toBe(401);
  });

  it('answers with no session and no stream', async () => {
    const get = new Request(`http://${HOST}/mcp`, { headers: { host: HOST, authorization: `Bearer ${key}` } });
    expect([(await GET(get)).status, (await GET(get)).headers.get('allow')]).toEqual([405, 'POST']);
    const note = await send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect([note.status, await note.text()]).toEqual([202, '']);
    expect((await send('{"jsonrpc"')).status).toBe(400);
    expect((await send([PING])).status).toBe(400);
  });
});

describe('the keys', () => {
  it('are stored as a hash, know their last use, and end together', async () => {
    const [row] = await db.select().from(madisonAppKeys);
    expect(JSON.stringify(row)).not.toContain(key.slice(4));
    expect(row!.keyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(row!.lastUsedAt).toBeNull();
    await send(PING);
    const used = (await listAppKeys(db, { workspaceId }))[0]!.lastUsedAt;
    expect(used).not.toBeNull();
    // Not a write for each call.
    await send(PING);
    expect((await listAppKeys(db, { workspaceId }))[0]!.lastUsedAt).toBe(used);
    await endAppKeys(db);
    expect((await send(PING)).status).toBe(401);
  });

  it('are not endless', async () => {
    for (let i = 1; i < APP_KEYS_MAX; i++) await createAppKey(db, { workspaceId, userId: 'u1', name: `Key ${i}` });
    await expect(createAppKey(db, { workspaceId, userId: 'u1', name: 'One more' })).rejects.toMatchObject({ status: 409 });
  });
});

describe('a question', () => {
  it('starts a chat of the person, in the name of the app, and brings the answer with its link', async () => {
    const { text, note, failed } = await call('ask_madison', { message: 'How is spend?' });
    expect([text, failed]).toEqual(['Spend is up 4%.', false]);
    const chatId = chatIdOf(note);
    expect(note).toContain(`Link: http://${HOST}/chat?conversation=${chatId}`);
    expect(h.sent).toEqual([
      expect.objectContaining({ sessionId: chatId, text: 'How is spend?', userEmail: OWNER, fromApp: 'Laptop', images: [] }),
    ]);
    const more = await call('ask_madison', { message: 'And clicks?', chatId });
    expect(chatIdOf(more.note)).toBe(chatId);
    const { chats } = JSON.parse((await call('list_chats')).text) as { chats: { chatId: string; startedBy: string }[] };
    expect(chats).toMatchObject([{ chatId, startedBy: 'an app' }]);
  });

  it('never goes into a chat of a person, which an app only reads', async () => {
    const chatId = await chatOfPerson();
    expect(await call('ask_madison', { message: 'Go on', chatId })).toMatchObject({
      failed: true,
      text: expect.stringContaining('only reads it'),
    });
    expect(h.sent).toEqual([]);
    expect(await call('read_answer', { chatId })).toMatchObject({ failed: false, text: 'Fine.' });
    expect((await call('ask_madison', { message: 'x', chatId: 'a'.repeat(24) })).text).toContain('no such chat');
  });

  it('that takes long comes back in time, and its answer is not lost', async () => {
    h.onSend = answers(said('I look at it.'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const asked = call('ask_madison', { message: 'Read everything' });
    let done = false;
    void asked.then(() => (done = true));
    const from = Date.now();
    while (!done) await vi.advanceTimersByTimeAsync(500);
    expect(Date.now() - from).toBeLessThan(55_000);
    const { text, note } = await asked;
    expect(text).toBe('I look at it.');
    expect(note).toContain('still works');
    vi.useRealTimers();
    const chatId = chatIdOf(note);
    await store(chatId, [said('Here it is.'), DONE]);
    // A person goes on in the chat before the app comes back.
    await store(chatId, [['user.message', { messageId: 'p1', text: 'And I?', userEmail: OWNER }], said('For the person.'), DONE]);
    const answer = { text: 'I look at it.\n\nHere it is.', failed: false };
    expect(await call('read_answer', { chatId, questionId: questionIdOf(note) })).toMatchObject(answer);
    expect(await call('read_answer', { chatId })).toMatchObject({ text: 'For the person.' });
  }, 30_000);

  /** Lets the time go until the call has its answer. */
  async function inFakeTime<T>(work: () => Promise<T>): Promise<T> {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let done = false;
    const from = Date.now();
    const result = work().finally(() => (done = true));
    while (!done) await vi.advanceTimersByTimeAsync(500);
    expect(Date.now() - from).toBeLessThan(55_000);
    vi.useRealTimers();
    return result;
  }

  it('that Madison takes late never gets the answer to the one before, and says when it was refused', async () => {
    const { note } = await call('ask_madison', { message: 'First' });
    const chatId = chatIdOf(note);
    let settle!: { take: () => void; refuse: () => void };
    h.onSend = (message: Record<string, unknown>) =>
      new Promise((resolve, reject) => {
        settle = {
          take: () => void answers(said('The second.'), DONE)(message).then(resolve),
          refuse: () =>
            reject(new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'Madison is still answering.' })),
        };
      });
    const late = await inFakeTime(() => call('ask_madison', { message: 'Second', chatId }));
    expect(late).toMatchObject({ text: 'Madison has said nothing yet.', note: expect.stringContaining('still works') });
    const reading = call('read_answer', { chatId, questionId: questionIdOf(late.note) });
    settle.take();
    expect(await reading).toMatchObject({ text: 'The second.', failed: false });

    const never = await inFakeTime(() => call('ask_madison', { message: 'Third', chatId }));
    settle.refuse();
    expect(await call('read_answer', { chatId, questionId: questionIdOf(never.note) })).toMatchObject({
      text: 'Madison is still answering.',
      failed: true,
    });
    const unknown = await inFakeTime(() => call('read_answer', { chatId, questionId: 'f'.repeat(24) }));
    expect(unknown).toMatchObject({ failed: true, text: expect.stringContaining('no such question') });
  }, 30_000);

  it('whose sending has no answer keeps its chat: Madison may work on it', async () => {
    h.onSend = async (message: Record<string, unknown>) => {
      await answers(said('I had it.'), DONE)(message);
      throw new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: 502, message: 'Madison did not answer.' });
    };
    const { note, failed } = await call('ask_madison', { message: 'Hello' });
    expect([failed, note.includes('still works')]).toEqual([false, true]);
    expect(await call('read_answer', { chatId: chatIdOf(note), questionId: questionIdOf(note) })).toMatchObject({ text: 'I had it.' });
  });

  it('that needs a person says so, and gives no way around them', async () => {
    h.onSend = answers(['request.opened', { requestId: 'r1', kind: 'permission' }]);
    const card = await call('ask_madison', { message: 'Pause it' });
    expect(card.text).toBe('Madison has said nothing yet.');
    expect(card.note).toContain('Only a person can answer it, in Madison, at the link');
    h.staged = [{ id: 'c1' }];
    h.onSend = answers(
      ['assistant.message', { content: [{ type: 'tool_use', id: 't', name: 'x', input: {} }] }],
      said('I staged it.'),
      DONE,
    );
    const { note } = await call('ask_madison', { message: 'Pause it' });
    expect(note).toContain('One ad change waits in this chat. Nothing has changed');
    // A person confirms it with others. Zernio still has it as staged until its turn comes.
    const chatId = chatIdOf(note);
    await recordAudits(
      h.db as never,
      [false, true].map((waits, at) => ({
        workspaceId,
        action: 'ad_change.decided' as const,
        actorUserId: null,
        detail: {
          changeId: `c${at + 1}`,
          chatId,
          decision: 'approve',
          status: 202,
          outcome: 'in_progress',
          batchId: 'b1',
          ...(waits ? { waits } : {}),
        },
      })),
    );
    h.staged = [{ id: 'c1' }, { id: 'c2' }];
    expect((await call('read_answer', { chatId })).note).not.toContain('wait');
    const listed = JSON.parse((await call('list_ad_changes', { chatId })).text) as { waiting: unknown[]; confirmed: { outcome: string }[] };
    expect(listed.waiting).toEqual([]);
    expect(listed.confirmed.map(({ outcome }) => outcome).toSorted()).toEqual(['in_progress', 'waiting']);
    await client.exec('delete from madison_audit');
  });

  it('that fails leaves no empty chat, and says why in words of Madison only', async () => {
    h.onSend = async () => {
      throw new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503, message: 'http://agent:8787 is off' });
    };
    const { text, failed } = await call('ask_madison', { message: 'Hello' });
    expect(failed).toBe(true);
    expect(text).toContain('Something went wrong in Madison');
    expect(text).not.toContain('8787');
    expect(JSON.parse((await call('list_chats')).text)).toEqual({ chats: [], total: 0 });
  });

  it('waits for the end of the set-up', async () => {
    h.open = false;
    expect(await call('ask_madison', { message: 'Hello' })).toMatchObject({ failed: true, text: 'Finish the set-up of Madison first.' });
    expect(h.sent).toEqual([]);
  });
});

it('reads the lists of an empty Madison', async () => {
  expect(JSON.parse((await call('list_problems')).text)).toEqual({ problems: [], total: 0 });
  expect(JSON.parse((await call('read_reports')).text)).toEqual({ reports: [] });
  expect(await call('read_reports', { report: 'alert/652f1c2e9b1e8a0012345678' })).toMatchObject({ failed: true });
  expect(JSON.parse((await call('list_ad_changes')).text)).toEqual({ waiting: [], notRead: [], confirmed: [] });
});

it('asks a few chats at once for their staged changes, all of them, and names a chat that gave none', async () => {
  const ids: string[] = [];
  for (let n = 0; n < 12; n++) ids.push(await chatOfPerson());
  const asked: string[] = [];
  let open = 0;
  let most = 0;
  h.staged = [{ id: 'c1' }];
  h.onStaged = async (sessionId) => {
    asked.push(sessionId);
    most = Math.max(most, ++open);
    await new Promise((resolve) => setTimeout(resolve, 5));
    open -= 1;
    if (sessionId === ids[3]) throw new Error('Zernio is off');
  };
  const { waiting, notRead } = JSON.parse((await call('list_ad_changes')).text) as { waiting: { chatId: string }[]; notRead: string[] };
  expect(most).toBe(5);
  expect(asked.toSorted()).toEqual(ids.toSorted());
  expect(waiting.map(({ chatId }) => chatId).toSorted()).toEqual(ids.filter((id) => id !== ids[3]).toSorted());
  expect(notRead).toEqual([ids[3]]);
});

it('asks no more chats when the time for the staged changes is over', async () => {
  const ids: string[] = [];
  for (let n = 0; n < 12; n++) ids.push(await chatOfPerson());
  let asked = 0;
  h.onStaged = () => {
    asked += 1;
    return new Promise(() => {});
  };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const answer = call('list_ad_changes');
  while (asked < 5) await new Promise((resolve) => setImmediate(resolve));
  await vi.advanceTimersByTimeAsync(30_000);
  expect((JSON.parse((await answer).text) as { notRead: string[] }).notRead.toSorted()).toEqual(ids.toSorted());
  expect(asked).toBe(5);
});
