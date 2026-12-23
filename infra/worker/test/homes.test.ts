// Each chat has its own saved HOME (its CLI's session files). The one that all chats shared before is put aside: nothing restores it, and
// nothing deletes it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './long-timers.ts';
import { listHomes } from '../src/home-copies.ts';
import { afterHistory, claudeLines, fakeSql, type Harness, harness, type Program, toolCall, WS } from './fakes.ts';

const MB = 1024 * 1024;
const says =
  (session: string, seen: string[][] = []): Program =>
  async ({ exec, out }) => {
    seen.push(exec.argv);
    for (const line of claudeLines(session, `from ${session}`)) out(line);
    return 0;
  };
const turn = async (h: Harness, chatId: string, text = 'Hi') => {
  assert.equal(await h.send(chatId, text), null);
  await h.settle();
};
const restored = (h: Harness) => h.backups.restored.map((record) => record.id);
const homes = (h: Harness) =>
  Object.fromEntries(
    h.sql
      .exec('SELECT chat_id, record, session FROM homes ORDER BY chat_id')
      .toArray()
      .map((row) => [row.chat_id, [row.record ? (JSON.parse(String(row.record)) as { id: string }).id : null, row.session]]),
  );
const told = (h: Harness) => h.socket.texts().filter((text) => text.includes('She still has the newest text of this chat'));
/** What `du` says of HOME: over the limit it was given, or not. The limits it was given. */
const sizes = (h: Harness, over: { now: boolean }): string[] => {
  const limits: string[] = [];
  h.container.helper = (argv) => {
    if (!argv.some((arg) => arg.includes('du -sm'))) return undefined;
    limits.push(argv[5]!);
    return { code: over.now ? 3 : 0 };
  };
  return limits;
};

/** The storage of the version before: one HOME for all chats, and their sessions in it. */
const OLD = { id: 'shared-1', dir: '/home/agent', size: 5, sha256: 'x', format: 'tar+zstd/1' };
const writeShared = (sql: ReturnType<typeof fakeSql>, sessions: Record<string, string>) => {
  sql.exec("INSERT INTO meta (key, value) VALUES ('home_backup', ?)", JSON.stringify(OLD));
  for (const [id, session] of Object.entries(sessions))
    sql.exec(
      `INSERT INTO chats (id, provider, cli_session, created_at) VALUES (?, 'claude', ?, 1)
       ON CONFLICT (id) DO UPDATE SET cli_session = excluded.cli_session`,
      id,
      session,
    );
};

test('a chat gets back its own HOME and never that of another; its newer copy takes the place of the one before', async () => {
  const h = harness();
  const seen: string[][] = [];
  h.container.programs = [says('sess-1', seen), says('sess-2', seen), says('sess-1', seen), says('sess-2', seen)];
  await turn(h, 'chat-1');
  await turn(h, 'chat-2');
  assert.deepEqual(restored(h), [], 'chat-2 starts with an empty HOME');
  assert.deepEqual(homes(h), { 'chat-1': ['backup-1', 'sess-1'], 'chat-2': ['backup-2', 'sess-2'] });
  assert.deepEqual(h.backups.names, ['chat-1', 'chat-2'], 'each copy says whose it is');
  await turn(h, 'chat-1');
  await turn(h, 'chat-2');
  assert.deepEqual(restored(h), ['backup-1', 'backup-2']);
  assert.ok(seen[2]!.includes('sess-1') && seen[3]!.includes('sess-2'));
  assert.deepEqual(h.backups.deleted, ['backup-1', 'backup-2']);
  assert.deepEqual(homes(h), { 'chat-1': ['backup-3', 'sess-1'], 'chat-2': ['backup-4', 'sess-2'] });
});

test('the HOME that all chats shared is put aside whole: no run restores it, and no path deletes it', async () => {
  const sql = fakeSql();
  harness({ deps: { sql } });
  writeShared(sql, { 'chat-1': 'old-1', 'chat-2': 'old-2' });
  const h = harness({ deps: { sql } });
  const kept = () => sql.exec('SELECT record, sessions FROM shared_homes').toArray();
  const aside = [{ record: JSON.stringify(OLD), sessions: JSON.stringify({ 'chat-1': 'old-1', 'chat-2': 'old-2' }) }];
  assert.deepEqual(
    kept().map((row) => ({ ...row })),
    aside,
  );
  // What the older version reads: after a way back to it, each chat starts from its history.
  assert.equal(sql.exec("SELECT * FROM meta WHERE key = 'home_backup'").toArray().length, 0);
  assert.equal(sql.exec('SELECT * FROM chats WHERE cli_session IS NOT NULL').toArray().length, 0);

  const over = { now: false };
  sizes(h, over);
  const seen: string[][] = [];
  h.container.programs = Array.from({ length: 6 }, () => says('sess-1', seen));
  await turn(h, 'chat-1');
  assert.ok(!seen[0]!.includes('old-1'));
  await turn(h, 'chat-1');
  over.now = true;
  await turn(h, 'chat-1');
  over.now = false;
  await turn(h, 'chat-1');
  h.backups.failRestore = true;
  await turn(h, 'chat-1');
  await h.workspace.alarm();
  assert.deepEqual(await h.workspace.purgeChat('chat-1'), { ok: true });
  assert.deepEqual(await h.workspace.purgeChat('chat-2'), { ok: true });
  await h.settle();
  h.clock.now += 48 * 60 * 60 * 1000;
  await h.workspace.alarm();
  await h.settle();
  harness({ deps: { sql } });
  assert.ok(h.backups.deleted.length > 0);
  assert.ok(![...h.backups.deleted, ...restored(h)].includes('shared-1') && !h.backups.calls.some((call) => call.includes('shared-1')));
  assert.deepEqual(
    kept().map((row) => ({ ...row })),
    aside,
  );
});

test('after a way back to the older version and forth again, a chat starts from its history, not from a copy that misses turns', async () => {
  const h = harness();
  h.container.programs = [says('sess-1'), says('sess-2')];
  await turn(h, 'chat-1');
  await turn(h, 'chat-2');
  // The older version ran: chat-1 went on there, chat-2 did not.
  writeShared(h.sql, { 'chat-1': 'old-1' });
  const again = harness({ deps: { sql: h.sql, randomUUID: () => crypto.randomUUID() } });
  assert.deepEqual(homes(h), { 'chat-1': ['backup-1', null], 'chat-2': ['backup-2', null] });
  const seen: string[][] = [];
  again.container.programs = [says('sess-3', seen)];
  // Not `turn`: its ids start again, and a message sent twice runs once.
  const next = { chatId: 'chat-1', messageId: 'm-next', text: 'Hi', userEmail: 'staff@example.com' };
  assert.equal((await again.workspace.sendMessage(next)).ok, true);
  await again.settle();
  assert.deepEqual(restored(again), []);
  assert.ok(!seen[0]!.includes('--resume'));
});

test('over the limit of a chat nothing is saved and nothing is deleted; the chat starts anew, says so once, and is saved again later', async () => {
  const h = harness();
  const over = { now: false };
  const limits = sizes(h, over);
  const seen: string[][] = [];
  h.container.programs = Array.from({ length: 6 }, (_, i) => says(`sess-${i}`, seen));
  await turn(h, 'chat-1');
  await turn(h, 'chat-2');
  over.now = true;
  await turn(h, 'chat-1');
  await turn(h, 'chat-1');
  await h.workspace.alarm();
  await h.settle();
  assert.deepEqual(h.backups.deleted, []);
  assert.deepEqual(homes(h), { 'chat-1': ['backup-1', null], 'chat-2': ['backup-2', 'sess-1'] }, 'only this chat');
  assert.ok(!seen[3]!.includes('--resume'));
  assert.equal(told(h).length, 1);
  assert.match(told(h)[0]!, /files of this chat got too big/);
  over.now = false;
  await turn(h, 'chat-1');
  assert.deepEqual(homes(h)['chat-1'], ['backup-3', 'sess-4']);
  assert.deepEqual(h.backups.deleted, ['backup-1']);
  assert.deepEqual(new Set(limits), new Set(['300']));
});

test('over the limit of the workspace a new copy is not saved, and no other chat loses its own', async () => {
  const h = harness({ deps: { homesMaxMb: 10 } });
  const backup = h.backups.backup.bind(h.backups);
  h.backups.backup = async (options) => ({ ...(await backup(options)), size: 6 * MB });
  const over = { now: false };
  const limits = sizes(h, over);
  h.container.programs = [says('sess-1'), says('sess-2'), says('sess-1')];
  await turn(h, 'chat-1');
  // `du` says that it fits in what is left, and the storage holds more: that new copy goes, and only that one.
  await turn(h, 'chat-2');
  assert.deepEqual(limits, ['10', '4']);
  assert.deepEqual(homes(h), { 'chat-1': ['backup-1', 'sess-1'], 'chat-2': [null, null] });
  assert.deepEqual(h.backups.deleted, ['backup-2']);
  assert.match(told(h)[0]!, /files of all chats together reached their limit/);
  // The copy that a new one replaces does not count.
  await turn(h, 'chat-1');
  assert.equal(limits[2], '10');
  assert.deepEqual(homes(h)['chat-1'], ['backup-3', 'sess-1']);
});

test('a copy that cannot be restored stays and is not tried again; the next save replaces it', async () => {
  const h = harness();
  h.container.programs = [says('sess-1'), says('sess-2'), says('sess-3')];
  await turn(h, 'chat-1');
  h.backups.failRestore = true;
  h.backups.failBackup = true;
  await turn(h, 'chat-1');
  assert.deepEqual(homes(h), { 'chat-1': ['backup-1', null] });
  assert.deepEqual(h.backups.deleted, []);
  h.backups.failBackup = false;
  await turn(h, 'chat-1');
  assert.equal(h.backups.calls.filter((call) => call.startsWith('restore')).length, 1);
  assert.deepEqual(homes(h), { 'chat-1': ['backup-2', 'sess-3'] });
  assert.deepEqual(h.backups.deleted, ['backup-1']);
});

test("a chat deleted for good takes its copy with it; a delete that fails is tried again until it works, and the other chats' stay", async () => {
  const h = harness();
  h.container.programs = [says('sess-1'), says('sess-2')];
  await turn(h, 'chat-1');
  await turn(h, 'chat-2');
  h.backups.failDelete = true;
  assert.deepEqual(await h.workspace.purgeChat('chat-1'), { ok: true });
  await h.settle();
  assert.deepEqual(homes(h), { 'chat-2': ['backup-2', 'sess-2'] });
  assert.equal(h.alarms.at(-1)! - h.clock.now, 60 * 60 * 1000);
  // Also after a restart: the list is in the storage.
  const next = harness({ deps: { sql: h.sql, now: () => h.clock.now } });
  await next.workspace.alarm();
  await next.settle();
  assert.deepEqual(next.backups.deleted, [], 'not before its time');
  h.clock.now += 60 * 60 * 1000;
  await next.workspace.alarm();
  await next.settle();
  assert.deepEqual(next.backups.deleted, ['backup-1']);
  assert.equal(h.sql.exec('SELECT * FROM home_deletes').toArray().length, 0);
});

const ASK = 'account_groups_create_account_group';
/** Opens a card, by a call to Zernio or by one of Madison's own tools. */
const opens =
  (host: 'zernio' | 'tools', tool: string, input: Record<string, unknown>, session = 'sess-1'): Program =>
  async (ctx) => {
    ctx.out(claudeLines(session, '')[0]!);
    const run = /\/t\/[0-9a-f]{64}/.exec(JSON.stringify(ctx.exec.argv))![0];
    await ctx.request(`http://${host}.madison.internal${run}/mcp`, { method: 'POST', body: toolCall(tool, input) });
    return ctx.killed;
  };
const hears =
  (heard: string[], session = 'sess-1'): Program =>
  async ({ exec, out }) => {
    heard.push(exec.stdin);
    for (const line of claudeLines(session, 'ok')) out(line);
    return 0;
  };

test('in a full workspace, what a person approved is an order once: the later turns read it as something that happened', async () => {
  const h = harness();
  sizes(h, { now: true });
  const heard: string[] = [];
  h.container.programs = [opens('tools', 'propose_plan', { plan: 'Pause "Brand".' }), hears(heard), hears(heard), hears(heard)];
  h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
  await turn(h, 'chat-1');
  const cardId = String((h.socket.of('request.opened')[0]!.payload as { requestId: string }).requestId);
  h.workspace.answerPlan({ chatId: 'chat-1', cardId, approve: true, userId: 'u-1', userEmail: 'staff@example.com' });
  await h.settle();
  assert.match(afterHistory(heard[0]!), /Carry the plan out now\.$/);
  await turn(h, 'chat-1', 'Thanks!');
  await turn(h, 'chat-1', 'What day is it?');
  for (const prompt of heard.slice(1)) assert.doesNotMatch(prompt, /Carry the plan out/);
  assert.match(afterHistory(heard[2]!), /What day is it\?$/);
  assert.equal(h.sql.exec('SELECT * FROM carry WHERE sent = 1').toArray().length, 0);
});

for (const end of ['its save fails', 'the sandbox goes away', 'the object restarts'] as const)
  test(`a turn that opened a card, and ${end}: the older session is not used, and the allowed call is in the prompt`, async () => {
    const h = harness();
    const heard: string[] = [];
    const card = opens('zernio', ASK, { name: 'Team A' });
    h.container.programs = [
      says('sess-1'),
      async (ctx) => {
        if (end === 'its save fails') h.backups.failBackup = true;
        const code = await card(ctx);
        if (end === 'the sandbox goes away') h.container.running = false;
        return code;
      },
      hears(heard, 'sess-2'),
    ];
    await turn(h, 'chat-1');
    if (end === 'the object restarts') h.backups.hangBackup = true;
    assert.equal(await h.send('chat-1', 'Make a group'), null);
    let now = h;
    if (end === 'the object restarts') {
      while (h.socket.cards().length === 0 || h.backups.calls.filter((call) => call.startsWith('backup')).length < 2)
        await new Promise((resolve) => setTimeout(resolve, 5));
      now = harness({ deps: { sql: h.sql, randomUUID: () => crypto.randomUUID(), randomHex: () => 'f'.repeat(64) } });
      now.container.programs = [hears(heard, 'sess-2')];
    } else await h.settle();
    h.backups.failBackup = false;
    const cardId = h.socket.cards()[0]!.id;
    const answer = { chatId: 'chat-1', cardId, allow: true, userId: 'u-1', userEmail: 'staff@example.com' };
    const before = restored(now);
    assert.deepEqual(now.workspace.answerCard(answer), { ok: true });
    await now.settle();
    assert.match(heard[0]!, /with exactly these arguments\. It has not run yet\.\]\n{"name":"Team A"}\n/);
    assert.deepEqual(restored(now), before);
  });

test('after a way back to the older version: no copy of a chat that it deleted or cut is restored, and none is deleted', async () => {
  const h = harness();
  h.container.programs = [says('sess-1'), says('sess-2'), says('sess-3'), says('sess-4')];
  for (const chatId of ['chat-1', 'chat-2', 'chat-3', 'chat-4']) await turn(h, chatId);
  // The older version does not know `homes`: a purge there, and an edit, which leaves no session.
  h.sql.exec("DELETE FROM events WHERE chat_id = 'chat-1'");
  h.sql.exec("DELETE FROM chats WHERE id = 'chat-1'");
  h.sql.exec("INSERT INTO events (chat_id, seq, ts, type, payload) VALUES ('chat-2', 99, 1, 'session.rewound', '{\"seq\":1}')");
  // A turn there that went on from a card, and whose session was not kept.
  h.sql.exec("INSERT INTO events (chat_id, seq, ts, type, payload) VALUES ('chat-4', 99, 1, 'assistant.message', '{\"content\":[]}')");
  const next = harness({ deps: { sql: h.sql } });
  await next.settle();
  await next.workspace.alarm();
  await next.settle();
  assert.deepEqual(homes(h), {
    'chat-1': ['backup-1', null],
    'chat-2': ['backup-2', null],
    'chat-3': ['backup-3', 'sess-3'],
    'chat-4': ['backup-4', null],
  });
  assert.deepEqual(next.backups.deleted, []);
  // A person who deletes it for good still can.
  await next.workspace.purgeChat('chat-1');
  await next.settle();
  assert.deepEqual(next.backups.deleted, ['backup-1']);
});

test('an empty list of chats, or one that cannot be read, deletes no copy', async () => {
  const h = harness();
  h.container.programs = [says('sess-1'), says('sess-2')];
  await turn(h, 'chat-1');
  await turn(h, 'chat-2');
  const copies = () => Object.values(homes(h) as Record<string, unknown[]>).map(([id]) => id);
  // Each read of the chats in turn: that of the older version's sessions, and that of the copies that miss a turn.
  for (const read of [/^SELECT id, cli_session FROM chats/, /FROM homes h/]) {
    let failed = 0;
    const failing = {
      exec: (query: string, ...bindings: (string | number | null)[]) => {
        if (!read.test(query)) return h.sql.exec(query, ...bindings);
        failed += 1;
        throw new Error('the storage does not answer');
      },
    };
    assert.throws(() => harness({ deps: { sql: failing } }), /does not answer/);
    assert.equal(failed, 1);
    assert.deepEqual(copies(), ['backup-1', 'backup-2']);
  }
  h.sql.exec('DELETE FROM chats');
  for (let day = 0; day < 2; day++) {
    const next = harness({ deps: { sql: h.sql, now: () => h.clock.now + day * 24 * 60 * 60 * 1000 } });
    await next.workspace.alarm();
    await next.settle();
    assert.deepEqual(next.backups.deleted, []);
  }
  assert.deepEqual(copies(), ['backup-1', 'backup-2']);
  assert.equal(h.sql.exec('SELECT * FROM home_deletes').toArray().length, 0);
});

test('the images of a turn that its CLI never took do not count for the chat', async () => {
  const chatImages = { typeOf: () => 'image/png', save: async () => {}, read: async () => null, drop: async () => {} };
  const h = harness({ deps: { chatImages } });
  h.container.programs = [says('sess-1'), async () => 1, says('sess-1')];
  await turn(h, 'chat-1');
  const image = new Uint8Array(3 * MB);
  const send = (messageId: string) =>
    h.workspace.sendMessage({ chatId: 'chat-1', messageId, text: 'Look', images: [image], userEmail: 'staff@example.com' });
  assert.equal((await send('i-1')).ok, true);
  await h.settle();
  assert.equal((await send('i-2')).ok, true, 'there is still room');
  await h.settle();
});

test('a save that ends after its time leaves no copy behind', async () => {
  const h = harness({ deps: { homeCopyMs: 20 } });
  h.container.programs = [says('sess-1'), says('sess-1')];
  await turn(h, 'chat-1');
  const backup = h.backups.backup.bind(h.backups);
  let end!: () => void;
  h.backups.backup = async (options) => {
    await new Promise<void>((resolve) => (end = resolve));
    return backup(options);
  };
  await turn(h, 'chat-1');
  end();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await h.settle();
  assert.deepEqual(h.backups.deleted, ['backup-2']);
  assert.deepEqual(homes(h), { 'chat-1': ['backup-1', null] });
});

test('a purge sets the alarm before its delete starts, so that no restart loses it', async () => {
  const h = harness();
  h.container.programs = [says('sess-1')];
  await turn(h, 'chat-1');
  h.backups.delete = async () => {
    assert.equal(h.alarms.at(-1)! - h.clock.now, 60 * 60 * 1000);
    h.backups.deleted.push('seen');
  };
  await h.workspace.purgeChat('chat-1');
  await h.settle();
  assert.deepEqual(h.backups.deleted, ['seen']);
});

test('a chat that waits on a card has twice the room, for its answer needs its session; the others do not', async () => {
  const h = harness();
  const limits = sizes(h, { now: false });
  h.container.programs = [opens('zernio', ASK, { name: 'Team A' }), says('sess-2')];
  await turn(h, 'chat-1');
  await turn(h, 'chat-2');
  assert.deepEqual(limits, ['600', '300']);
});

test('a turn that went on from its card and was cut off by a restart: its older session, which misses it, is not used', async () => {
  const h = harness();
  const heard: string[] = [];
  let working!: () => void;
  const atWork = new Promise<void>((resolve) => (working = resolve));
  h.container.programs = [opens('zernio', ASK, { name: 'Team A' }), () => (working(), new Promise<number>(() => {}))];
  await turn(h, 'chat-1');
  assert.deepEqual(homes(h), { 'chat-1': ['backup-1', 'sess-1'] });
  assert.equal(h.answer(h.socket.cards()[0]!.id, false, 'Not now', 'u-1'), null);
  await atWork;
  const next = harness({ deps: { sql: h.sql, randomUUID: () => crypto.randomUUID(), randomHex: () => 'f'.repeat(64) } });
  assert.deepEqual(homes(h), { 'chat-1': ['backup-1', null] });
  next.container.programs = [hears(heard, 'sess-2')];
  const message = { chatId: 'chat-1', messageId: 'm-next', text: 'And now?', userEmail: 'staff@example.com' };
  assert.equal((await next.workspace.sendMessage(message)).ok, true);
  await next.settle();
  assert.deepEqual(restored(next), []);
  assert.match(heard[0]!, /The card of account_groups_create_account_group: not allowed: Not now/);
});

test('a delete that hangs holds no turn and no other chat', async () => {
  const h = harness();
  h.container.programs = [says('sess-1'), says('sess-1'), says('sess-2')];
  await turn(h, 'chat-1');
  let end!: () => void;
  h.backups.delete = () => new Promise((resolve) => (end = resolve));
  assert.equal(await h.send('chat-1', 'Again'), null);
  for (let i = 0; i < 200 && h.socket.turns().filter((state) => state === 'done').length < 2; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(h.sql.exec('SELECT * FROM home_deletes').toArray().length, 1, 'the delete still goes');
  assert.equal(await h.send('chat-2', 'Hi'), null, 'not busy');
  end();
  await h.settle();
  assert.equal(h.sql.exec('SELECT * FROM home_deletes').toArray().length, 0);
});

for (const kept of [true, false])
  test(`a restart while the sandbox of a turn that ended stops (HOME ${kept ? 'saved' : 'not saved'}): the approved plan is no order again`, async () => {
    const h = harness();
    const heard: string[] = [];
    let stopping!: () => void;
    const atStop = new Promise<void>((resolve) => (stopping = resolve));
    h.container.programs = [
      opens('tools', 'propose_plan', { plan: 'Pause "Brand".' }),
      async (ctx) => {
        h.backups.failBackup = !kept;
        h.container.destroy = () => (stopping(), new Promise(() => {}));
        return says('sess-1')(ctx);
      },
    ];
    h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
    await turn(h, 'chat-1');
    const cardId = String((h.socket.of('request.opened')[0]!.payload as { requestId: string }).requestId);
    h.workspace.answerPlan({ chatId: 'chat-1', cardId, approve: true, userId: 'u-1', userEmail: 'staff@example.com' });
    await atStop;
    const next = harness({ deps: { sql: h.sql, randomUUID: () => crypto.randomUUID(), randomHex: () => 'f'.repeat(64) } });
    next.container.programs = [hears(heard)];
    const message = { chatId: 'chat-1', messageId: 'm-next', text: 'Thanks!', userEmail: 'staff@example.com' };
    assert.equal((await next.workspace.sendMessage(message)).ok, true);
    await next.settle();
    assert.doesNotMatch(heard[0]!, /Carry the plan out/);
    assert.match(heard[0]!, /Thanks!$/);
  });

test('the delete of the workspace waits for a copy that is being deleted, and touches no list after it', async () => {
  const h = harness();
  h.container.programs = [says('sess-1'), says('sess-2')];
  await turn(h, 'chat-1');
  await turn(h, 'chat-2');
  const deleted: (() => void)[] = [];
  const tried: string[] = [];
  h.backups.delete = (record) => (tried.push(record.id), new Promise((resolve) => void deleted.push(resolve)));
  await h.workspace.purgeChat('chat-1');
  await h.workspace.purgeChat('chat-2');
  for (let i = 0; i < 50 && tried.length < 2; i++) await new Promise((r) => setTimeout(r, 1));
  let ended = false;
  const gone = h.workspace.destroy().then(() => (ended = true));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ended, false);
  for (const end of deleted) end();
  await gone;
  const before = tried.length;
  // As index.ts then does: a late read or write of the storage would throw.
  for (const table of ['homes', 'home_deletes', 'shared_homes']) h.sql.exec(`DROP TABLE ${table}`);
  await h.workspace.alarm();
  await h.settle();
  assert.equal(tried.length, before);
  assert.deepEqual(
    h.logs.filter((line) => line.includes('no such table')),
    [],
  );
});

test('a copy that is still written when the workspace is deleted is waited for, and none is made after it', async () => {
  const h = harness();
  h.container.programs = [says('sess-1')];
  let write!: () => void;
  const written = new Promise<void>((resolve) => (write = resolve));
  const backup = h.backups.backup.bind(h.backups);
  let started = false;
  h.backups.backup = async (options) => ((started = true), await written, backup(options));
  await h.send('chat-1', 'Hi');
  for (let i = 0; i < 50 && !started; i++) await new Promise((r) => setTimeout(r, 1));
  assert.equal(started, true);
  let ended = false;
  const gone = h.workspace.destroy().then(() => (ended = true));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ended, false);
  write();
  await gone;
  await h.settle();
  assert.equal(h.backups.saved.length, 1);
  assert.deepEqual(h.backups.deleted, []);
});

test("'Delete forever' of a chat also removes its copies that no record names, and no other chat's", async () => {
  const h = harness();
  h.container.programs = [says('sess-1'), says('sess-2')];
  await turn(h, 'chat-1');
  await turn(h, 'chat-2');
  h.backups.strays = [
    { id: 'stray-1', name: 'chat-1', size: 5, at: 0 },
    { id: 'stray-2', name: 'chat-2', size: 7, at: 0 },
    { id: 'stray-3', size: 9, at: 0 },
  ];
  h.clock.now += 2 * 24 * 60 * 60 * 1000;
  assert.deepEqual(await h.workspace.savedHomes(), {
    all: { copies: 5, bytes: 23 },
    toRemove: { copies: 0, bytes: 0 },
    unrecorded: { copies: 3, bytes: 21 },
  });
  // Without the list the chat stays, and the app purges it again.
  h.backups.failList = true;
  const refused = await h.workspace.purgeChat('chat-1');
  assert.ok(!refused.ok && refused.status === 503);
  assert.deepEqual(Object.keys(homes(h)), ['chat-1', 'chat-2']);
  h.backups.failList = false;
  h.backups.failDelete = true;
  assert.deepEqual(await h.workspace.purgeChat('chat-1'), { ok: true });
  await h.settle();
  assert.deepEqual((await h.workspace.savedHomes()).toRemove, { copies: 2, bytes: 6 });
  h.backups.failDelete = false;
  h.clock.now += 2 * 60 * 60 * 1000;
  await h.workspace.alarm();
  await h.settle();
  assert.deepEqual(h.backups.deleted.toSorted(), ['backup-1', 'stray-1']);
  assert.deepEqual((await h.workspace.savedHomes()).unrecorded, { copies: 2, bytes: 16 });
});

test('a new copy with no record yet is not counted as one without a record', async () => {
  const h = harness();
  h.container.programs = [says('sess-1')];
  await turn(h, 'chat-1');
  h.backups.strays = [{ id: 'new', name: 'chat-1', size: 5, at: h.clock.now - 60_000 }];
  assert.deepEqual((await h.workspace.savedHomes()).unrecorded, { copies: 0, bytes: 0 });
});

test('the list of the copies in the storage has each page, and only copies', async () => {
  const id = (n: number) => `0f6a2c1e-77b1-4c1a-9d3e-aa11bb22cc3${n}`;
  const uploaded = new Date(1000);
  const asked: object[] = [];
  const pages = [
    {
      objects: [
        { key: `ws/${WS}/chat-homes/${id(1)}.tar.zst`, size: 3, uploaded, customMetadata: { name: 'chat-1' } },
        { key: `ws/${WS}/chat-homes/other.txt`, size: 3, uploaded },
      ],
      truncated: true,
      cursor: 'next',
    },
    { objects: [{ key: `ws/${WS}/chat-homes/${id(2)}.tar.zst`, size: 4, uploaded }], truncated: false },
  ];
  const bucket = { list: async (options: object) => (asked.push(options), pages[asked.length - 1]!) };
  assert.deepEqual(await listHomes(bucket, WS), [
    { id: id(1), name: 'chat-1', size: 3, at: 1000 },
    { id: id(2), size: 4, at: 1000 },
  ]);
  const options = { prefix: `ws/${WS}/chat-homes/`, include: ['customMetadata'] };
  assert.deepEqual(asked, [options, { ...options, cursor: 'next' }]);
});

for (const where of ['its size is read', 'it is uploaded'] as const)
  test(`a restart while HOME is saved (${where}): the plan that was carried out is no order again`, async () => {
    const h = harness();
    let reached!: () => void;
    const saving = new Promise<void>((resolve) => (reached = resolve));
    h.container.programs = [
      opens('tools', 'propose_plan', { plan: 'Pause "Brand".' }),
      async (ctx) => {
        const never = () => (reached(), new Promise<never>(() => {}));
        if (where === 'it is uploaded') h.backups.backup = never;
        else {
          const exec = h.container.exec.bind(h.container);
          h.container.exec = (argv, options) => (argv.some((arg) => arg.includes('du -sm')) ? never() : exec(argv, options));
        }
        return says('sess-1')(ctx);
      },
    ];
    h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
    await turn(h, 'chat-1');
    const cardId = String((h.socket.of('request.opened')[0]!.payload as { requestId: string }).requestId);
    h.workspace.answerPlan({ chatId: 'chat-1', cardId, approve: true, userId: 'u-1', userEmail: 'staff@example.com' });
    await saving;
    const next = harness({ deps: { sql: h.sql, randomUUID: () => crypto.randomUUID(), randomHex: () => 'f'.repeat(64) } });
    // The answer was whole: the chat does not say that it stopped.
    const ends = h.sql.exec("SELECT payload FROM events WHERE type = 'turn.completed' ORDER BY seq").toArray();
    assert.match(String(ends.at(-1)!.payload), /"status":"success"/);
    assert.deepEqual(h.sql.exec("SELECT payload FROM events WHERE type = 'error'").toArray(), []);
    const heard: string[] = [];
    next.container.programs = [hears(heard)];
    // The new object of the test counts its message ids from 1 again.
    const message = { chatId: 'chat-1', messageId: 'm-next', text: 'Thanks!', images: [], userEmail: 'staff@example.com' };
    assert.equal((await next.workspace.sendMessage(message)).ok, true);
    await next.settle();
    assert.doesNotMatch(heard[0]!, /Carry the plan out/);
    assert.match(heard[0]!, /Thanks!$/);
  });

test('the sandbox stops after a turn also when the storage of the object fails', async () => {
  const h = harness();
  const exec = h.sql.exec.bind(h.sql);
  let failed = false;
  h.sql.exec = (query, ...values) => {
    if (h.backups.failBackup && !failed && query.startsWith('UPDATE homes SET session')) {
      failed = true;
      throw new Error('SQLITE_FULL');
    }
    return exec(query, ...values);
  };
  h.container.programs = [
    async (ctx) => {
      h.backups.failBackup = true;
      return says('sess-1')(ctx);
    },
  ];
  await turn(h, 'chat-1');
  assert.equal(failed, true);
  assert.equal(h.container.running, false);
});

test('a list of the copies that ends after the delete of the workspace: a plain answer, and no read of the tables', async () => {
  for (const call of ['purgeChat', 'savedHomes'] as const) {
    const h = harness();
    h.container.programs = [says('sess-1')];
    await turn(h, 'chat-1');
    let end!: () => void;
    h.backups.list = () => new Promise((resolve) => (end = () => resolve([])));
    const asked = Promise.resolve(call === 'purgeChat' ? h.workspace.purgeChat('chat-1') : h.workspace.savedHomes()).catch(
      (err: Error) => err,
    );
    await new Promise((r) => setTimeout(r, 5));
    await h.workspace.destroy();
    for (const table of ['homes', 'home_deletes', 'shared_homes', 'events', 'chats']) h.sql.exec(`DROP TABLE ${table}`);
    end();
    const answer = (await asked) as { message: string };
    assert.equal(answer.message, 'This workspace is being deleted.');
    assert.deepEqual(
      h.logs.filter((line) => line.includes('no such table')),
      [],
    );
  }
});

test('the sandbox stopped by itself and the storage of the object fails: the session that misses the turn is not used again', async () => {
  const h = harness();
  const exec = h.sql.exec.bind(h.sql);
  let fails = false;
  h.sql.exec = (query, ...values) => {
    if (fails && query.startsWith('DELETE FROM carry')) {
      fails = false;
      throw new Error('SQLITE_FULL');
    }
    return exec(query, ...values);
  };
  const seen: string[][] = [];
  h.container.programs = [
    says('sess-1', seen),
    async (ctx) => {
      const code = await says('sess-1', seen)(ctx);
      fails = true;
      h.container.running = false;
      return code;
    },
    says('sess-2', seen),
  ];
  for (const text of ['One', 'Two', 'Three']) await turn(h, 'chat-1', text);
  assert.equal(fails, false);
  assert.ok(seen[1]!.includes('--resume') && !seen[2]!.includes('--resume'));
});
