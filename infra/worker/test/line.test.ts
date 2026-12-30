// The line: a message of a chat with no free sandbox or place is stored and waits, in order, and starts by itself. The
// limiter counts its turn when it leaves the line.

import './long-timers.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Limiter } from '../src/ports.ts';
import { hasPlace } from '../src/run-limits.ts';
import { realLimiter } from './real-limits.ts';
import type { Rights, WorkspaceDeps } from '../src/workspace.ts';
import { claudeLines, type FakeContainer, type Harness, harness, type Program, RIGHTS, runAddresses, toolCall, WS } from './fakes.ts';

const MINUTE = 60_000;
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
const all = (h: Harness): FakeContainer[] => [h.container, ...h.chatContainers];

/** CLIs that answer when the test lets them, by the message they got. */
function clis(h: Harness) {
  const open = new Map<string, () => void>();
  const order: string[] = [];
  const program: Program = async ({ exec, out, killed }) => {
    const asked = /ask-\w+/.exec(exec.stdin)?.[0] ?? 'cards';
    order.push(asked);
    const code = await Promise.race([new Promise<number>((resolve) => open.set(asked, () => resolve(0))), killed]);
    if (code === 0) for (const line of claudeLines(`sess-${asked}`, `answer to ${asked}`)) out(line);
    return code;
  };
  for (const one of all(h)) one.programs = Array.from({ length: 20 }, () => program);
  const end = async (asked: string) => {
    open.get(asked)!();
    await tick();
    await tick();
  };
  return { order, end };
}
const turnsOf = (h: Harness, chatId: string) =>
  h.socket.sent.flatMap((e) => {
    const p = e.payload as Record<string, unknown>;
    if (e.sessionId !== chatId) return [];
    if (e.type === 'session.status' && p.status !== 'idle') return [p.status === 'queued' ? `queued ${p.position}` : String(p.status)];
    return e.type === 'turn.completed' ? [String(p.status)] : [];
  });
const noticesOf = (h: Harness, chatId: string) =>
  h.socket.sent.filter((e) => e.sessionId === chatId && e.type === 'error').map((e) => String((e.payload as { message: string }).message));

/** A limiter with this many places that counts turns; `says` can refuse the next ones. */
function counts(places: number) {
  const state = { places, turns: 0, atOnce: 0, most: 0, says: null as Awaited<ReturnType<Limiter['allow']>> | null };
  const limiter: Limiter = {
    allow: async (_ws, _kind, before = { running: 0, kept: 0 }) => {
      state.most = Math.max(state.most, ++state.atOnce);
      await tick();
      state.atOnce -= 1;
      if (state.says && !state.says.ok) return state.says;
      if (!hasPlace(state.places, before)) return { ok: false, message: 'No place.', busy: true, places: state.places };
      state.turns += 1;
      return { ok: true, places: state.places };
    },
    beforeRun: async () => ({ ok: true, places: state.places, deadline: { ms: MINUTE, message: 'stop' } }),
  };
  return { state, limiter };
}

/** One chat runs, and these wait behind it. */
async function line(waiting: string[], deps: Partial<WorkspaceDeps> = {}, chats = 0) {
  const { state, limiter } = counts(chats + 1);
  const h = harness({ limiter, chats, deps });
  const cli = clis(h);
  for (let i = 0; i <= chats; i += 1) assert.equal(await h.send(`busy-${i}`, `ask-busy${i}`), null);
  await tick();
  for (const name of waiting) assert.equal(await h.send(name, `ask-${name}`), null);
  return { h, state, limiter, ...cli };
}

test('messages wait in order, each chat reads its place, and they start by themselves; each turn is counted when it starts', async () => {
  const { h, state, order, end } = await line(['a', 'b', 'c']);
  assert.deepEqual([turnsOf(h, 'a'), turnsOf(h, 'b'), turnsOf(h, 'c')], [['queued 1'], ['queued 2'], ['queued 3']]);
  assert.equal(state.turns, 1);
  await end('ask-busy0');
  await tick();
  assert.deepEqual([turnsOf(h, 'a'), turnsOf(h, 'b').at(-1), turnsOf(h, 'c').at(-1)], [['queued 1', 'running'], 'queued 1', 'queued 2']);
  assert.equal(state.turns, 2);
  for (const name of ['a', 'b', 'c']) await end(`ask-${name}`);
  assert.deepEqual(order, ['ask-busy0', 'ask-a', 'ask-b', 'ask-c']);
  for (const name of ['a', 'b', 'c']) assert.equal(turnsOf(h, name).at(-1), 'success');
  assert.deepEqual([state.turns, state.most], [4, 1]);
});

test('two places that come free together are asked for one after the other, and a new message goes behind the line', async () => {
  const { h, state, order, end } = await line(['a', 'b'], {}, 1);
  await Promise.all([end('ask-busy0'), end('ask-busy1'), h.send('late', 'ask-late')]);
  await tick();
  await tick();
  assert.deepEqual(order.slice(2), ['ask-a', 'ask-b']);
  assert.equal(turnsOf(h, 'late').at(-1), 'queued 1');
  assert.equal(state.turns, 4);
  await end('ask-b');
  await tick();
  assert.equal(order.at(-1), 'ask-late');
});

test('a waiting chat has one message, and the same one sent again is no second', async () => {
  const { h, order, end } = await line([]);
  const message = { chatId: 'a', messageId: 'same', text: 'ask-a', userEmail: 'staff@example.com' };
  const first = await h.workspace.sendMessage(message);
  assert.deepEqual(await h.workspace.sendMessage(message), first);
  assert.match((await h.send('a', 'ask-more')) ?? '', /busy with another turn in this chat/);
  await end('ask-busy0');
  await tick();
  assert.deepEqual(await h.workspace.sendMessage(message), first);
  await end('ask-a');
  assert.deepEqual(order, ['ask-busy0', 'ask-a']);
});

test('a cancelled message never starts and is not counted; those behind it move up, and the chat takes a new one', async () => {
  const { h, state, order, end } = await line(['a', 'b']);
  h.workspace.interruptChat('a');
  assert.deepEqual(
    [turnsOf(h, 'a'), turnsOf(h, 'b')],
    [
      ['queued 1', 'interrupted'],
      ['queued 2', 'queued 1'],
    ],
  );
  h.workspace.interruptChat('a');
  assert.equal(turnsOf(h, 'a').length, 2, 'a second Stop does nothing');
  assert.equal(await h.send('a', 'ask-again'), null);
  assert.equal((await h.workspace.purgeChat('b')).ok, false, 'a chat that waits is not deleted for good');
  h.workspace.closeChat('b');
  assert.equal((await h.workspace.purgeChat('b')).ok, true);
  await end('ask-busy0');
  await tick();
  await end('ask-again');
  assert.deepEqual(order, ['ask-busy0', 'ask-again']);
  assert.equal(state.turns, 2);
});

test('a message that is cancelled while the limits are read does not start', async () => {
  const { h, state, order, end } = await line(['a', 'b']);
  const { allow } = { allow: h.workspace.interruptChat.bind(h.workspace) };
  const ended = end('ask-busy0');
  while (state.atOnce === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  allow('a');
  await ended;
  await tick();
  assert.deepEqual([turnsOf(h, 'a').at(-1), order], ['interrupted', ['ask-busy0', 'ask-b']]);
});

test('a cap that is reached meanwhile ends the wait with its words, and the next chat is asked for too', async () => {
  const { h, state, end } = await line(['a', 'b']);
  state.says = { ok: false, message: 'The turns of today are used up.' };
  await end('ask-busy0');
  await tick();
  for (const name of ['a', 'b']) {
    assert.deepEqual(noticesOf(h, name), ['The turns of today are used up.']);
    assert.equal(turnsOf(h, name).at(-1), 'error');
  }
  assert.match((await h.send('c', 'ask-c')) ?? '', /used up/, 'with nothing in the way a cap refuses at once');
});

test('a refusal that is only about other runs keeps the message in the line, and it is not counted twice', async () => {
  let busy = true;
  let turns = 0;
  const h = harness({
    limiter: {
      allow: async () => (turns++, { ok: true }),
      beforeRun: async () =>
        busy ? { ok: false, message: 'Others hold the rest.', busy: true } : { ok: true, deadline: { ms: MINUTE, message: 'stop' } },
    },
  });
  const { order, end } = clis(h);
  assert.equal(await h.send('a', 'ask-a'), null);
  await tick();
  assert.deepEqual([turnsOf(h, 'a'), noticesOf(h, 'a'), order], [['running', 'queued 1'], [], []]);
  busy = false;
  await h.workspace.alarm();
  await tick();
  await end('ask-a');
  assert.deepEqual([turnsOf(h, 'a').at(-1), turns], ['success', 1]);
});

test('after a restart the line goes on, and a chat that only waited keeps its session', async () => {
  const { limiter } = counts(1);
  const first = harness({ limiter });
  const cli = clis(first);
  await first.send('a', 'ask-first');
  await tick();
  await cli.end('ask-first');
  await first.settle();
  await first.send('busy', 'ask-busy');
  await tick();
  const message = { chatId: 'a', messageId: 'waits', text: 'ask-waits', userEmail: 'staff@example.com' };
  const sent = await first.workspace.sendMessage(message);
  const back = harness({
    limiter,
    deps: { sql: first.sql, container: first.container, backups: first.backups, randomUUID: () => crypto.randomUUID() },
  });
  assert.equal(back.alarms[0], back.clock.now, 'the alarm starts the line at once');
  assert.deepEqual(await back.workspace.sendMessage(message), sent);
  await tick();
  await back.workspace.alarm();
  await tick();
  await tick();
  const { argv } = first.container.execs.filter((e) => e.argv[0] === 'claude').at(-1)!;
  assert.equal(argv[argv.indexOf('--resume') + 1], 'sess-ask-first');
  assert.deepEqual(cli.order, ['ask-first', 'ask-busy', 'ask-waits']);
});

test('the images of a waiting message come from the storage; with one missing the chat says so', async () => {
  const stored = new Map<string, Uint8Array>();
  const chatImages = {
    typeOf: () => 'image/png',
    save: async (_ws: string, chat: string, message: string, images: Uint8Array[]) =>
      images.forEach((image, i) => stored.set(`${chat} ${message} ${i}`, image)),
    read: async (_ws: string, chat: string, message: string, i: number) => {
      const data = stored.get(`${chat} ${message} ${i}`);
      return data ? { mediaType: 'image/png', data } : null;
    },
    drop: async () => {},
  };
  const { h, order, end } = await line([], { chatImages: chatImages as never });
  const images = [new Uint8Array([1, 2, 3])];
  for (const chatId of ['a', 'b'])
    assert.equal(
      (await h.workspace.sendMessage({ chatId, messageId: `m-${chatId}`, text: `ask-${chatId}`, images, userEmail: 'x@example.com' })).ok,
      true,
    );
  stored.delete('b m-b 0');
  await end('ask-busy0');
  await tick();
  assert.ok(
    h.container.execs
      .filter((e) => e.argv[0] === 'claude')
      .at(-1)!
      .stdin.includes('AQID'),
  );
  await end('ask-a');
  await tick();
  assert.match(noticesOf(h, 'b')[0] ?? '', /could not read the image/);
  assert.deepEqual([turnsOf(h, 'b').at(-1), order.length], ['error', 2]);

  // A storage that does not answer is asked three times.
  assert.equal(await h.send('busy-0', 'ask-more'), null);
  await tick();
  for (const chatId of ['c', 'd'])
    await h.workspace.sendMessage({ chatId, messageId: `m-${chatId}`, text: `ask-${chatId}`, images, userEmail: 'x@example.com' });
  const { read } = chatImages;
  chatImages.read = () => Promise.reject(new Error('R2 is down'));
  await end('ask-more');
  await h.workspace.alarm();
  await tick();
  assert.equal(turnsOf(h, 'c').at(-1), 'queued 1');
  chatImages.read = read;
  await h.workspace.alarm();
  await tick();
  await tick();
  assert.equal(order.at(-1), 'ask-c');
  chatImages.read = () => Promise.reject(new Error('R2 is down'));
  await end('ask-c');
  for (let i = 0; i < 2; i += 1) {
    // Many tries in one moment are one.
    for (let j = 0; j < 3; j += 1) {
      await h.workspace.alarm();
      await tick();
    }
    assert.equal(turnsOf(h, 'd').at(-1), 'queued 1');
    h.clock.now += 30_000;
    await h.workspace.alarm();
    await tick();
  }
  assert.match(noticesOf(h, 'd')[0] ?? '', /could not read the image/);

  // The next message has three tries of its own.
  assert.equal(await h.send('busy-0', 'ask-last'), null);
  await tick();
  await h.workspace.sendMessage({ chatId: 'e', messageId: 'm-e', text: 'ask-e', images, userEmail: 'x@example.com' });
  await end('ask-last');
  assert.deepEqual([turnsOf(h, 'e').at(-1), noticesOf(h, 'e')], ['queued 1', []]);
});

test('who sent it and the key are checked again when it leaves the line; a check that fails keeps it there', async () => {
  let member: boolean | null = null;
  let key = true;
  const deps: Partial<WorkspaceDeps> = {
    rightsOf: async (_ws, who) => {
      assert.deepEqual(who, { email: 'staff@example.com' });
      if (member === null) throw new Error('no database');
      return member ? RIGHTS.chat : null;
    },
    hasModelKey: async () => key,
  };
  const { h, state, order, end } = await line(['a', 'b'], deps);
  await end('ask-busy0');
  await tick();
  assert.deepEqual([turnsOf(h, 'a'), noticesOf(h, 'a')], [['queued 1'], []]);
  member = false;
  await h.workspace.alarm();
  assert.equal(h.alarms.at(-1)! - h.clock.now, 30_000, 'not again at once');
  await tick();
  assert.match(noticesOf(h, 'a')[0] ?? '', /not in this workspace any more/);
  assert.match(noticesOf(h, 'b')[0] ?? '', /not in this workspace any more/);
  member = true;
  assert.equal(await h.send('c', 'ask-c'), null);
  await tick();
  assert.equal(await h.send('d', 'ask-d'), null);
  key = false;
  assert.equal(await h.send('e', 'ask-e'), null);
  assert.deepEqual(turnsOf(h, 'e'), ['error'], 'with no key there is nothing to wait for');
  await end('ask-c');
  await tick();
  assert.match(noticesOf(h, 'd')[0] ?? '', /key/);
  assert.deepEqual(order, ['ask-busy0', 'ask-c']);
  // The one that is answered at once with "no key" takes a turn, as before.
  assert.equal(state.turns, 3);
});

/** A chat whose card waits, while another chat runs and a third is in the line. */
async function cardBeside() {
  const { state, limiter } = counts(1);
  const h = harness({ limiter });
  const asks: Program = async ({ exec, out, request, killed }) => {
    out(claudeLines('sess-card', '')[0]!);
    await request(runAddresses(exec).zernio, {
      method: 'POST',
      body: toolCall('account_groups_create_account_group', { name: 'Team' }),
    });
    return killed;
  };
  const cli = clis(h);
  h.container.programs.unshift(asks);
  await h.send('card', 'Make it');
  await tick();
  await h.settle();
  await h.send('busy', 'ask-busy');
  await tick();
  await h.send('a', 'ask-a');
  return { h, state, card: h.socket.cards()[0]!, ...cli };
}
const allows = (h: Harness) => h.sql.exec('SELECT at FROM approvals').toArray().length;

test('a chat with an answered card goes before the line, and its Allow does not get old while it waits', async () => {
  const { h, card, order, end } = await cardBeside();
  assert.equal(h.answer(card.id, true, undefined, 'user-1'), null);
  // An older Allow of the same chat, which it did not use.
  h.sql.exec("INSERT INTO approvals (chat_id, call_key, at) VALUES ('card', 'older', ?)", h.clock.now - MINUTE);
  h.clock.now += 20 * MINUTE;
  h.workspace['store'].pruneApprovals(h.clock.now - 15 * MINUTE);
  assert.equal(allows(h), 1);
  await end('ask-busy');
  assert.deepEqual(order, ['ask-busy', 'cards']);
  assert.equal(Number(h.sql.exec('SELECT at FROM approvals').toArray()[0]!.at), h.clock.now, 'its 15 minutes start now');
  h.clock.now += 16 * MINUTE;
  h.workspace['store'].pruneApprovals(h.clock.now - 15 * MINUTE);
  assert.equal(allows(h), 0);
  await end('cards');
  await tick();
  assert.equal(order.at(-1), 'ask-a');
});

test('a message to a chat with an answered card takes the answer with it, and there is one run', async () => {
  const { h, card, order, end } = await cardBeside();
  assert.match((await h.send('card', 'ask-early')) ?? '', /open card/);
  h.answer(card.id, true, undefined, 'user-1');
  assert.equal(await h.send('card', 'ask-late'), null);
  await end('ask-busy');
  await tick();
  await end('ask-a');
  await tick();
  assert.deepEqual(order, ['ask-busy', 'ask-a', 'ask-late']);
  assert.ok(
    h.container.execs
      .filter((e) => e.argv[0] === 'claude')
      .at(-1)!
      .stdin.includes('allowed'),
  );
  assert.equal(allows(h), 1);
  await end('ask-late');
  await tick();
  assert.equal(order.length, 3);
});

test('an Allow that the chat did not use is not made new by a later card', async () => {
  const h = harness();
  const reached: number[] = [];
  const call =
    (name: string, after = 0): Program =>
    async ({ exec, out, request, killed }) => {
      h.clock.now += after;
      out(claudeLines('sess-1', '')[0]!);
      const body = toolCall('account_groups_create_account_group', { name });
      const answer = await request(runAddresses(exec).zernio, { method: 'POST', body });
      reached.push(h.upstream.got.length, answer.status);
      return Promise.race([killed, tick().then(() => 0)]);
    };
  h.container.programs = [call('A'), call('B', 14 * MINUTE), call('A', 9 * MINUTE)];
  await h.send('chat-1', 'Make both');
  await tick();
  await h.settle();
  for (const allow of [true, false]) {
    assert.equal(h.answer(h.socket.cards().at(-1)!.id, allow, undefined, 'user-1'), null);
    await tick();
    await tick();
  }
  assert.equal(h.upstream.got.length, 0, 'A was allowed 23 minutes ago');
  assert.equal(h.socket.cards().length, 3, 'it asks again');
});

test('a cap that is reached refuses a message and an edit at once, also while all places are taken (the real limits)', async () => {
  const { limiter, fill } = realLimiter({ sandboxes: 2 });
  const h = harness({ limiter, chats: 2 });
  const { end } = clis(h);
  await h.send('a', 'ask-old');
  await tick();
  await end('ask-old');
  for (const name of ['b', 'c']) await h.send(name, `ask-${name}`);
  await tick();
  assert.equal(await h.send('d', 'ask-d'), null);
  assert.equal(turnsOf(h, 'd').at(-1), 'queued 1');
  await fill('turns', 1000);
  const { messageId } = h.socket.of('user.message')[0]!.payload as { messageId: string };
  const edit = await h.workspace.rewindChat({ chatId: 'a', messageId });
  assert.ok(!edit.ok && edit.status === 429 && /^Your message did not run\. Madison is paused/.test(edit.message), JSON.stringify(edit));
  assert.deepEqual(h.socket.of('session.rewound'), []);
  assert.match((await h.send('a', 'ask-new')) ?? '', /^Your message did not run\. Madison is paused/);
});

test('a chat whose waiting message was cancelled or refused keeps its session over a restart', async () => {
  for (const how of ['cancelled', 'refused'] as const) {
    const { state, limiter } = counts(1);
    const h = harness({ limiter });
    const { end } = clis(h);
    await h.send('a', 'ask-first');
    await tick();
    await end('ask-first');
    await h.settle();
    await h.send('busy', 'ask-busy');
    await tick();
    await h.send('a', 'ask-second');
    if (how === 'cancelled') h.workspace.interruptChat('a');
    else state.says = { ok: false, message: 'The turns of today are used up.' };
    await end('ask-busy');
    await tick();
    assert.equal(turnsOf(h, 'a').at(-1), how === 'cancelled' ? 'interrupted' : 'error');
    const back = harness({ limiter, deps: { sql: h.sql, container: h.container, backups: h.backups } });
    assert.equal(back.workspace['store'].chat('a')?.cliSession, 'sess-ask-first', how);
  }
});

test('a run that ends while the limits are read moves the line: an old "busy" does not hold it', async () => {
  const { h, state, limiter, order, end } = await line(['a'], {}, 2);
  const { allow } = limiter;
  limiter.allow = async (...args) => {
    limiter.allow = allow;
    const answer = await allow(...args);
    assert.ok(!answer.ok && answer.busy);
    // The others end before the object reads this answer.
    await end('ask-busy1');
    return answer;
  };
  state.places = 2;
  await end('ask-busy0');
  for (let i = 0; i < 4; i += 1) await tick();
  assert.deepEqual([turnsOf(h, 'a').at(-1), order.at(-1)], ['running', 'ask-a']);
});

test('a first message that comes back at each try does not move the places of the others', async () => {
  let busy = false;
  const { limiter } = counts(1);
  const { beforeRun } = limiter;
  limiter.beforeRun = async (...args) => (busy ? { ok: false, message: 'Held.', busy: true } : beforeRun!(...args));
  const h = harness({ limiter });
  const { end } = clis(h);
  await h.send('busy', 'ask-busy');
  await tick();
  for (const name of ['a', 'b', 'c']) await h.send(name, `ask-${name}`);
  busy = true;
  await end('ask-busy');
  for (let i = 0; i < 5; i += 1) {
    await h.workspace.alarm();
    await tick();
  }
  assert.deepEqual([turnsOf(h, 'b'), turnsOf(h, 'c')], [['queued 2'], ['queued 3']]);
  busy = false;
  await h.workspace.alarm();
  await tick();
  await tick();
  assert.deepEqual([turnsOf(h, 'a').at(-1), turnsOf(h, 'b').at(-1), turnsOf(h, 'c').at(-1)], ['running', 'queued 1', 'queued 2']);
});

test('limits that cannot be read keep the message in the line', async () => {
  const { h, state, order, end } = await line(['a']);
  state.says = { ok: false, message: 'Not read.', unchecked: true };
  await end('ask-busy0');
  await tick();
  h.clock.now = h.alarms.at(-1)!;
  await h.workspace.alarm();
  await tick();
  assert.deepEqual([turnsOf(h, 'a'), noticesOf(h, 'a')], [['queued 1'], []]);
  assert.equal(h.alarms.at(-1), h.clock.now + 30_000, 'no run is left whose end moves the line: the alarm tries again');
  state.says = null;
  await h.workspace.alarm();
  await tick();
  await tick();
  assert.equal(order.at(-1), 'ask-a');
});

test('a chat that went on in an older version, which does not know the line, does not get its old message', async () => {
  const { h, order, end } = await line(['a', 'b']);
  h.workspace['store'].addEvent('a', 'user.message', { messageId: 'newer', text: 'ask-newer' }, h.clock.now);
  await end('ask-busy0');
  await tick();
  assert.deepEqual(
    [order, turnsOf(h, 'b')],
    [
      ['ask-busy0', 'ask-b'],
      ['queued 2', 'queued 1', 'running'],
    ],
  );
});

test('a chat that is deleted while its message comes in does not wait, and one that waits leaves the line', async () => {
  const { h, limiter, order, end } = await line(['a']);
  let answer!: () => void;
  limiter.roomForTurn = async () => {
    await new Promise<void>((resolve) => (answer = resolve));
    return { ok: true };
  };
  const late = h.send('b', 'ask-b');
  await tick();
  for (const chatId of ['a', 'b']) h.workspace.closeChat(chatId);
  answer();
  assert.match((await late) ?? '', /This chat was deleted/);
  assert.deepEqual([h.workspace['store'].line(), turnsOf(h, 'b')], [[], []]);
  await end('ask-busy0');
  await tick();
  assert.deepEqual(order, ['ask-busy0']);
});

test('a message whose sender may only view the workspace by now does not start, and the chat says so', async () => {
  const { h, order, end } = await line(['a'], { rightsOf: async () => RIGHTS.view });
  await end('ask-busy0');
  await tick();
  assert.match(noticesOf(h, 'a')[0] ?? '', /can only view this workspace now/);
  assert.deepEqual(order, ['ask-busy0']);
});

test('a message that comes in while the first of the line is checked goes behind it', async () => {
  let checked!: (rights: Rights) => void;
  const rightsOf = () => new Promise<Rights>((resolve) => (checked = resolve));
  const { h, order, end } = await line(['a'], { rightsOf });
  await end('ask-busy0');
  assert.equal(await h.send('late', 'ask-late'), null);
  await tick();
  assert.deepEqual([order, turnsOf(h, 'late')], [['ask-busy0'], ['queued 2']]);
  checked(RIGHTS.chat);
  await tick();
  await tick();
  assert.equal(order.at(-1), 'ask-a');
});

test('a first message that is put back starts at once when another chat ended while it was checked', async () => {
  const { limiter } = counts(3);
  const { beforeRun } = limiter;
  const h = harness({ limiter, chats: 2 });
  const { order, end } = clis(h);
  for (const name of ['b', 'c']) await h.send(name, `ask-${name}`);
  await tick();
  limiter.beforeRun = async () => {
    limiter.beforeRun = beforeRun;
    await end('ask-b');
    return { ok: false, message: 'The others hold the rest of the day.', busy: true };
  };
  assert.equal(await h.send('a', 'ask-a'), null);
  for (let i = 0; i < 6; i += 1) await tick();
  assert.deepEqual([turnsOf(h, 'a').at(-1), order.at(-1)], ['running', 'ask-a']);
});

test('a message waits in the line, and is not refused, while one sandbox stops and another chat runs', async () => {
  const h = harness({ chats: 1, deps: { settleMs: 20, stopMs: 20 } });
  const { end } = clis(h);
  let stop!: () => void;
  const stopped = new Promise<void>((resolve) => (stop = resolve));
  const destroy = h.container.destroy.bind(h.container);
  h.container.destroy = async (reason) => {
    await stopped;
    await destroy(reason);
  };
  await h.send('a', 'ask-a');
  await tick();
  await h.send('b', 'ask-b');
  await tick();
  await end('ask-a');
  for (let i = 0; i < 6; i += 1) await tick();
  assert.equal(h.workspace.restarting, true);
  assert.equal(await h.send('c', 'ask-c'), null);
  assert.equal(turnsOf(h, 'c').at(-1), 'queued 1');
  stop();
  await tick();
});

test('a chat whose waiting message is refused goes on from its answered card at once', async () => {
  const { limiter } = counts(1);
  const h = harness({
    limiter,
    deps: { rightsOf: async (_workspaceId, who) => ('email' in who && who.email === 'gone@example.com' ? null : RIGHTS.chat) },
  });
  const { order, end } = clis(h);
  h.container.programs.unshift(async ({ exec, out, request, killed }) => {
    out(claudeLines('sess-card', '')[0]!);
    await request(runAddresses(exec).zernio, { method: 'POST', body: toolCall('account_groups_create_account_group', { name: 'T' }) });
    return killed;
  });
  await h.send('card', 'Make it');
  await tick();
  await h.settle();
  await h.send('busy', 'ask-busy');
  await tick();
  assert.equal(h.answer(h.socket.cards()[0]!.id, true, undefined, 'user-1'), null);
  const sent = await h.workspace.sendMessage({ chatId: 'card', messageId: 'm', text: 'ask-gone', userEmail: 'gone@example.com' });
  assert.ok(sent.ok, JSON.stringify(sent));
  await end('ask-busy');
  for (let i = 0; i < 4; i += 1) await tick();
  assert.match(noticesOf(h, 'card')[0] ?? '', /not in this workspace any more/);
  assert.deepEqual(order, ['ask-busy', 'cards']);
});

test('tokens that the model calls of now only reserve make a message wait, and end no wait (the real limits)', async () => {
  const { limiter, fill } = realLimiter({ sandboxes: 2, modelTokensPerDay: 100_000 });
  const h = harness({ limiter, chats: 2 });
  const { order, end } = clis(h);
  for (const name of ['b', 'c']) await h.send(name, `ask-${name}`);
  await tick();
  const call = await limiter.canCallModel(WS, 120_000);
  assert.ok(call.ok && call.reserved);
  assert.equal(await h.send('a', 'ask-a'), null);
  await end('ask-b');
  assert.deepEqual([turnsOf(h, 'a').at(-1), noticesOf(h, 'a')], ['queued 1', []]);
  await limiter.recordTokens(WS, 20_000, call.reserved);
  await end('ask-c');
  await tick();
  assert.equal(order.at(-1), 'ask-a');
  // Used up for real: said at once, also while a call reserves more.
  assert.ok((await limiter.canCallModel(WS, 1000)).ok);
  await fill('tokens', 90_000);
  assert.match((await h.send('e', 'ask-e')) ?? '', /^Your message did not run\. Madison is paused for this workspace/);
});

test('with too little time left beside the others, a cap that is reached still refuses an edit before the cut (the real limits)', async () => {
  // 21 minutes a day; the two others hold 20.
  const { limiter, fill } = realLimiter({ sandboxHoursPerDay: 0.35, turnMinutes: 10 });
  const h = harness({ limiter, chats: 3 });
  const { end } = clis(h);
  await h.send('a', 'ask-old');
  await tick();
  await end('ask-old');
  for (const name of ['b', 'c']) await h.send(name, `ask-${name}`);
  await tick();
  const { messageId } = h.socket.of('user.message')[0]!.payload as { messageId: string };
  await fill('turns', 1000);
  const edit = await h.workspace.rewindChat({ chatId: 'a', messageId });
  assert.ok(!edit.ok && /^Your message did not run\. Madison is paused/.test(edit.message), JSON.stringify(edit));
  assert.deepEqual(h.socket.of('session.rewound'), []);
});

test('an edit is taken while one sandbox stops and another chat runs', async () => {
  const h = harness({ chats: 1, deps: { settleMs: 20, stopMs: 20 } });
  const { end } = clis(h);
  await h.send('a', 'ask-a');
  await tick();
  await end('ask-a');
  await h.settle();
  // The sandboxes of the next two chats: one hangs in its stop, and the other works.
  await h.send('b', 'ask-b');
  await h.send('c', 'ask-c');
  await tick();
  for (const one of all(h)) one.destroy = () => new Promise(() => {});
  await end('ask-b');
  for (let i = 0; i < 6; i += 1) await tick();
  assert.equal(h.workspace.restarting, true);
  const { messageId } = h.socket.of('user.message')[0]!.payload as { messageId: string };
  const edit = await h.workspace.rewindChat({ chatId: 'a', messageId });
  assert.ok(edit.ok, JSON.stringify(edit));
});

test('a Stop on the first message while its run is checked moves the next one up at once', async () => {
  const { limiter } = counts(3);
  const { beforeRun } = limiter;
  const h = harness({ limiter, chats: 1 });
  const { order, end } = clis(h);
  for (const name of ['x', 'y']) await h.send(name, `ask-${name}`);
  await tick();
  for (const name of ['a', 'b']) assert.equal(await h.send(name, `ask-${name}`), null);
  let answer!: () => void;
  limiter.beforeRun = async () => {
    limiter.beforeRun = beforeRun;
    await new Promise<void>((resolve) => (answer = resolve));
    return { ok: false, message: 'Held.', busy: true };
  };
  await end('ask-x');
  await tick();
  h.workspace.interruptChat('a');
  answer();
  for (let i = 0; i < 4; i += 1) await tick();
  assert.deepEqual([turnsOf(h, 'a').at(-1), turnsOf(h, 'b').at(-1), order.at(-1)], ['interrupted', 'running', 'ask-b']);
});

test('limits that cannot be read right before the run keep the message too, and the next alarm tries again', async () => {
  const { h, limiter, order, end } = await line(['a'], {}, 1);
  const { beforeRun } = limiter;
  let asked = 0;
  // The alarm has just looked for room, so it does not soon again.
  await h.workspace.alarm();
  limiter.beforeRun = async () => (asked++, { ok: false, message: 'Not read.', unchecked: true });
  await end('ask-busy0');
  for (let i = 0; i < 4; i += 1) await tick();
  assert.deepEqual([turnsOf(h, 'a').at(-1), noticesOf(h, 'a'), asked], ['queued 1', [], 1]);
  limiter.beforeRun = beforeRun;
  await h.workspace.alarm();
  await tick();
  await tick();
  assert.equal(order.at(-1), 'ask-a');
});

test('a turn that the limiter counted too late is not counted again', async () => {
  const { h, state, limiter, order, end } = await line(['a'], { checkMs: 20 });
  const { allow } = limiter;
  limiter.allow = async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 40));
    return allow(...args);
  };
  await end('ask-busy0');
  for (let i = 0; i < 8; i += 1) await tick();
  assert.deepEqual([state.turns, turnsOf(h, 'a').at(-1)], [2, 'queued 1']);
  await h.workspace.alarm();
  await tick();
  await tick();
  assert.deepEqual([state.turns, order.at(-1)], [2, 'ask-a']);
});

test('room that comes back without the end of a run is seen by the alarm, which asks every five minutes', async () => {
  const { state, limiter } = counts(1);
  const { allow } = limiter;
  let asked = 0;
  limiter.allow = (...args) => (asked++, allow(...args));
  const h = harness({ limiter, chats: 2 });
  const { order } = clis(h);
  const wait = async (alarms: number) => {
    for (let i = 0; i < alarms; i += 1) {
      h.clock.now += 30_000;
      await h.workspace.alarm();
      await tick();
      await tick();
    }
  };
  await h.send('x', 'ask-x');
  await tick();
  await h.send('a', 'ask-a');
  await tick();
  const from = asked;
  await wait(9);
  assert.equal(asked - from, 0);
  // Staff raise the cap.
  state.places = 3;
  await wait(10);
  assert.deepEqual([turnsOf(h, 'a').at(-1), order.at(-1)], ['running', 'ask-a']);
});

test('nothing of the line starts once the workspace is deleted', async () => {
  const { h, order } = await line(['a', 'b']);
  await h.workspace.destroy();
  await tick();
  await h.settle();
  assert.deepEqual(order, ['ask-busy0']);
});

test('at most 50 chats wait', async () => {
  const { h } = await line(Array.from({ length: 50 }, (_, i) => `w${i}`));
  assert.match((await h.send('more', 'ask-more')) ?? '', /^Too many chats of this workspace wait/);
  assert.equal(h.socket.sent.filter((e) => e.sessionId === 'more').length, 0);
});
