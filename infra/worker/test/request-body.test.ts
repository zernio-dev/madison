// The room for the request bodies of one run, and the count of a body before it becomes objects.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { handleOutbound, type HookDeps } from '../src/outbound.ts';
import type { Scope } from '../src/ports.ts';
import { modelBodyProblem, TOO_MANY_VALUES } from '../src/model-body.ts';
import { BodyRoom, countValues, MAX_BODY_VALUES, MAX_LARGE_BODIES, SMALL_BODY, SMALL_VALUES } from '../src/request-body.ts';
import {
  HELD_MS,
  LEFT_FOR_OTHERS,
  PROCESS_ROOM,
  ProcessRoom,
  ROOM_FOR_SMALL,
  SMALL,
  WORK_AT_ONCE,
  WORKSPACE_ROOM,
} from '../src/process-room.ts';
import { PAGE_ROOM } from '../src/web-mcp.ts';
import { FakeUpstream, PUBLIC_ADDRESS } from './fakes.ts';

const tooManyValues = (bytes: Uint8Array) => countValues(bytes) === Infinity;
const TOKEN = 'a'.repeat(64);
const MB = 1024 * 1024;
const bytesOf = (value: unknown) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

/** A long working day in one chat: 600 turns with tool calls and results, 200 tools with their schemas, and 6 images. */
function longChat() {
  const image = (kb: number) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(kb * 1024) } });
  const row = JSON.stringify({ campaign: 'Example shoes', spend: 120.5, clicks: 88, note: 'a "quoted" name \\ and a comma, {' });
  const messages = Array.from({ length: 600 }, (_, i) => [
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'I look.' },
        { type: 'tool_use', id: `t${i}`, name: 'read', input: { ids: [i, i + 1], days: 30 } },
      ],
    },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: [{ type: 'text', text: row.repeat(30) }] }] },
  ]).flat();
  messages.push({
    role: 'user',
    content: [...[1500, 900, 600, 400, 300, 200].map(image), { type: 'text', text: 'What changed?' }],
  } as never);
  const tools = Array.from({ length: 200 }, (_, i) => ({
    name: `tool_${i}`,
    description: 'Reads one thing of an ad account.',
    input_schema: {
      type: 'object',
      properties: Object.fromEntries(Array.from({ length: 25 }, (_, k) => [`field_${k}`, { type: 'string', enum: ['a', 'b', 'c'] }])),
    },
  }));
  return { model: 'm', max_tokens: 32_000, stream: true, tools, messages };
}

test('a long chat with images and many tools passes both counts', () => {
  const chat = longChat();
  const bytes = bytesOf(chat);
  assert.ok(bytes.length > 6 * MB && bytes.length < 10 * MB, `${bytes.length} bytes`);
  assert.equal(tooManyValues(bytes), false);
  assert.equal(modelBodyProblem('anthropic', chat), null);
});

test('a body of many small values, or a very deep one, is refused before it is parsed', () => {
  const many = MAX_BODY_VALUES + 1;
  for (const body of [`[${'0,'.repeat(many)}0]`, `[${'[],'.repeat(many)}0]`, `[${'{},'.repeat(many)}0]`, `{"a":[${'"",'.repeat(many)}0]}`])
    assert.equal(tooManyValues(bytesOf(body)), true, body.slice(0, 12));
  assert.equal(tooManyValues(bytesOf('['.repeat(100_000))), true);
  // Signs inside a text are text, also after an escaped quote.
  assert.equal(tooManyValues(bytesOf({ text: ',[{'.repeat(many), more: `\\"${',"'.repeat(many)}\\` })), false);
  assert.equal(tooManyValues(bytesOf('"no end')), false);
});

test('the check of a model request counts a list before it looks into it', () => {
  const values = new Proxy(
    Array.from({ length: MAX_BODY_VALUES + 1 }, () => 0),
    {
      get: (list, key) => {
        if (key === Symbol.iterator) throw new Error('the list was read before it was counted');
        return Reflect.get(list, key);
      },
    },
  );
  assert.equal(modelBodyProblem('anthropic', { model: 'm', messages: values }), TOO_MANY_VALUES);
});

test('a run has room for a number of large bodies and of their bytes; the next one waits its turn', async () => {
  const room = new BodyRoom(() => 0, 40);
  const first = await room.take(12 * MB);
  assert.notEqual(first, null);
  const second = room.take(10 * MB);
  // A smaller one behind it does not go in front of it.
  const third = room.take(MB);
  const early = await Promise.race([second, third, new Promise((resolve) => setTimeout(() => resolve('waits'), 5))]);
  assert.equal(early, 'waits');
  room.give(first!);
  assert.notEqual(await second, null);
  assert.notEqual(await third, null);
  assert.equal(await room.take(10 * MB), null, 'no room came in time');

  const many = new BodyRoom(() => 0, 5);
  for (let i = 0; i < MAX_LARGE_BODIES; i++) assert.notEqual(await many.take(SMALL_BODY + 1), null);
  assert.equal(await many.take(SMALL_BODY + 1), null);
});

test('a body that says no length keeps only the room that it needs, and lost room comes back', async () => {
  let now = 0;
  const room = new BodyRoom(() => now, 5);
  const a = await room.take(10 * MB);
  const b = await room.take(10 * MB);
  assert.equal(await room.take(MB), null);
  room.give(a!, 2 * MB);
  assert.notEqual(await room.take(8 * MB), null);
  room.give(b!, 100);
  assert.notEqual(await room.take(10 * MB), null);
  assert.equal(await room.take(10 * MB), null);
  now = 6 * 60_000;
  assert.notEqual(await room.take(20 * MB), null);
});

/** The hook with a run that has this much room, and what it held and gave back. */
function hook(
  opts: {
    hold?: number | 'no room' | null;
    scopes?: (Scope | null)[];
    readMs?: number;
    processRoom?: ProcessRoom;
    fetch?: HookDeps['fetch'];
  } = {},
) {
  let counted = 0;
  const upstream = new FakeUpstream();
  const seen: string[] = [];
  const noted: string[] = [];
  const chat: Scope = { kind: 'chat', chatId: 'c1', turnId: 't1' };
  const deps: HookDeps = {
    secrets: { modelKey: async () => 'key', zernioToken: async () => 'token' },
    host: {
      scopeOf: async () => chat,
      scopeAgain: async () => (opts.scopes ? (opts.scopes.shift() ?? null) : chat),
      holdBody: async (_token, bytes) => {
        seen.push(`hold ${bytes}`);
        return opts.hold === undefined ? 7 : opts.hold;
      },
      releaseBody: async (_token, id, kept) => {
        seen.push(`give ${id}${kept === undefined ? '' : ` keep ${kept}`} after ${upstream.got.length}`);
      },
      siteRefusal: async () => null,
      webFetch: async () => {
        counted += 1;
        return { ok: true };
      },
      useApproval: async () => false,
      hold: async () => ({ held: true }),
      modelAllowed: async () => ({ ok: true }),
      modelUsed: async () => {},
      noteModelRefusal: async (_token, told) => {
        if (told) noted.push(told);
      },
    },
    gateway: { accountId: 'acct', name: 'gw', token: 'gw-token' },
    zernioMcpUrl: 'https://mcp.zernio.com/v2/mcp',
    fetch: opts.fetch ?? upstream.fetch,
    resolve: async () => [PUBLIC_ADDRESS],
    ...(opts.readMs ? { bodyReadMs: opts.readMs } : {}),
    processRoom: opts.processRoom ?? new ProcessRoom(),
  };
  const send = (
    route: 'ai' | 'zernio' | 'tools',
    body: string | ReadableStream<Uint8Array>,
    headers: Record<string, string> = {},
    path = '/anthropic/v1/messages',
  ) =>
    handleOutbound(
      new Request(`http://${route}.madison.internal/t/${TOKEN}${route === 'ai' ? path : '/mcp'}`, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json', ...headers },
        ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
      } as RequestInit),
      { workspaceId: 'ws-1', route },
      deps,
    );
  return { send, seen, noted, upstream, counted: () => counted };
}
const withLength = (body: string) => ({ 'content-length': String(bytesOf(body).length) });

test('the hook asks for room before it reads a large body and gives it back when the answer is there; a small one asks nothing', async () => {
  const h = hook();
  const large = JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'x'.repeat(SMALL_BODY) }] });
  assert.equal((await h.send('ai', large, withLength(large))).status, 200);
  assert.deepEqual(h.seen, [`hold ${large.length}`, 'give 7 after 1']);
  const small = JSON.stringify({ model: 'm', messages: [] });
  await h.send('ai', small, withLength(small));
  assert.equal(h.seen.length, 2);
  // With no length it can be the largest: that is held, and then what it has.
  await h.send('ai', small);
  assert.deepEqual(h.seen.slice(2), [`hold ${10 * MB}`, `give 7 keep ${small.length} after 2`]);
});

test('a small body with many values takes the room of a large one before it is parsed', async () => {
  const h = hook({ hold: 'no room' });
  const body = JSON.stringify({ model: 'm', messages: Array.from({ length: SMALL_VALUES }, () => ({})) });
  assert.ok(body.length < SMALL_BODY);
  for (const [route, path] of [['ai'], ['ai', '/anthropic/v1/messages/count_tokens'], ['zernio'], ['tools']] as const)
    assert.equal((await h.send(route, body, withLength(body), path)).status, 503, `${route} ${path ?? ''}`);
  assert.equal(h.seen.length, 4);
  assert.equal(h.upstream.got.length, 0);
});

test('no room, a run that ended, a body that does not come, and too many values: refused, and nothing goes on', async () => {
  const large = JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'x'.repeat(SMALL_BODY) }] });
  const full = hook({ hold: 'no room' });
  const busy = await full.send('ai', large, withLength(large));
  assert.deepEqual([busy.status, full.noted.length], [503, 1], 'the CLI tries it again, and the run knows why');
  assert.match(full.noted[0]!, /too many large requests at the same time/);
  assert.equal((await full.send('zernio', large, withLength(large))).status, 503);
  assert.equal((await full.send('tools', large, withLength(large))).status, 503);
  assert.equal((await hook({ hold: null }).send('ai', large, withLength(large))).status, 421);
  const slow = hook({ readMs: 20 });
  /** A body that never ends. */
  const open = () => new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(bytesOf('{')) });
  assert.equal((await slow.send('zernio', open())).status, 503);
  assert.equal(slow.seen.at(-1), 'give 7 after 0');
  assert.equal((await slow.send('tools', open())).status, 503);
  assert.equal((await slow.send('ai', open())).status, 503);
  const many = `{"model":"m","messages":[${'0,'.repeat(MAX_BODY_VALUES)}0]}`;
  const h = hook();
  assert.equal((await h.send('ai', many, withLength(many))).status, 403);
  assert.equal((await h.send('zernio', many, withLength(many))).status, 413);
  assert.equal(h.upstream.got.length + full.upstream.got.length + slow.upstream.got.length, 0);
});

test('a token count whose run ended while its body came does not go on', async () => {
  const count = JSON.stringify({ model: 'm', messages: [] });
  const path = '/anthropic/v1/messages/count_tokens';
  const ended = hook({ scopes: [null] });
  assert.equal((await ended.send('ai', count, withLength(count), path)).status, 421);
  assert.equal(ended.upstream.got.length, 0);
  assert.equal((await hook().send('ai', count, withLength(count), path)).status, 200);
});

test('a Zernio request is checked with what the run may do after its body came', async () => {
  const call = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'account_groups_create_account_group', arguments: {} },
  });
  const ended = hook({ scopes: [null] });
  assert.equal((await ended.send('zernio', call, withLength(call))).status, 421);
  const plan = hook({ scopes: [{ kind: 'chat', chatId: 'c1', turnId: 't1', plan: true }] });
  assert.match(await (await plan.send('zernio', call, withLength(call))).text(), /plan mode/i);
  assert.equal(ended.upstream.got.length + plan.upstream.got.length, 0);
});

const PAGE_CALL = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'web_fetch', arguments: { url: 'https://acme.example/shop' } },
});
type Said = { result: { content: { text: string }[]; isError?: boolean } };
const saidBy = async (res: Response) => {
  const { result } = (await res.json()) as Said;
  return { text: result.content[0]!.text, failed: result.isError === true };
};
const html = (body: string, type = 'text/html') => new Response(body, { headers: { 'content-type': type } });

test('a page takes room of the run before it is opened, and gives it back on every way out', async () => {
  const ways: [string, () => Response, RegExp][] = [
    ['read', () => html('<p>We sell shoes.</p>'), /We sell shoes/],
    ['larger than what is read', () => html(`<p>Shoes</p>${'x '.repeat(3 * MB)}`), /Shoes/],
    ['an error status', () => new Response('no', { status: 500 }), /answered 500/],
    ['no text', () => html('x', 'image/png'), /not text/],
    [
      'a network error',
      () => {
        throw new TypeError('connection lost');
      },
      /network error/,
    ],
    [
      'a body that breaks off',
      () => new Response(new ReadableStream({ pull: (c) => c.error(new Error('cut')) }), { headers: { 'content-type': 'text/html' } }),
      /could not be fetched/,
    ],
  ];
  for (const [way, answer, text] of ways) {
    const h = hook();
    h.upstream.answer = answer;
    const { text: got } = await saidBy(await h.send('tools', PAGE_CALL, withLength(PAGE_CALL)));
    assert.match(got, text, way);
    assert.deepEqual(h.seen, [`hold ${PAGE_ROOM}`, 'give 7 after 1'], way);
  }
});

test('a page that finds no room is not opened and not counted, and the model gets an answer', async () => {
  const full = hook({ hold: 'no room' });
  const busy = await saidBy(await full.send('tools', PAGE_CALL, withLength(PAGE_CALL)));
  assert.deepEqual([busy.failed, full.upstream.got.length, full.counted()], [true, 0, 0]);
  assert.match(busy.text, /too many pages at the same time/);
  const ended = await saidBy(await hook({ hold: null }).send('tools', PAGE_CALL, withLength(PAGE_CALL)));
  assert.match(ended.text, /has ended/);
  // The wait for room ends by itself: five pages fit in a run, and the next one is told so.
  const room = new BodyRoom(() => 0, 20);
  for (let i = 0; i < 5; i++) assert.notEqual(await room.take(PAGE_ROOM), null);
  assert.equal(await room.take(PAGE_ROOM), null);
});

test('a process has room for all, a share for each workspace, and a part that no workspace takes alone', async () => {
  let now = 0;
  const room = new ProcessRoom(() => now, 0);
  // Three long chats of one workspace at the same time, as large as chats with images get.
  const chats = await Promise.all([1, 2, 3].map(() => room.take('ws-1', 7 * MB)));
  assert.ok(chats.every((id) => id !== null));
  assert.equal(await room.take('ws-1', WORKSPACE_ROOM - 20 * MB), null, 'its share is full');
  // Another workspace finds room, also when it holds something small already.
  assert.notEqual(await room.take('ws-2', 200), null);
  assert.notEqual(await room.take('ws-2', LEFT_FOR_OTHERS - 200), null);
  assert.equal(await room.take('ws-2', MB), null, 'one that holds that much leaves the rest');
  assert.equal(await room.take('ws-3', 4 * MB), null, 'the room is full');
  room.give(chats[0]!);
  room.keep(chats[1]!, 1);
  assert.notEqual(await room.take('ws-4', 10 * MB), null);
  // What no request speaks of is free again after a time; what one still holds is not.
  now = 40_000;
  room.still(chats[2]!);
  now = 50_000;
  assert.equal(await room.take('ws-1', PROCESS_ROOM - LEFT_FOR_OTHERS), null);
  assert.notEqual(await room.take('ws-1', PROCESS_ROOM - LEFT_FOR_OTHERS - 7 * MB), null);
});

test('a small call never waits for the large ones of its own or another workspace', async () => {
  const room = new ProcessRoom(() => 0, 0);
  for (const ws of ['ws-1', 'ws-2']) assert.notEqual(await room.take(ws, LEFT_FOR_OTHERS), null);
  assert.notEqual(await room.take('ws-3', LEFT_FOR_OTHERS), null);
  assert.equal(await room.take('ws-4', SMALL + 1), null, 'the room is full');
  for (const ws of ['ws-1', 'ws-4', 'ws-4']) assert.notEqual(await room.take(ws, SMALL_BODY), null, ws);
  // The small ones have an end too: for one workspace, and for all.
  const own = new ProcessRoom(() => 0, 0);
  assert.notEqual(await own.take('ws-1', WORKSPACE_ROOM), null);
  let small = 0;
  while ((await own.take('ws-1', SMALL)) !== null) small += 1;
  assert.equal(small, 2);
  let all = 0;
  for (let i = 0; (await room.take(`ws-${i}`, SMALL)) !== null; i++) all += 1;
  assert.ok(all * SMALL <= ROOM_FOR_SMALL && all > 0);
});

test('a request waits for room of the process until another gives it back', async () => {
  const room = new ProcessRoom(Date.now, 5_000);
  const first = await room.take('ws-1', WORKSPACE_ROOM);
  const next = room.take('ws-1', MB);
  assert.equal(await Promise.race([next, new Promise((resolve) => setTimeout(() => resolve('waits'), 70))]), 'waits');
  room.give(first!);
  assert.equal(typeof (await next), 'number');
});

test('the next room is for the workspace that got none for the longest time', async () => {
  let now = 0;
  const room = new ProcessRoom(() => now, 300);
  const held = await Promise.all(['ws-1', 'ws-2', 'ws-3'].map((ws) => room.take(ws, 10 * MB)));
  const order: string[] = [];
  const asks = (ws: string) => room.take(ws, 10 * MB).then((id) => id !== null && order.push(ws));
  const first = asks('ws-4');
  const later = asks('ws-1');
  room.give(held[0]!);
  // Comes when there is room, and does not go in front of one that waits as long without any.
  const last = asks('ws-5');
  await first;
  assert.deepEqual(order, ['ws-4']);
  room.give(held[1]!);
  await last;
  room.give(held[2]!);
  await later;
  assert.deepEqual(order, ['ws-4', 'ws-5', 'ws-1']);
  // A small call of a workspace that waits does not cost it its turn.
  const busy = new ProcessRoom(() => now, 300);
  const large = await Promise.all(['ws-1', 'ws-2', 'ws-3'].map((ws) => busy.take(ws, 10 * MB)));
  const next: string[] = [];
  const wants = (ws: string) => busy.take(ws, 10 * MB).then((id) => id !== null && next.push(ws));
  const again = wants('ws-1');
  const waits = wants('ws-4');
  assert.notEqual(await busy.take('ws-4', 1_000), null);
  busy.give(large[0]!);
  await waits;
  busy.give(large[1]!);
  await again;
  assert.deepEqual(next, ['ws-4', 'ws-1']);
  // One that the platform stopped holds up nobody.
  const full = new ProcessRoom(() => now, 100);
  const all = await Promise.all(['ws-1', 'ws-2', 'ws-3'].map((ws) => full.take(ws, LEFT_FOR_OTHERS)));
  const gone = full.take('ws-4', 10 * MB);
  now += 3_000;
  full.give(all[0]!);
  assert.notEqual(await full.take('ws-5', 10 * MB), null);
  await gone;
});

test('objects that stay take room too, never more than the share of the workspace', async () => {
  const room = new ProcessRoom(() => 0, 0);
  const only = await room.take('ws-1', 10 * MB);
  assert.equal(await room.takeMore(only!, WORKSPACE_ROOM - 10 * MB + 1), 'never');
  assert.equal(await room.takeMore(only!, WORKSPACE_ROOM - 10 * MB), true);
  assert.equal(await room.take('ws-1', 2 * MB), null);
  assert.notEqual(await room.take('ws-2', LEFT_FOR_OTHERS), null, 'another workspace keeps its part');
  room.keep(only!, 10 * MB);
  assert.equal(await room.take('ws-1', 3 * MB), null, 'over the first part of a workspace, while another holds much');
  assert.notEqual(await room.take('ws-1', 2 * MB), null);
});

test('a workspace has a budget of time for the checks of its bodies; another workspace has its own', async () => {
  let now = 0;
  const room = new ProcessRoom(() => now, 0);
  // The steps of a normal day: a long chat every second.
  for (let i = 0; i < 60; i++, now += 1_000) {
    assert.equal(await room.turn('ws-1'), true);
    room.spend('ws-1', 9 * MB, 60_000);
  }
  let checks = 0;
  while (await room.turn('ws-1')) {
    room.spend('ws-1', 1.5 * MB, MAX_BODY_VALUES);
    checks += 1;
  }
  assert.ok(checks <= WORK_AT_ONCE / 250 + 1, `${checks} checks at once`);
  assert.equal(await room.turn('ws-2'), true);
  now += 5_000;
  assert.equal(await room.turn('ws-1'), true);
});

test('a request that finds no room in the process gets a 503 and is not read, and what is held comes back on every way out', async () => {
  const room = new ProcessRoom(Date.now, 0);
  const h = hook({ processRoom: room });
  const large = JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'x'.repeat(SMALL_BODY) }] });
  const taken = await room.take('ws-1', WORKSPACE_ROOM);
  const small: number[] = [];
  for (let id; (id = await room.take('ws-1', SMALL)) !== null;) small.push(id);
  for (const [route, body] of [
    ['ai', large],
    ['zernio', large],
    ['tools', '{}'],
  ] as const)
    assert.equal((await h.send(route, body, withLength(body))).status, 503, route);
  assert.match(h.noted[0]!, /too many large requests at the same time now/);
  assert.equal(h.upstream.got.length, 0);
  for (const id of [taken!, ...small]) room.give(id);
  const page = await room.take('ws-1', WORKSPACE_ROOM - PAGE_ROOM + 1);
  const busy = await saidBy(await h.send('tools', PAGE_CALL, withLength(PAGE_CALL)));
  assert.match(busy.text, /too many pages at the same time/);
  assert.equal(h.counted(), 0);
  room.give(page!);
  for (const [route, body] of [
    ['ai', large],
    ['ai', 'not JSON'],
    ['zernio', '{"a":1}'],
    ['tools', PAGE_CALL],
  ] as const)
    await h.send(route, body, withLength(body));
  assert.notEqual(await room.take('ws-1', WORKSPACE_ROOM), null, 'nothing is held');
});

test('two large Zernio calls of one workspace at the same time both go through, one after the other', async () => {
  const h = hook({ processRoom: new ProcessRoom(Date.now, 2_000) });
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { pad: 'x'.repeat(7 * MB) } });
  const answers = await Promise.all([h.send('zernio', body, withLength(body)), h.send('zernio', body, withLength(body))]);
  assert.deepEqual(
    answers.map(({ status }) => status),
    [200, 200],
  );
});

test('a call that waits for its answer holds the room of the bytes that it sent, for as long as it waits', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let now = 0;
  const pad = 'x'.repeat(5 * MB);
  for (const [route, body, held] of [
    ['ai', JSON.stringify({ model: 'm', messages: [pad, ...Array.from({ length: 50_000 }, () => ({}))] }), 1],
    [
      'zernio',
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { pad, more: Array.from({ length: 50_000 }, () => ({})) } }),
      2,
    ],
  ] as const) {
    const room = new ProcessRoom(() => now, 0);
    let asked!: () => void;
    const waits = new Promise<void>((resolve) => (asked = resolve));
    let answer!: (response: Response) => void;
    const h = hook({
      processRoom: room,
      fetch: (async () => (asked(), new Promise<Response>((resolve) => (answer = resolve)))) as unknown as HookDeps['fetch'],
    });
    const sent = h.send(route, body, withLength(body));
    await waits;
    // A slow provider: minutes to its first byte.
    for (let i = 0; i < 10; i++) {
      now += HELD_MS;
      t.mock.timers.tick(HELD_MS);
    }
    const left = WORKSPACE_ROOM - held * body.length;
    assert.equal(await room.take('ws-1', left + MB), null, route);
    const rest = await room.take('ws-1', left);
    assert.notEqual(rest, null, route);
    room.give(rest!);
    answer(Response.json({}));
    assert.equal((await sent).status, 200);
    assert.notEqual(await room.take('ws-1', WORKSPACE_ROOM), null, route);
  }
});

test('the body that was sent is gone from memory when the answer starts, not when it ends', async () => {
  setFlagsFromString('--expose_gc');
  const collect = runInNewContext('gc') as () => void;
  let sent: WeakRef<object> | undefined;
  let end!: () => void;
  const fetch = (async (_url: string, init: RequestInit) => {
    sent = new WeakRef(init.body as object);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytesOf('event: ping\n\n'));
        end = () => controller.close();
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  }) as unknown as HookDeps['fetch'];
  const body = JSON.stringify({ model: 'm', max_tokens: 5, stream: true, messages: [{ role: 'user', content: 'x'.repeat(MB) }] });
  const answer = await hook({ fetch }).send('ai', body, withLength(body));
  const reader = answer.body!.getReader();
  assert.equal((await reader.read()).done, false);
  for (let i = 0; i < 5 && sent!.deref(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    collect();
  }
  // No assert.equal: its message would hold a text of the whole body.
  assert.ok(sent!.deref() === undefined, 'the body is still held');
  end();
  assert.equal((await reader.read()).done, true);
});
