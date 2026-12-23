// Several chats of one workspace at once (ZERNIO-5046): each run in a sandbox of its own, with the HOME of its chat only. All share the
// workspace's caps, and leave one place for a job.

import './long-timers.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Limiter } from '../src/ports.ts';
import { hasPlace } from '../src/run-limits.ts';
import { claudeLines, type FakeContainer, fakeSql, type Harness, harness, type Program, runAddresses, toolCall, WS } from './fakes.ts';

const SCHEMA = { type: 'object', properties: { said: { type: 'string' } }, required: ['said'], additionalProperties: false };
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

/** A CLI that answers when the test lets it. */
function waits(session: string, text = `from ${session}`, structured?: unknown) {
  let go!: () => void;
  const gate = new Promise<void>((resolve) => (go = resolve));
  const program: Program = async ({ out, killed }) => {
    const code = await Promise.race([gate.then(() => 0), killed]);
    if (code === 0) for (const line of claudeLines(session, text, structured)) out(line);
    return code;
  };
  return { program, go: () => go() };
}
const says = (session: string): Program => {
  const one = waits(session);
  one.go();
  return one.program;
};
const all = (h: Harness): FakeContainer[] => [h.container, ...h.chatContainers];
const runs = (h: Harness) => all(h).map((one) => one.running);
const cliOf = (container: FakeContainer) => container.execs.filter((e) => e.argv[0] === 'claude').at(-1)!;
const tokenOf = (container: FakeContainer) => runAddresses(cliOf(container)).zernio.split('/')[4]!;
const turnsOf = (h: Harness, chatId: string) =>
  h.socket.sent.flatMap((e) => {
    const p = e.payload as Record<string, unknown>;
    if (e.sessionId !== chatId) return [];
    if (e.type === 'session.status' && p.status !== 'idle') return [String(p.status)];
    return e.type === 'turn.completed' ? [String(p.status)] : [];
  });
/** The caps with this many sandboxes at once, as run-limits.ts answers. */
const capOf = (places: number, seen: string[] = []): Limiter => {
  const answer = (kind: string, before = { running: 0, kept: 0 }) => {
    const { running, kept } = before;
    seen.push(`${kind} ${running} ${kept}`);
    if (hasPlace(places, before)) return { ok: true as const, places };
    return {
      ok: false as const,
      message: `Limit reached (${places} chats and jobs at a time).`,
      places,
      ...(running > 0 && { busy: true as const }),
    };
  };
  return {
    allow: async (_ws, kind, before) => answer(kind, before),
    roomForTurn: async (_ws, before) => answer('room', before),
    beforeRun: async (_ws, kind, before) => {
      const said = answer(`${kind} starts`, before);
      return said.ok ? { ...said, deadline: { ms: 60_000, message: 'stop' } } : said;
    },
  };
};

test('three chats answer at once, each in its own sandbox with its own HOME; a fourth waits until one ends', async () => {
  const seen: string[] = [];
  const h = harness({ apart: true, chats: 4, limiter: capOf(4, seen) });
  const clis = ['sess-1', 'sess-2', 'sess-3'].map((session) => waits(session));
  all(h).forEach((one, i) => (one.programs = i < 3 ? [clis[i]!.program, says('sess-4')] : [says('never')]));
  for (const chat of ['chat-1', 'chat-2', 'chat-3']) {
    assert.equal(await h.send(chat, `Hi from ${chat}`), null);
    await tick();
  }
  assert.deepEqual(runs(h), [true, true, true, false, false]);
  assert.deepEqual(seen, ['turn 0 1', 'turn starts 0 1', 'turn 1 1', 'turn starts 1 1', 'turn 2 1', 'turn starts 2 1']);
  assert.equal(await h.send('chat-4', 'Me too'), null);
  await tick();
  assert.deepEqual(turnsOf(h, 'chat-4'), ['queued']);
  assert.match((await h.send('chat-2', 'And more')) ?? '', /busy with another turn in this chat/, 'a chat has one turn at a time');
  // Each CLI got the message of its own chat only.
  assert.deepEqual(
    all(h)
      .slice(0, 3)
      .map((one, i) => cliOf(one).stdin.includes(`Hi from chat-${i + 1}`)),
    [true, true, true],
  );
  clis[1]!.go();
  await tick();
  assert.deepEqual(turnsOf(h, 'chat-2'), ['running', 'success']);
  assert.deepEqual(turnsOf(h, 'chat-1'), ['running']);
  assert.deepEqual(turnsOf(h, 'chat-4'), ['queued', 'running', 'success']);
  assert.deepEqual(runs(h), [true, false, true, false, false]);
  clis[0]!.go();
  clis[2]!.go();
  await tick();
  await h.settle();
  assert.deepEqual(runs(h), [false, false, false, false, false]);
  assert.deepEqual([...h.backups.names].sort(), ['chat-1', 'chat-2', 'chat-3', 'chat-4']);
  for (const chat of ['chat-1', 'chat-3']) assert.deepEqual(turnsOf(h, chat), ['running', 'success']);
});

test('a chat goes on from its own HOME also in another sandbox than the last time', async () => {
  const h = harness({ chats: 1 });
  h.container.programs = [says('sess-1')];
  await h.send('chat-1', 'Hi');
  await tick();
  await h.settle();
  const other = waits('sess-2');
  h.container.programs = [other.program];
  h.chatContainers[0]!.programs = [says('sess-1')];
  await h.send('chat-2', 'Long work');
  await tick();
  await h.send('chat-1', 'Go on');
  await tick();
  assert.deepEqual(
    h.chatBackups[0]!.restored.map(({ id }) => id),
    ['backup-1'],
  );
  assert.deepEqual(h.backups.restored, []);
  const { argv } = cliOf(h.chatContainers[0]!);
  assert.equal(argv[argv.indexOf('--resume') + 1], 'sess-1');
  other.go();
  await tick();
  await h.settle();
  assert.deepEqual(h.backups.names, ['chat-1', 'chat-1', 'chat-2']);
});

test('messages in the same moment never take the last place together: the others wait', async () => {
  const h = harness({ chats: 3, limiter: capOf(2) });
  all(h).forEach((one, i) => (one.programs = [waits(`sess-${i}`).program]));
  await h.send('chat-1', 'Hi');
  await tick();
  const answers = await Promise.all([h.send('chat-2', 'A'), h.send('chat-3', 'B'), h.send('chat-4', 'C')]);
  assert.deepEqual(answers, [null, null, null]);
  await tick();
  assert.equal(runs(h).filter(Boolean).length, 2);
  assert.equal(h.socket.of('user.message').length, 4);
  assert.deepEqual(['chat-2', 'chat-3', 'chat-4'].map((chat) => turnsOf(h, chat).at(-1)).sort(), ['queued', 'queued', 'running']);
  assert.ok(!h.socket.texts().some((text) => text.startsWith('notice:')));
});

test('messages of three chats in the same moment all start: none counts the others twice', async () => {
  const h = harness({ apart: true, chats: 3, limiter: capOf(4) });
  all(h).forEach((one, i) => (one.programs = [says(`sess-${i}`)]));
  assert.deepEqual(await Promise.all(['chat-1', 'chat-2', 'chat-3'].map((chat) => h.send(chat, 'Hi'))), [null, null, null]);
  await tick();
  await h.settle();
  for (const chat of ['chat-1', 'chat-2', 'chat-3']) assert.deepEqual(turnsOf(h, chat), ['running', 'success']);
});

test('a job starts beside as many chats as can run, and then no chat more', async () => {
  const h = harness({ apart: true, chats: 4, limiter: capOf(4) });
  all(h).forEach((one, i) => (one.programs = [waits(`sess-${i}`).program]));
  for (const chat of ['chat-1', 'chat-2', 'chat-3']) await h.send(chat, 'Hi');
  await tick();
  const job = waits('sess-j', '', { said: 'checked' });
  h.jobContainer.programs = [job.program];
  const answer = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  assert.equal(h.jobContainer.running, true);
  assert.equal(await h.send('chat-4', 'Hi'), null);
  job.go();
  assert.deepEqual(await answer, { status: 'done', result: { said: 'checked' } });
  await tick();
  assert.deepEqual(turnsOf(h, 'chat-4'), ['queued'], 'the place of the job stays free for the next one');
});

test('a run reaches its own chat only: the addresses of one are not those of another, and end with it', async () => {
  const h = harness({ chats: 1 });
  const [one, two] = [waits('sess-1'), waits('sess-2')];
  h.container.programs = [one.program];
  h.chatContainers[0]!.programs = [two.program];
  await h.send('chat-1', 'Hi');
  await h.send('chat-2', 'Hi');
  await tick();
  const [a, b] = [tokenOf(h.container), tokenOf(h.chatContainers[0]!)];
  assert.notEqual(a, b);
  const chatOf = async (token: string) => {
    const scope = await h.workspace.scopeOf(token);
    return scope !== null && typeof scope === 'object' && scope.kind === 'chat' ? scope.chatId : null;
  };
  assert.deepEqual([await chatOf(a), await chatOf(b)], ['chat-1', 'chat-2']);
  assert.deepEqual([h.mounts.mounts, h.chatMounts[0]!.mounts], [[WS], [WS]]);
  one.go();
  await tick();
  assert.deepEqual([await chatOf(a), await chatOf(b)], [null, 'chat-2']);
  h.workspace.interruptChat('chat-1');
  await tick();
  assert.equal(h.chatContainers[0]!.running, true, 'a stop of one chat does not touch another');
  h.workspace.interruptChat('chat-2');
  await tick();
  assert.deepEqual(turnsOf(h, 'chat-2'), ['running', 'interrupted']);
  assert.equal(h.chatContainers[0]!.running, false);
});

test('each sandbox has the brain reads of its own run', async () => {
  const h = harness({ chats: 1, deps: { brainReadsPerRun: 300, brainReadsPerDay: 10_000 } });
  h.container.programs = [waits('sess-1').program];
  h.chatContainers[0]!.programs = [waits('sess-2').program];
  await h.send('chat-1', 'Hi');
  assert.equal(h.workspace.takeBrainReads(10, 'chat-2'), 0, 'no run goes there');
  await h.send('chat-2', 'Hi');
  await tick();
  assert.equal(h.workspace.takeBrainReads(300, 'chat-2'), 300);
  assert.equal(h.workspace.takeBrainReads(10, 'chat-2'), 0);
  assert.equal(h.workspace.takeBrainReads(200, 'own'), 200);
});

/** Two chats that each wait on a card; what the CLIs do once they go on. */
async function twoCards(places: number, then: Program[]) {
  const h = harness({ chats: 2, limiter: capOf(places) });
  const asks =
    (n: number): Program =>
    async ({ exec, out, request, killed }) => {
      out(claudeLines(`sess-${n}`, '')[0]!);
      const body = toolCall('account_groups_create_account_group', { name: `Team ${n}` });
      await request(runAddresses(exec).zernio, { method: 'POST', body });
      return killed;
    };
  h.container.programs = [asks(1), asks(2), ...then];
  for (const chat of ['chat-1', 'chat-2']) {
    await h.send(chat, 'Pause it');
    await tick();
    await h.settle();
  }
  assert.equal(h.socket.cards().length, 2);
  return h;
}

test('chats whose cards are answered go on side by side', async () => {
  const [one, two] = [waits('sess-1'), waits('sess-2')];
  const h = await twoCards(3, [one.program]);
  h.chatContainers[0]!.programs = [two.program];
  for (const card of h.socket.cards()) h.answer(card.id, false, undefined, 'user-1');
  await tick();
  assert.deepEqual(runs(h), [true, true, false]);
  one.go();
  two.go();
  await tick();
  assert.deepEqual([turnsOf(h, 'chat-1').at(-1), turnsOf(h, 'chat-2').at(-1)], ['success', 'success']);
});

test('with one place they go on one after the other, with no refusal in the chat', async () => {
  const one = waits('sess-1');
  const h = await twoCards(1, [one.program, says('sess-2')]);
  for (const card of h.socket.cards()) h.answer(card.id, false, undefined, 'user-1');
  await tick();
  assert.deepEqual(runs(h), [true, false, false]);
  // Its card is answered: it waits for a place, and no more for a person.
  assert.equal(turnsOf(h, 'chat-2').at(-1), 'queued');
  assert.deepEqual(await h.workspace.brainRun('chat-2').then((run) => run.ok && run.status), 'running', 'its turn is not over');
  one.go();
  await tick();
  await tick();
  assert.deepEqual([turnsOf(h, 'chat-1').at(-1), turnsOf(h, 'chat-2').at(-1)], ['success', 'success']);
  assert.deepEqual(
    turnsOf(h, 'chat-2'),
    ['running', 'waiting', 'queued', 'running', 'success'],
    'it does not start before there is a place',
  );
  assert.ok(!h.socket.texts().some((text) => text.startsWith('notice:')), h.socket.texts().join('\n'));
});

test('after a restart, when the cap is not known yet, two answered chats do not keep each other from the one place', async () => {
  const before = await twoCards(1, []);
  const cards = before.socket.cards();
  const deps = { sql: before.sql, container: before.container, randomUUID: () => crypto.randomUUID() };
  const h = harness({ chats: before.chatContainers, limiter: capOf(1), deps });
  for (const one of all(before)) one.programs = [says('sess-1')];
  for (const { id, chatId } of cards)
    assert.equal(h.workspace.answerCard({ chatId, cardId: id, allow: false, userId: 'user-1', userEmail: 'staff@example.com' }).ok, true);
  for (let i = 0; i < 6; i++) await tick();
  assert.deepEqual([turnsOf(h, 'chat-1').at(-1), turnsOf(h, 'chat-2').at(-1)], ['success', 'success']);
});

test('a restart stops the sandbox of each chat and tells each; the next message does not wait for one that hangs', async () => {
  const sql = fakeSql();
  const first = harness({ chats: 2, deps: { sql } });
  all(first).forEach((one, i) => (one.programs = [waits(`sess-${i}`).program]));
  for (const chat of ['chat-1', 'chat-2', 'chat-3']) await first.send(chat, 'Hi');
  await tick();
  assert.deepEqual(runs(first), [true, true, true]);
  first.chatContainers[0]!.destroy = () => new Promise(() => {});
  const randomUUID = () => crypto.randomUUID();
  const deps = { sql, container: first.container, randomUUID, stopMs: 5_000, settleMs: 5_000 };
  const back = harness({ chats: first.chatContainers, deps });
  await tick();
  assert.deepEqual(runs(first), [false, true, false]);
  const rows = sql.exec("SELECT chat_id FROM events WHERE type = 'turn.completed' ORDER BY chat_id").toArray();
  assert.deepEqual(
    rows.map((row) => row.chat_id),
    ['chat-1', 'chat-2', 'chat-3'],
  );
  first.container.programs = [says('sess-9')];
  const from = Date.now();
  const sent = await back.workspace.sendMessage({ chatId: 'chat-2', messageId: 'again', text: 'Again', userEmail: 'staff@example.com' });
  assert.equal(sent.ok, true);
  assert.ok(Date.now() - from < 1_000);
  await tick();
  assert.equal(turnsOf(back, 'chat-2').at(-1), 'success');
});

test('two copies that end in the same moment never pass the limit of the workspace together', async () => {
  const h = harness({ chats: 1, deps: { homeMaxMb: 6, homesMaxMb: 8 } });
  const MB = 1024 * 1024;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  for (const backups of [h.backups, h.chatBackups[0]!]) {
    const backup = backups.backup.bind(backups);
    backups.backup = async (options) => {
      const record = { ...(await backup(options)), size: 5 * MB };
      await gate;
      return record;
    };
  }
  h.container.programs = [says('sess-1')];
  h.chatContainers[0]!.programs = [says('sess-2')];
  await Promise.all([h.send('chat-1', 'Hi'), h.send('chat-2', 'Hi')]);
  await tick();
  open();
  await tick();
  await h.settle();
  const kept = h.sql.exec('SELECT size FROM homes WHERE record IS NOT NULL').toArray();
  assert.deepEqual(
    kept.map((row) => row.size),
    [5 * MB],
  );
  assert.equal(h.backups.deleted.length, 1, 'the new copy that is not kept goes');
  assert.equal(h.socket.texts().filter((text) => text.startsWith('notice:')).length, 1);
});

test('the way back: with the switch off all chats run in the shared container again, one turn at a time', async () => {
  const h = harness({ chats: 2, deps: { chatsApart: false } });
  const one = waits('sess-1');
  h.container.programs = [one.program, says('sess-2')];
  await h.send('chat-1', 'Hi');
  await tick();
  assert.equal(await h.send('chat-2', 'Hi'), null);
  await tick();
  assert.deepEqual(turnsOf(h, 'chat-2'), ['queued']);
  one.go();
  await tick();
  assert.deepEqual(turnsOf(h, 'chat-2'), ['queued', 'running', 'success']);
  await h.settle();
  assert.deepEqual([h.container.starts.length, ...h.chatContainers.map((c) => c.starts.length)], [2, 0, 0]);
});

test('the delete of the workspace stops each chat, and saves none', async () => {
  const h = harness({ apart: true, chats: 2 });
  all(h).forEach((one, i) => (one.programs = [waits(`sess-${i}`).program]));
  for (const chat of ['chat-1', 'chat-2', 'chat-3']) await h.send(chat, 'Hi');
  await tick();
  await h.workspace.destroy();
  assert.deepEqual(runs(h), [false, false, false]);
  assert.deepEqual(h.backups.saved, []);
});

test('a sandbox that dies while the HOME comes back says nothing about the copy: the chat keeps its session, in each sandbox', async () => {
  for (const where of ['own', 'other']) {
    const h = harness({ chats: 1 });
    h.container.programs = [says('sess-1'), waits('sess-2').program];
    await h.send('chat-1', 'Hi');
    await tick();
    await h.settle();
    if (where === 'other') await h.send('chat-2', 'Long work');
    await tick();
    const [container, backups] = where === 'own' ? [h.container, h.backups] : [h.chatContainers[0]!, h.chatBackups[0]!];
    const restore = backups.restore.bind(backups);
    backups.restore = async () => {
      // The workspace object hears of it with the next beat only.
      container.running = false;
      throw new Error('the connection was lost');
    };
    container.programs = [says('sess-1')];
    await h.send('chat-1', 'Again');
    await tick();
    const session = () => h.sql.exec("SELECT session FROM homes WHERE chat_id = 'chat-1'").toArray()[0]?.session;
    assert.equal(session(), 'sess-1', where);
    assert.equal(turnsOf(h, 'chat-1').at(-1), 'error');
    backups.restore = restore;
    await h.send('chat-1', 'And again');
    await tick();
    assert.equal(backups.restored.at(-1)?.id, 'backup-1');
    // A copy that is broken is not used again, in each sandbox.
    backups.failRestore = true;
    await h.send('chat-1', 'Once more');
    await tick();
    assert.equal(turnsOf(h, 'chat-1').at(-1), 'success');
    assert.ok(!cliOf(container).argv.includes('--resume'), where);
  }
});

test('the delete of the workspace waits for a copy that is still written, in each sandbox', async () => {
  const h = harness({ chats: 1 });
  h.container.programs = [says('sess-1')];
  h.chatContainers[0]!.programs = [says('sess-2')];
  let [began, ended] = [0, 0];
  for (const backups of [h.backups, h.chatBackups[0]!]) {
    const backup = backups.backup.bind(backups);
    backups.backup = async (options) => {
      began++;
      await new Promise((resolve) => setTimeout(resolve, 60));
      ended++;
      return backup(options);
    };
  }
  await Promise.all([h.send('chat-1', 'Hi'), h.send('chat-2', 'Hi')]);
  await tick();
  assert.equal(began, 2);
  await h.workspace.destroy();
  assert.equal(ended, 2);
});

test('a message right after a restart is taken, also when the old sandboxes stop while the limiter reads', async () => {
  for (const [places, count] of [
    [2, 1],
    [4, 3],
  ] as const) {
    const sql = fakeSql();
    const first = harness({ apart: true, chats: 3, deps: { sql }, limiter: capOf(places) });
    for (const one of all(first)) one.programs = [waits('sess-1').program];
    for (let i = 1; i <= count; i++) assert.equal(await first.send(`chat-${i}`, 'Hi'), null);
    await tick();
    for (const one of all(first)) {
      const destroy = one.destroy.bind(one);
      one.destroy = async (reason) => {
        await tick();
        await destroy(reason);
      };
    }
    const cap = capOf(places);
    const slow: Limiter = {
      ...cap,
      allow: async (...args) => {
        const said = await cap.allow(...args);
        await new Promise((resolve) => setTimeout(resolve, 40));
        return said;
      },
    };
    const deps = { sql, container: first.container, randomUUID: () => crypto.randomUUID() };
    const back = harness({ apart: first.jobContainer, chats: first.chatContainers, limiter: slow, deps });
    const again = { chatId: 'chat-1', messageId: 'again', text: 'Again', userEmail: 'staff@example.com' };
    assert.equal((await back.workspace.sendMessage(again)).ok, true, `${places} places`);
    back.workspace.interruptChat('chat-1');
    await tick();
  }
});

test('a sandbox that nobody can stop does not take the next chats while another one is free', async () => {
  const h = harness({ chats: 2, deps: { stopMs: 10 } });
  all(h).forEach((one, i) => (one.programs = [says(`sess-${i}`)]));
  h.container.destroy = async () => {
    throw new Error('no answer');
  };
  await h.send('chat-1', 'Hi');
  await tick();
  await h.settle();
  // Past the latest end of its run its time is counted, and nobody asks any more.
  h.clock.now += 3 * 60 * 60_000;
  await h.workspace.alarm();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual([h.workspace.restarting, h.container.running], [false, true]);
  await h.send('chat-2', 'Hi');
  await tick();
  assert.equal(turnsOf(h, 'chat-2').at(-1), 'success');
  // It is tried again with a new chat, for it runs until the object is quiet.
  await new Promise((resolve) => setTimeout(resolve, 30));
  h.container.destroy = async () => void (h.container.running = false);
  await h.send('chat-2', 'Again');
  await tick();
  assert.deepEqual([h.workspace.restarting, h.container.running], [false, false]);
});

test('an edit is not refused while other chats run: the new message waits, and starts when staff raise the cap', async () => {
  let places = 1;
  const limiter: Limiter = {
    allow: (...args) => capOf(places).allow(...args),
    roomForTurn: (...args) => capOf(places).roomForTurn!(...args),
  };
  const h = harness({ chats: 1, limiter });
  h.container.programs = [says('sess-1'), waits('sess-2').program];
  await h.send('chat-1', 'Hi');
  await tick();
  await h.settle();
  await h.send('chat-2', 'Long work');
  await tick();
  const { messageId } = h.socket.of('user.message')[0]!.payload as { messageId: string };
  h.chatContainers[0]!.programs = [says('sess-3'), says('sess-4')];
  assert.equal((await h.workspace.rewindChat({ chatId: 'chat-1', messageId })).ok, true);
  assert.equal(await h.send('chat-1', 'Hi again'), null);
  await tick();
  assert.equal(turnsOf(h, 'chat-1').at(-1), 'queued');
  places = 4;
  // The next message asks the caps again: both start.
  assert.equal(await h.send('chat-3', 'Hi'), null);
  await tick();
  await tick();
  assert.deepEqual([turnsOf(h, 'chat-1').at(-1), turnsOf(h, 'chat-3').at(-1)], ['success', 'success']);
});

test('a delete of the workspace calls only the sandboxes that ever ran, and the one of jobs', async () => {
  const h = harness({ apart: true, chats: 3 });
  h.container.programs = [waits('sess-1').program];
  h.chatContainers[0]!.programs = [says('sess-2')];
  await h.send('chat-1', 'Hi');
  await h.send('chat-2', 'Hi');
  await tick();
  await tick();
  h.calls.length = 0;
  await h.workspace.destroy();
  assert.deepEqual(h.calls, ['job close', 'chat-2 close']);
});

test('each chat says once a day that little agent time is left, before its answer', async () => {
  let resets = '2026-12-22';
  let low: string | null = null;
  let who = 'workspace';
  const limiter: Limiter = {
    allow: async () => ({ ok: true, places: 4 }),
    beforeRun: async () => ({
      ok: true,
      places: 4,
      deadline: { ms: 60_000, message: 'stop' },
      lowTime: low && `About ${low} of agent time are left today for this ${who}. It starts again at ${resets} 00:00 UTC.`,
    }),
    agentTime: async () => ({ usedSeconds: 60, totalSeconds: 7200, resetsAt: '2026-12-22T00:00:00.000Z' }),
  };
  const h = harness({ chats: 1, limiter });
  h.container.programs = Array.from({ length: 9 }, () => says('sess-1'));
  const told = (chatId: string) =>
    h.socket
      .of('error')
      .filter((e) => e.sessionId === chatId)
      .map((e) => String((e.payload as { message: string }).message).split(' of ')[0]);
  const ask = async (chatId: string) => {
    assert.equal(await h.send(chatId, 'Hi'), null);
    await tick();
    await h.settle();
  };
  await ask('chat-1');
  assert.deepEqual(told('chat-1'), []);
  low = '30 minutes';
  await ask('chat-1');
  low = '20 minutes';
  await ask('chat-1');
  await ask('chat-2');
  assert.deepEqual([told('chat-1'), told('chat-2')], [['About 30 minutes'], ['About 20 minutes']]);
  assert.equal(turnsOf(h, 'chat-1').at(-1), 'success');
  resets = '2026-12-23';
  await ask('chat-1');
  assert.deepEqual(told('chat-1'), ['About 30 minutes', 'About 20 minutes']);
  // An edit of the message cuts the line away: the chat says it again, and only then.
  const { messageId } = h.socket.of('user.message').findLast((e) => e.sessionId === 'chat-1')!.payload as { messageId: string };
  assert.equal((await h.workspace.rewindChat({ chatId: 'chat-1', messageId })).ok, true);
  low = '15 minutes';
  await ask('chat-1');
  await ask('chat-1');
  assert.deepEqual(told('chat-1'), ['About 30 minutes', 'About 20 minutes', 'About 15 minutes']);
  assert.ok(h.socket.of('error').every((e) => (e.payload as { info?: boolean }).info === true));
  // An answer that ends early because others hold the rest says it each time.
  who = 'answer';
  low = '7 minutes';
  await ask('chat-2');
  await ask('chat-2');
  assert.deepEqual(told('chat-2'), ['About 20 minutes', 'About 7 minutes', 'About 7 minutes']);
  assert.deepEqual(await h.workspace.agentTime(), {
    ok: true,
    usedSeconds: 60,
    totalSeconds: 7200,
    resetsAt: '2026-12-22T00:00:00.000Z',
  });
  await h.workspace.destroy();
  assert.equal((await h.workspace.agentTime()).ok, false);
});
