// A workspace with two sandboxes: its chats in the object's own container, its jobs in the container of another
// object, so that a chat never waits for a job. Both share the workspace's caps, keys and brain; neither acts for the other.

import './long-timers.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SandboxHold } from '../src/ports.ts';
import { claudeLines, type FakeContainer, fakeSql, harness, type Program, runAddresses, toolCall, WS } from './fakes.ts';

const SCHEMA = { type: 'object', properties: { said: { type: 'string' } }, required: ['said'], additionalProperties: false };
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

/** A CLI that answers when the test lets it. */
function waits(session: string, text: string, structured?: unknown) {
  let go!: () => void;
  const gate = new Promise<void>((resolve) => (go = resolve));
  const program: Program = async ({ out, killed }) => {
    const code = await Promise.race([gate.then(() => 0), killed]);
    if (code === 0) for (const line of claudeLines(session, text, structured)) out(line);
    return code;
  };
  return { program, go: () => go() };
}
const cliOf = (container: FakeContainer) => container.execs.filter((e) => e.argv[0] === 'claude').at(-1)!;
const tokenOf = (container: FakeContainer) => runAddresses(cliOf(container)).zernio.split('/')[4]!;
const kindOf = (scope: Awaited<ReturnType<ReturnType<typeof harness>['workspace']['scopeOf']>>) =>
  typeof scope === 'string' ? scope : scope?.kind;

test('a chat answers while a job runs, each in its own sandbox; the job goes on and gives its answer', async () => {
  const running: number[] = [];
  const h = harness({
    apart: true,
    limiter: {
      allow: async (_ws, _kind, n) => (running.push(n?.running ?? -1), { ok: true }),
      beforeRun: async (_ws, _kind, n) => (running.push(n?.running ?? -1), { ok: true, deadline: { ms: 60_000, message: 'stop' } }),
    },
  });
  const job = waits('sess-j', '', { said: 'checked' });
  h.jobContainer.programs = [job.program];
  h.container.programs = [async ({ out }) => (claudeLines('sess-1', 'Hello').forEach(out), 0)];
  const answer = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  assert.equal(h.backups.calls.length, 0, 'a job opens no way to the saved sessions');
  assert.equal(await h.send('chat-1', 'Hi'), null, 'not busy');
  await tick();
  assert.deepEqual(h.socket.turns(), ['running', 'done']);
  assert.equal(h.jobContainer.running, true, 'the job still runs');
  assert.deepEqual(h.container.destroyed, ['the chat ended']);
  job.go();
  assert.deepEqual(await answer, { status: 'done', result: { said: 'checked' } });
  await h.settle();
  assert.deepEqual(h.jobContainer.destroyed, ['the job ended']);
  assert.deepEqual(running, [0, 0, 1, 1], 'the limiter knows how many sandboxes run beside the new one');
  // The job's sandbox: the brain, the closed network, and no way to the saved sessions or to Madison's tools of a chat.
  assert.deepEqual(h.jobMounts.mounts, [WS]);
  const reached = h.jobContainer.interceptsAtCli[0]!;
  assert.ok(reached.includes('all-http *') && reached.includes('https *'));
  assert.ok(!reached.some((i) => /backup|tools\./.test(i)), reached.join(', '));
  assert.ok(h.container.interceptsAtCli[0]!.some((i) => /backup/.test(i)));
  assert.deepEqual(h.backups.calls.filter((c) => c.startsWith('backup')).length, 1, "only the chat's HOME is saved");
});

test('two jobs, or two chats, still take turns', async () => {
  const h = harness({ apart: true });
  const [job, chat] = [waits('sess-j', '', { said: 'x' }), waits('sess-1', 'Hello')];
  h.jobContainer.programs = [job.program];
  h.container.programs = [chat.program];
  const answer = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await h.send('chat-1', 'Hi');
  await tick();
  assert.deepEqual(await h.workspace.runJob('job-2', 'Check', SCHEMA), {
    status: 'busy',
    error: 'Another run of this workspace is going.',
  });
  h.container.programs.push(async ({ out }) => (claudeLines('sess-2', 'Me too').forEach((line) => out(line)), 0));
  assert.equal(await h.send('chat-2', 'Hi'), null);
  await tick();
  assert.equal(h.container.starts.length, 1);
  job.go();
  chat.go();
  await answer;
  await h.settle();
  assert.equal(h.container.starts.length, 2);
});

test('the address of one run never acts for the other', async () => {
  const h = harness({ apart: true });
  const [job, chat] = [waits('sess-j', '', { said: 'x' }), waits('sess-1', 'Hello')];
  h.jobContainer.programs = [job.program];
  h.container.programs = [chat.program];
  const answer = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await h.send('chat-1', 'Hi');
  await tick();
  const [ofJob, ofChat] = [tokenOf(h.jobContainer), tokenOf(h.container)];
  assert.notEqual(ofJob, ofChat);
  assert.equal(kindOf(await h.workspace.scopeOf(ofJob)), 'job');
  assert.equal(kindOf(await h.workspace.scopeOf(ofChat)), 'chat');
  // What only a chat has is refused for the job's address, also while a chat runs beside it.
  const call = { toolName: 'x', input: {}, message: 'm' };
  assert.equal((await h.workspace.hold(ofJob, call)).held, false);
  assert.equal(await h.workspace.useApproval(ofJob, 'x', {}), false);
  assert.equal((await h.workspace.webFetch(ofJob)).ok, false);
  assert.equal(await h.workspace.noteStagedChange(ofJob, 'a'.repeat(24)), false);
  assert.equal(h.socket.cards().length, 0);
  // A write that a job may not make is refused through the hook too, from the job's own sandbox.
  const { zernio } = runAddresses(cliOf(h.jobContainer));
  const headers = { 'content-type': 'application/json' };
  const res = await h.jobContainer.request(zernio, { method: 'POST', body: toolCall('ads_update_campaign', { id: 'c1' }), headers });
  const { result, error } = (await res.json()) as { result?: { isError?: boolean }; error?: unknown };
  assert.ok(error !== undefined || result?.isError === true);
  assert.ok(!h.upstream.got.some((g) => g.body.includes('ads_update_campaign')));
  // Each address ends with its own run.
  chat.go();
  await tick();
  assert.equal(await h.workspace.scopeOf(ofChat), null);
  assert.equal(kindOf(await h.workspace.scopeOf(ofJob)), 'job');
  job.go();
  await answer;
  await h.settle();
  assert.equal(await h.workspace.scopeOf(ofJob), null);
});

test('while a job runs, a call of a chat opens its Allow card after the words before it; the job goes on and shows nothing', async () => {
  const h = harness({ apart: true, deps: { textFirstMs: 20 } });
  let finish = () => {};
  const reads: Program = async ({ out, killed }) => {
    const ends = await Promise.race([new Promise<number>((resolve) => (finish = () => resolve(0))), killed]);
    const content = [{ type: 'tool_use', id: 'j', name: 'Read', input: { file_path: 'of-the-job.md' } }];
    out(JSON.stringify({ type: 'assistant', message: { content } }));
    out(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'j', content: 'ok' }] } }));
    for (const line of claudeLines('sess-j', 'The job speaks.', { said: 'checked' })) out(line);
    return ends;
  };
  h.jobContainer.programs = [reads];
  h.container.programs = [
    async ({ out, killed }) => {
      const held = h.workspace.hold(tokenOf(h.container), { toolName: 'mcp__zernio__posts_create', input: {}, message: 'Allow?' });
      out(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'I make the post.' }] } }));
      assert.equal((await held).held, true);
      return killed;
    },
  ];
  const answer = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  assert.equal(await h.send('chat-1', 'Post it'), null);
  // The two runs, side by side, each go on: the card stops the CLI of the chat only.
  for (let i = 0; i < 20 && h.container.destroyed.length === 0; i++) await tick();
  assert.deepEqual(h.container.destroyed, ['a card waits']);
  assert.deepEqual([h.jobContainer.running, h.jobContainer.signals], [true, []]);
  const order = h.socket.sent.map(({ type }) => type).filter((type) => type === 'assistant.message' || type === 'request.opened');
  assert.deepEqual(order, ['assistant.message', 'request.opened']);
  finish();
  assert.deepEqual(await answer, { status: 'done', result: { said: 'checked' } });
  await h.settle();
  assert.deepEqual(h.socket.texts(), ['user: Post it', 'assistant: I make the post.']);
  assert.equal(h.socket.of('assistant.message').length, 1, 'no step of the job is in the chat');
});

test('Stop in a chat stops that chat only', async () => {
  const h = harness({ apart: true });
  const [job, chat] = [waits('sess-j', '', { said: 'x' }), waits('sess-1', 'never')];
  h.jobContainer.programs = [job.program];
  h.container.programs = [chat.program];
  const answer = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await h.send('chat-1', 'Hi');
  await tick();
  h.workspace.interruptChat('chat-1');
  await tick();
  assert.equal(h.socket.turns().at(-1), 'interrupted');
  assert.deepEqual(h.jobContainer.signals, []);
  job.go();
  assert.equal((await answer).status, 'done');
  await h.settle();
});

test('a restart stops both sandboxes, and counts the time and gives back the hold of each', async () => {
  const sql = fakeSql();
  const used: [number, number | undefined][] = [];
  let at = 0;
  const limiter = {
    allow: async () => ({ ok: true as const }),
    beforeRun: async () => ({ ok: true as const, deadline: { ms: 60_000, message: 'stop' }, held: { seconds: 60, at: ++at } }),
    used: async (_ws: string, seconds: number, held?: SandboxHold) => void used.push([seconds, held?.at]),
  };
  const first = harness({ deps: { sql }, limiter, apart: true });
  first.jobContainer.programs = [waits('sess-j', '').program];
  first.container.programs = [waits('sess-1', '').program];
  void first.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  first.clock.now += 5_000;
  await first.send('chat-1', 'Hi');
  await tick();
  const clock = { now: first.clock.now + 10_000 };
  const second = harness({ deps: { sql, container: first.container, now: () => clock.now }, limiter, apart: first.jobContainer });
  assert.equal(second.workspace.restarting, true);
  assert.equal(await second.workspace.settled('job'), true);
  await second.settle();
  assert.deepEqual([first.container.running, first.jobContainer.running], [false, false]);
  assert.deepEqual(
    used.sort((a, b) => a[0] - b[0]),
    [
      [10, 2],
      [15, 1],
    ],
  );
  assert.deepEqual(await second.workspace.runJob('job-1', 'Check', SCHEMA), {
    status: 'failed',
    error: 'The run of this job was cut off (the workspace restarted).',
    cutModel: { provider: 'claude', model: null },
  });
});

test('the way back: with the switch off a job runs in the shared container again, and a job sandbox left running is stopped', async () => {
  const sql = fakeSql();
  const used: number[] = [];
  const limiter = { allow: async () => ({ ok: true as const }), used: async (_ws: string, seconds: number) => void used.push(seconds) };
  const first = harness({ deps: { sql }, limiter, apart: true });
  first.jobContainer.programs = [waits('sess-j', '').program];
  void first.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  // The deploy with the switch off restarts the object while a job runs apart.
  const clock = { now: first.clock.now + 20_000 };
  const randomUUID = () => crypto.randomUUID();
  const back = harness({ deps: { sql, jobsApart: false, now: () => clock.now, randomUUID }, limiter, apart: first.jobContainer });
  const chat = waits('sess-1', 'Hello');
  back.container.programs = [chat.program, async ({ out }) => (claudeLines('sess-j', '', { said: 'shared' }).forEach(out), 0)];
  await back.send('chat-1', 'Hi');
  await tick();
  assert.equal(first.jobContainer.running, false);
  assert.deepEqual(used, [20]);
  assert.equal((await back.workspace.runJob('job-2', 'Check', SCHEMA)).status, 'busy', 'one run at a time, as before');
  chat.go();
  await tick();
  assert.deepEqual(await back.workspace.runJob('job-2', 'Check', SCHEMA), { status: 'done', result: { said: 'shared' } });
  await back.settle();
  assert.equal(back.container.starts.length, 2);
  assert.equal(first.jobContainer.starts.length, 1, 'no new sandbox apart');
});

test('a job that finds no room beside the runs of now is asked for again, and leaves no row', async () => {
  let room = false;
  const h = harness({
    apart: true,
    limiter: {
      allow: async () => ({ ok: true }),
      beforeRun: async () =>
        room
          ? { ok: true, deadline: { ms: 60_000, message: 'stop' } }
          : { ok: false, message: 'Others hold the rest of the day.', busy: true },
    },
  });
  h.jobContainer.programs = [async ({ out }) => (claudeLines('sess-j', '', { said: 'later' }).forEach(out), 0)];
  assert.deepEqual(await h.workspace.runJob('job-1', 'Check', SCHEMA), { status: 'busy', error: 'Others hold the rest of the day.' });
  assert.equal(h.jobContainer.starts.length, 0);
  room = true;
  assert.deepEqual(await h.workspace.runJob('job-1', 'Check', SCHEMA), { status: 'done', result: { said: 'later' } });
});

test("a fault of the job's sandbox is the job's: the chat beside it goes on", async () => {
  const h = harness({ apart: true });
  const chat = waits('sess-1', 'Hello');
  h.container.programs = [chat.program];
  await h.send('chat-1', 'Hi');
  await tick();
  h.jobContainer.start = () => {
    throw new Error('no capacity');
  };
  const answer = await h.workspace.runJob('job-1', 'Check', SCHEMA);
  assert.equal(answer.status, 'not-started');
  chat.go();
  await h.settle();
  assert.deepEqual(h.socket.turns(), ['running', 'done']);
});

/** Answers a card of the chat whose program asked for one, and gives the harness with a job that runs. */
const ASKS: Program = async ({ exec, out, request, killed }) => {
  out(claudeLines('sess-1', '')[0]!);
  const headers = { 'content-type': 'application/json' };
  await request(runAddresses(exec).zernio, {
    method: 'POST',
    body: toolCall('account_groups_create_account_group', { name: 'A' }),
    headers,
  });
  return killed;
};

test('a chat that goes on from its card waits while a job holds the rest of the day, and goes on by itself when the job ends', async () => {
  let room = true;
  let asked = 0;
  const h = harness({
    apart: true,
    limiter: {
      allow: async () => ({ ok: true }),
      beforeRun: async (_ws, kind) => {
        if (kind === 'turn') asked++;
        return kind === 'job' || room
          ? { ok: true, deadline: { ms: 60_000, message: 'stop' } }
          : { ok: false, message: 'Others hold the rest of the day.', busy: true };
      },
    },
  });
  const job = waits('sess-j', '', { said: 'x' });
  h.jobContainer.programs = [job.program];
  h.container.programs = [ASKS, async ({ out }) => (claudeLines('sess-1', 'Done').forEach((line) => out(line)), 0)];
  await h.send('chat-1', 'Make a group');
  await h.settle();
  const answer = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  room = false;
  h.answer(h.socket.cards()[0]!.id, true, undefined, 'user-1');
  await tick();
  assert.equal(
    h.socket.of('session.status').at(-1)!.payload && (h.socket.of('session.status').at(-1)!.payload as { status: string }).status,
    'queued',
  );
  assert.ok(!h.socket.texts().some((line) => line.startsWith('notice')), 'no error, no words to act on');
  // The watch of the job comes by, and does not try again each time.
  for (let i = 0; i < 3; i++) await h.workspace.alarm();
  assert.equal(asked, 2);
  room = true;
  job.go();
  await answer;
  await h.settle();
  assert.equal(asked, 3);
  assert.deepEqual(h.socket.turns().at(-1), 'done');
  assert.ok(h.socket.texts().includes('assistant: Done'));
});

for (const [what, hang] of [
  ['a set-up command', (c: FakeContainer) => void (c.helper = () => ({ code: 0, never: true }))],
  ['the start', (c: FakeContainer) => void (c.setInactivityTimeout = () => new Promise(() => {}))],
] as const)
  test(`${what} of the job's sandbox that hangs ends the job at a deadline: the hold goes back, and the next job runs`, async () => {
    const used: (number | undefined)[] = [];
    const h = harness({
      apart: true,
      deps: { setUpMs: 30, stopMs: 30 },
      limiter: {
        allow: async () => ({ ok: true }),
        beforeRun: async () => ({ ok: true, deadline: { ms: 60_000, message: 'stop' }, held: { seconds: 60, at: 1 } }),
        used: async (_ws, _seconds, held) => void used.push(held?.seconds),
      },
    });
    const { helper, setInactivityTimeout } = h.jobContainer;
    hang(h.jobContainer);
    const answer = await h.workspace.runJob('job-1', 'Check', SCHEMA);
    assert.equal(answer.status, 'not-started');
    assert.deepEqual(used, [60]);
    assert.equal(h.jobContainer.running, false);
    h.jobContainer.helper = helper;
    h.jobContainer.setInactivityTimeout = setInactivityTimeout;
    h.jobContainer.programs = [async ({ out }) => (claudeLines('sess-j', '', { said: 'now' }).forEach((line) => out(line)), 0)];
    assert.deepEqual(await h.workspace.runJob('job-1', 'Check', SCHEMA), { status: 'done', result: { said: 'now' } });
  });

test('a stop that hangs ends at a deadline, and the next job stops the old sandbox first', async () => {
  const h = harness({ apart: true, deps: { stopMs: 30 } });
  const destroy = h.jobContainer.destroy.bind(h.jobContainer);
  h.jobContainer.programs = [async ({ out }) => (claudeLines('sess-j', '', { said: 'x' }).forEach((line) => out(line)), 0)];
  h.jobContainer.destroy = () => new Promise(() => {});
  assert.equal((await h.workspace.runJob('job-1', 'Check', SCHEMA)).status, 'done');
  h.jobContainer.destroy = destroy;
  assert.equal((await h.workspace.runJob('job-2', 'Check', SCHEMA)).status, 'done');
  assert.deepEqual(h.jobContainer.destroyed, ['left running', 'the job ended']);
});

for (const jobsApart of [true, false])
  test(`after a restart a job's sandbox that hangs holds up no chat (jobs ${jobsApart ? 'apart' : 'shared'})`, async () => {
    const sql = fakeSql();
    const first = harness({ deps: { sql }, apart: true });
    first.jobContainer.programs = [waits('sess-j', '').program];
    void first.workspace.runJob('job-1', 'Check', SCHEMA);
    await tick();
    first.jobContainer.destroy = () => new Promise(() => {});
    const randomUUID = () => crypto.randomUUID();
    const back = harness({ deps: { sql, jobsApart, randomUUID, settleMs: 5_000, stopMs: 5_000 }, apart: first.jobContainer });
    back.container.programs = [async ({ out }) => (claudeLines('sess-1', 'Hello').forEach((line) => out(line)), 0)];
    const from = Date.now();
    assert.equal(await back.send('chat-1', 'Hi'), null);
    await tick();
    assert.deepEqual(back.socket.turns(), ['running', 'done']);
    assert.ok(Date.now() - from < 1_000, 'no wait for the other sandbox');
  });

test('a refusal for what a cut-off job still holds is asked again once its sandbox is settled', async () => {
  const sql = fakeSql();
  const first = harness({ deps: { sql }, apart: true });
  first.jobContainer.programs = [waits('sess-j', '').program];
  void first.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  const destroy = first.jobContainer.destroy.bind(first.jobContainer);
  first.jobContainer.destroy = async (reason) => (await tick(), destroy(reason));
  let settled = false;
  const answers: boolean[] = [];
  const limiter = {
    allow: async () => {
      answers.push(settled);
      return settled ? { ok: true as const } : { ok: false as const, message: 'Limit reached, try again tomorrow' };
    },
    used: async () => void (settled = true),
  };
  const randomUUID = () => crypto.randomUUID();
  const back = harness({ deps: { sql, randomUUID }, limiter, apart: first.jobContainer });
  back.container.programs = [async ({ out }) => (claudeLines('sess-1', 'Hello').forEach((line) => out(line)), 0)];
  assert.equal(await back.send('chat-1', 'Hi'), null);
  assert.deepEqual(answers, [false, true]);
  await back.settle();
});

test('each run has its own share of requests: a job that sends too many takes nothing from the chat', async () => {
  const h = harness({ apart: true });
  const [job, chat] = [waits('sess-j', '', { said: 'x' }), waits('sess-1', 'Hello')];
  h.jobContainer.programs = [job.program];
  h.container.programs = [chat.program];
  const answer = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await h.send('chat-1', 'Hi');
  await tick();
  const [ofJob, ofChat] = [tokenOf(h.jobContainer), tokenOf(h.container)];
  let last: unknown;
  for (let i = 0; i < 300 && last !== 'too many'; i++) last = await h.workspace.scopeOf(ofJob);
  assert.equal(last, 'too many');
  assert.equal(kindOf(await h.workspace.scopeOf(ofChat)), 'chat');
  job.go();
  chat.go();
  await answer;
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'done');
});

test('a workspace that is suspended stops both runs', async () => {
  let suspended = false;
  const h = harness({
    apart: true,
    deps: { stillActiveMs: 5 },
    limiter: {
      allow: async () => ({ ok: true }),
      mayGoOn: async () => (suspended ? { ok: false, message: 'This workspace is suspended.' } : { ok: true }),
    },
  });
  h.jobContainer.programs = [waits('sess-j', '').program];
  h.container.programs = [waits('sess-1', '').program];
  const answer = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await h.send('chat-1', 'Hi');
  await tick();
  suspended = true;
  assert.notEqual((await answer).status, 'done');
  await h.settle();
  assert.deepEqual([h.container.running, h.jobContainer.running], [false, false]);
  assert.notEqual(h.socket.turns().at(-1), 'done');
});

test('a job that hangs past its latest end is found by the alarm too', async () => {
  const h = harness({ apart: true, deps: { setUpMs: 2 ** 30 } });
  h.jobContainer.helper = () => ({ code: 0, never: true });
  void h.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  await h.workspace.alarm();
  assert.deepEqual(h.restarts, []);
  h.clock.now += 3 * 60 * 60_000;
  await h.workspace.alarm();
  assert.deepEqual(h.restarts, ['a run hangs']);
});

test('a CLI that starts after its deadline has no address: nothing acts for a turn that is over', async () => {
  const h = harness({ deps: { startCliMs: 20 } });
  // The chat has a session, so its HOME is saved also after a turn whose CLI did not start in time.
  h.container.programs = [async ({ out }) => (claudeLines('sess-1', 'One').forEach((line) => out(line)), 0)];
  await h.send('chat-1', 'Hello');
  await h.settle();
  const exec = h.container.exec.bind(h.container);
  let argv: string[] = [];
  h.container.exec = (command, options) => {
    if (command[0] !== 'claude') return exec(command, options);
    argv = command;
    return new Promise(() => {});
  };
  let during: unknown = 'not asked';
  const backup = h.backups.backup.bind(h.backups);
  const seen: string[] = [];
  h.backups.backup = async (options) => {
    const token = /\/t\/([0-9a-f]{64})/.exec(JSON.stringify(argv))![1]!;
    during = await h.workspace.scopeOf(token);
    seen.push(String((await h.workspace.hold(token, { toolName: 'x', input: {}, message: 'm' })).held));
    return backup(options);
  };
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.equal(during, null);
  assert.deepEqual(seen, ['false']);
  assert.equal(h.socket.cards().length, 0);
});

test('a stop that fails is tried again by the alarm; its time and its hold count until it works, also over a restart', async () => {
  const sql = fakeSql();
  const used: [number, number | undefined][] = [];
  const limiter = {
    allow: async () => ({ ok: true as const }),
    beforeRun: async () => ({ ok: true as const, deadline: { ms: 60_000, message: 'stop' }, held: { seconds: 60, at: 1 } }),
    used: async (_ws: string, seconds: number, held?: { seconds: number }) => void used.push([seconds, held?.seconds]),
  };
  const h = harness({ apart: true, deps: { sql, stopMs: 10 }, limiter });
  const destroy = h.jobContainer.destroy.bind(h.jobContainer);
  h.jobContainer.programs = [async ({ out }) => (claudeLines('sess-j', '', { said: 'x' }).forEach((line) => out(line)), 0)];
  h.jobContainer.destroy = async () => {
    throw new Error('no answer');
  };
  assert.equal((await h.workspace.runJob('job-1', 'Check', SCHEMA)).status, 'done');
  await tick();
  assert.deepEqual(used, [], 'it may still run');
  assert.equal(h.workspace.restarting, true);
  assert.equal(h.alarms.at(-1)! - h.clock.now, 30_000);
  // No job goes in it, and a chat has its own.
  assert.equal((await h.workspace.runJob('job-2', 'Check', SCHEMA)).status, 'busy');
  // The object restarts, and the stop fails again.
  const clock = { now: h.clock.now + 60_000 };
  const back = harness({
    deps: { sql, stopMs: 10, now: () => clock.now, randomUUID: () => crypto.randomUUID() },
    limiter,
    apart: h.jobContainer,
  });
  await tick();
  assert.equal(back.workspace.restarting, true);
  assert.equal(back.alarms.at(-1)! - clock.now, 30_000);
  h.jobContainer.destroy = destroy;
  clock.now += 30_000;
  await back.workspace.alarm();
  await tick();
  assert.equal(h.jobContainer.running, false);
  assert.deepEqual(used, [[90, 60]], 'once, with all of its time');
  assert.equal(back.workspace.restarting, false);
});

test('a chat waits with its card when its own sandbox is not stopped yet, and goes on once it is', async () => {
  const h = harness({ deps: { stopMs: 10 } });
  const destroy = h.container.destroy.bind(h.container);
  h.container.programs = [ASKS, async ({ out }) => (claudeLines('sess-1', 'Done').forEach((line) => out(line)), 0)];
  h.container.destroy = async () => {
    throw new Error('no answer');
  };
  await h.send('chat-1', 'Make a group');
  await tick();
  h.answer(h.socket.cards()[0]!.id, true, undefined, 'user-1');
  await tick();
  assert.match((await h.send('chat-2', 'Hi')) ?? '', /restarting/);
  await h.workspace.alarm();
  await tick();
  assert.ok(!h.socket.texts().some((line) => line.startsWith('notice')));
  h.container.destroy = destroy;
  await h.workspace.alarm();
  await tick();
  assert.equal(h.alarms.at(-1)! - h.clock.now <= 30_000, true);
  await h.workspace.alarm();
  await h.settle();
  assert.ok(h.socket.texts().includes('assistant: Done'));
});

test('an answered card goes on by itself also when the job ended while the limiter still refused for it', async () => {
  let refuse = false;
  let release!: () => void;
  const h = harness({
    apart: true,
    limiter: {
      allow: async () => ({ ok: true }),
      beforeRun: async (_ws, kind) => {
        if (kind === 'turn' && refuse) {
          await new Promise<void>((resolve) => (release = resolve));
          return { ok: false, message: 'Limit reached (1 agent sandbox at a time).', busy: true };
        }
        return { ok: true, deadline: { ms: 60_000, message: 'stop' } };
      },
    },
  });
  const job = waits('sess-j', '', { said: 'x' });
  h.jobContainer.programs = [job.program];
  h.container.programs = [ASKS, async ({ out }) => (claudeLines('sess-1', 'Done').forEach((line) => out(line)), 0)];
  await h.send('chat-1', 'Make a group');
  await h.settle();
  const answer = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  refuse = true;
  h.answer(h.socket.cards()[0]!.id, true, undefined, 'user-1');
  await tick();
  job.go();
  await answer;
  refuse = false;
  release();
  await h.settle();
  assert.ok(!h.socket.texts().some((line) => line.startsWith('notice')), 'no words to act on');
  await h.workspace.alarm();
  await h.settle();
  assert.ok(h.socket.texts().includes('assistant: Done'));
});

test('each run has its own reads of the brain: a job that reads too much takes none from the chat, and only its own run is told', async () => {
  const h = harness({ apart: true, deps: { brainReadsPerRun: 300, brainReadsPerDay: 10_000 } });
  const [job, chat] = [waits('sess-j', '', { said: 'x' }), waits('sess-1', 'Hello')];
  h.jobContainer.programs = [job.program];
  h.container.programs = [chat.program];
  assert.equal(h.workspace.takeBrainReads(200, 'job'), 0, 'no job runs');
  const answer = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  assert.equal(h.workspace.takeBrainReads(200, 'own'), 0, 'a job is no run of the other sandbox');
  await h.send('chat-1', 'Hi');
  await tick();
  assert.deepEqual(
    [200, 200, 200].map((units) => h.workspace.takeBrainReads(units, 'job')),
    [200, 100, 0],
  );
  assert.equal(h.workspace.takeBrainReads(200, 'own'), 200);
  job.go();
  chat.go();
  await answer;
  await h.settle();
  assert.ok(!h.socket.texts().some((line) => line.startsWith('notice')));
});

test('a set-up that takes too long, while HOME comes back, leaves the saved HOME and the sessions as they are', async () => {
  const h = harness({ deps: { setUpMs: 30 } });
  h.container.programs = [async ({ out }) => (claudeLines('sess-1', 'One').forEach((line) => out(line)), 0)];
  await h.send('chat-1', 'Hi');
  await h.settle();
  const saved = h.sql.exec('SELECT * FROM homes').toArray();
  assert.equal(saved[0]!.session, 'sess-1');
  // The stop of the sandbox breaks the copy that still goes.
  const destroy = h.container.destroy.bind(h.container);
  let broken!: (err: Error) => void;
  h.backups.restore = () => new Promise((_, reject) => (broken = reject));
  h.container.destroy = async (reason) => {
    await destroy(reason);
    broken?.(new Error('the stream was cut'));
  };
  await h.send('chat-1', 'And now?');
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'error');
  assert.deepEqual(h.sql.exec('SELECT * FROM homes').toArray(), saved);
});

test('a message to a chat that did not go on from its card yet takes the answer with it, and nothing runs after it', async () => {
  const h = harness({ deps: { stopMs: 10 } });
  const destroy = h.container.destroy.bind(h.container);
  h.container.programs = [ASKS, async ({ out }) => (claudeLines('sess-1', 'As you say').forEach((line) => out(line)), 0)];
  h.container.destroy = async () => {
    throw new Error('no answer');
  };
  await h.send('chat-1', 'Make a group');
  await tick();
  h.answer(h.socket.cards()[0]!.id, true, undefined, 'user-1');
  await tick();
  await h.workspace.alarm();
  await tick();
  assert.deepEqual(h.socket.turns(), ['running', 'parked'], 'no run starts while its sandbox is not stopped');
  h.container.destroy = destroy;
  assert.equal(await h.send('chat-1', 'No, forget it'), null);
  await h.settle();
  for (let i = 0; i < 3; i++) {
    await h.workspace.alarm();
    await h.settle();
  }
  const prompts = h.container.execs.filter((e) => e.argv[0] === 'claude').map((e) => e.stdin);
  assert.equal(prompts.length, 2, 'the message, and no run of the card after it');
  assert.match(prompts[1]!, /the message below is newer than the answer above[\s\S]*No, forget it/);
});

test('a job sandbox that cannot be stopped keeps no answered chat waiting: the alarm asks the limiter again', async () => {
  let asked = 0;
  let room = true;
  const h = harness({
    apart: true,
    deps: { stopMs: 10 },
    limiter: {
      allow: async () => ({ ok: true }),
      beforeRun: async (_ws, kind) => {
        if (kind === 'turn') asked++;
        return kind === 'job' || room
          ? { ok: true, deadline: { ms: 60_000, message: 'stop' } }
          : { ok: false, message: 'Others hold the rest of the day.', busy: true };
      },
    },
  });
  const job = waits('sess-j', '', { said: 'x' });
  h.jobContainer.programs = [job.program];
  h.jobContainer.destroy = async () => {
    throw new Error('no answer');
  };
  h.container.programs = [ASKS, async ({ out }) => (claudeLines('sess-1', 'Done').forEach((line) => out(line)), 0)];
  await h.send('chat-1', 'Make a group');
  await h.settle();
  const answer = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  room = false;
  h.answer(h.socket.cards()[0]!.id, true, undefined, 'user-1');
  await tick();
  job.go();
  await answer;
  await tick();
  assert.equal(h.workspace.restarting, true, 'the job sandbox is not stopped');
  const before = asked;
  await h.workspace.alarm();
  await tick();
  assert.equal(asked, before + 1);
  assert.equal(h.alarms.at(-1)! - h.clock.now, 30_000, 'and no alarm at once, and again');
  room = true;
  await h.workspace.alarm();
  await tick();
  assert.ok(h.socket.texts().includes('assistant: Done'));
});

test('a sandbox that is not stopped yet counts for the cap of sandboxes, and does not hold up a message', async () => {
  const running: (number | undefined)[] = [];
  const h = harness({
    apart: true,
    deps: { stopMs: 10, settleMs: 5_000 },
    limiter: {
      allow: async (_ws, kind, beside) => {
        if (kind === 'turn') running.push(beside?.running);
        return kind === 'job' ? { ok: true } : { ok: false, message: 'Limit reached (1 agent sandbox at a time).', busy: true };
      },
    },
  });
  h.jobContainer.programs = [async ({ out }) => (claudeLines('sess-j', '', { said: 'x' }).forEach((line) => out(line)), 0)];
  h.jobContainer.destroy = async () => {
    throw new Error('no answer');
  };
  await h.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  const from = Date.now();
  assert.equal(await h.send('chat-1', 'Hi'), null);
  assert.ok(Date.now() - from < 1_000);
  const [status] = h.socket.of('session.status');
  assert.deepEqual(status?.payload, { status: 'queued', position: 1 });
  // It is asked for again when the message is in the line: a place may have come free.
  await tick();
  assert.deepEqual(running, [1, 1]);
});

test('after a restart the alarm is set while the sandbox it left is being stopped', async () => {
  const sql = fakeSql();
  const first = harness({ deps: { sql }, apart: true });
  first.jobContainer.programs = [waits('sess-j', '').program];
  void first.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  first.jobContainer.destroy = () => new Promise(() => {});
  const back = harness({ deps: { sql, stopMs: 5_000, randomUUID: () => crypto.randomUUID() }, apart: first.jobContainer });
  await tick();
  assert.equal(back.alarms.at(-1)! - back.clock.now, 30_000);
});

test('a check of the limits that hangs ends the run, and what it holds in the end goes back once', async () => {
  const used: [number, number | undefined][] = [];
  let answer!: () => void;
  const h = harness({
    deps: { checkMs: 20 },
    limiter: {
      allow: async () => ({ ok: true }),
      beforeRun: async () => {
        await new Promise<void>((resolve) => (answer = resolve));
        return { ok: true, deadline: { ms: 60_000, message: 'stop' }, held: { seconds: 60, at: 1 } };
      },
      used: async (_ws, seconds, held) => void used.push([seconds, held?.seconds]),
    },
  });
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'error');
  assert.deepEqual([h.container.starts.length, used], [0, []]);
  answer();
  await tick();
  assert.deepEqual(used, [[0, 60]]);
});

test('a run that a card stops while its CLI starts ends: nobody waits for that CLI', async () => {
  const h = harness();
  const exec = h.container.exec.bind(h.container);
  h.container.programs = [ASKS];
  // The program runs, and asks, before the object has its process.
  h.container.exec = async (command, options) => {
    const process = await exec(command, options);
    if (command[0] === 'claude') await new Promise((resolve) => setTimeout(resolve, 30));
    return process;
  };
  await h.send('chat-1', 'Make a group');
  await h.settle();
  assert.equal(h.socket.cards().length, 1);
  assert.equal(h.container.running, false);
});

test('a sandbox that can never be stopped is tried again only until the latest end of its run: then its time counts, once', async () => {
  const used: number[] = [];
  const h = harness({
    apart: true,
    deps: { stopMs: 5 },
    limiter: { allow: async () => ({ ok: true }), used: async (_ws, seconds) => void used.push(seconds) },
  });
  h.jobContainer.programs = [async ({ out }) => (claudeLines('sess-j', '', { said: 'x' }).forEach((line) => out(line)), 0)];
  let stops = 0;
  const destroy = h.jobContainer.destroy.bind(h.jobContainer);
  h.jobContainer.destroy = async () => {
    stops++;
    throw new Error('no answer');
  };
  await h.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  assert.equal(h.workspace.restarting, true);
  const meta = (key: string) => Number(h.sql.exec('SELECT value FROM meta WHERE key = ?', key).toArray()[0]!.value);
  const most = (meta('job_sandbox_until') - meta('job_sandbox_since')) / 1000;
  for (let i = 0; i < 400 && h.workspace.restarting; i++) {
    h.clock.now += 31_000;
    await h.workspace.alarm();
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.equal(h.workspace.restarting, false);
  assert.deepEqual(used, [most]);
  const [set, tried] = [h.alarms.length, stops];
  await h.workspace.alarm();
  await tick();
  assert.deepEqual([h.alarms.length, stops], [set, tried], 'nothing keeps the object or the container awake');
  // The next job stops it first.
  h.jobContainer.destroy = destroy;
  h.jobContainer.programs = [async ({ out }) => (claudeLines('sess-k', '', { said: 'y' }).forEach((line) => out(line)), 0)];
  assert.equal((await h.workspace.runJob('job-2', 'Check', SCHEMA)).status, 'done');
});

test('while a job runs, a person can edit a message of a chat, and put a chat into plan mode in its turn', async () => {
  const h = harness({ apart: true });
  const job = waits('sess-j', '', { said: 'x' });
  h.jobContainer.programs = [job.program];
  const answer = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  const says =
    (text: string): Program =>
    async ({ out }) => (claudeLines('sess-1', text).forEach((line) => out(line)), 0);
  const plans: Program = async (ctx) => {
    h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
    return says('A plan')(ctx);
  };
  h.container.programs = [says('One'), plans];
  await h.send('chat-1', 'First');
  await tick();
  const { messageId } = h.socket.of('user.message')[0]!.payload as { messageId: string };
  assert.equal((await h.workspace.rewindChat({ chatId: 'chat-1', messageId })).ok, true);
  assert.equal(await h.send('chat-1', 'First, but better'), null);
  await tick();
  assert.deepEqual(h.socket.turns(), ['running', 'done', 'running', 'done']);
  assert.equal(h.socket.of('mode.changed').length, 1);
  job.go();
  assert.equal((await answer).status, 'done');
});

test('a message is not cut out of a chat to be edited when a cap refuses the new one; a job that goes is no such cap', async () => {
  let busy = false;
  let room = true;
  const asked: (number | undefined)[] = [];
  const h = harness({
    apart: true,
    limiter: {
      allow: async () => ({ ok: true }),
      roomForTurn: async (_ws, before) => {
        asked.push(before?.running);
        return room ? { ok: true } : { ok: false, message: 'The day is used up.', ...(busy && { busy }) };
      },
    },
  });
  h.container.programs = [async ({ out }) => (claudeLines('sess-1', 'One').forEach((line) => out(line)), 0)];
  await h.send('chat-1', 'First');
  await tick();
  const { messageId } = h.socket.of('user.message')[0]!.payload as { messageId: string };
  const job = waits('sess-j', '', { said: 'x' });
  h.jobContainer.programs = [job.program];
  const answer = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  room = false;
  assert.deepEqual(await h.workspace.rewindChat({ chatId: 'chat-1', messageId }), {
    ok: false,
    status: 429,
    message: 'The day is used up.',
  });
  assert.deepEqual(h.socket.of('session.rewound'), []);
  busy = true;
  assert.equal((await h.workspace.rewindChat({ chatId: 'chat-1', messageId })).ok, true);
  // The job's sandbox is counted each time.
  assert.deepEqual(asked, [1, 1]);
  job.go();
  await answer;
});

// ---- The delete of the workspace (destroy) ----

const until = (killed: Promise<number>) => killed;

test('the delete stops the chat and the job, each with its sandbox, and nothing is written or started after it', async () => {
  const used: number[] = [];
  const h = harness({
    apart: true,
    limiter: { allow: async () => ({ ok: true }), used: async (_ws, seconds) => void used.push(seconds) },
  });
  h.container.programs = [({ out, killed }) => (out(claudeLines('sess-1', '')[0]!), until(killed))];
  h.jobContainer.programs = [({ killed }) => until(killed)];
  const job = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await h.send('chat-1', 'Hi');
  await tick();
  assert.deepEqual([h.container.running, h.jobContainer.running], [true, true]);
  const tokens = [tokenOf(h.container), tokenOf(h.jobContainer)];
  h.clock.now += 30_000;
  const gone = h.workspace.destroy();
  for (const token of tokens) assert.equal(await h.workspace.scopeOf(token), null, 'its calls are refused at once');
  await gone;
  assert.deepEqual([h.container.running, h.jobContainer.running], [false, false]);
  assert.deepEqual(used, [30, 30], 'the time of both is counted before the delete goes on');
  assert.notEqual((await job).status, 'done');
  assert.ok(!h.backups.calls.some((call) => call.startsWith('backup')), 'no HOME is saved');

  const starts = [h.container.starts.length, h.jobContainer.starts.length];
  assert.equal((await h.workspace.runJob('job-2', 'Check', SCHEMA)).status, 'not-started');
  assert.equal(await h.send('chat-2', 'Hi'), 'This workspace is being deleted.');
  await h.workspace.alarm();
  await h.settle();
  assert.deepEqual([h.container.starts.length, h.jobContainer.starts.length], starts);
});

for (const apart of [true, undefined] as const)
  test(`a delete that comes while a turn waits to open a card, or for the CLI to start, leaves no sandbox (${apart ? 'two sandboxes' : 'one'})`, async () => {
    /** The delete, and then the storage goes, as in index.ts: a late read or write of it would throw. */
    const deleted = async (h: ReturnType<typeof harness>) => {
      const starts = h.container.starts.length;
      await h.workspace.destroy();
      assert.equal(h.container.running, false);
      const tables = h.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").toArray();
      for (const { name } of tables) h.sql.exec(`DROP TABLE "${name}"`);
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.deepEqual([h.container.running, h.container.starts.length], [false, starts]);
      assert.deepEqual(h.socket.cards(), []);
    };

    const card = harness({ apart, deps: { textFirstMs: 40 } });
    let held!: ReturnType<typeof card.workspace.hold>;
    card.container.programs = [
      ({ killed }) => {
        held = card.workspace.hold(tokenOf(card.container), { toolName: 'mcp__zernio__posts_create', input: {}, message: 'Allow?' });
        return until(killed);
      },
    ];
    await card.send('chat-1', 'Post it');
    await tick();
    assert.equal(card.container.running, true);
    await deleted(card);
    assert.equal((await held).held, false);

    const note = harness({ apart, deps: { startCliMs: 40 } });
    let asked = false;
    note.container.helper = (argv) =>
      argv.some((arg) => arg.includes('for path; do')) ? ((asked = true), { code: 0, never: true }) : undefined;
    await note.send('chat-1', 'Do /weekly-numbers');
    await tick();
    assert.deepEqual([asked, note.container.running], [true, true], 'the turn waits for the files that the message names');
    await deleted(note);
    assert.equal(cliOf(note.container), undefined, 'the CLI never started');
  });

// `shared` is JOB_SANDBOX=shared, the way back: the second sandbox is known, and no job goes there. `none`: an object without one.
for (const setting of ['own', 'shared', 'none'] as const)
  test(`the delete stops the job that runs, and a new one does not start (job sandbox: ${setting})`, async () => {
    const h = harness({ apart: setting === 'none' ? undefined : true, deps: { jobsApart: setting !== 'shared' } });
    const container = setting === 'own' ? h.jobContainer : h.container;
    container.programs = [({ killed }) => until(killed)];
    // A job that ran apart before the switch back.
    if (setting === 'shared') h.jobContainer.running = true;
    const job = h.workspace.runJob('job-1', 'Check', SCHEMA);
    await tick();
    assert.equal(container.running, true);
    await h.workspace.destroy();
    assert.notEqual((await job).status, 'done');
    assert.equal((await h.workspace.runJob('job-2', 'Check', SCHEMA)).status, 'not-started');
    await h.workspace.alarm();
    await h.settle();
    assert.deepEqual([h.container.running, h.jobContainer.running], [false, false]);
    assert.equal(h.container.starts.length + h.jobContainer.starts.length, 1);
  });

test('the delete waits for the end of the chat also when a job started after it', async () => {
  let write!: () => void;
  const writing = new Promise<void>((resolve) => (write = resolve));
  const h = harness({ apart: true });
  h.container.programs = [({ out }) => (claudeLines('sess-1', 'Hello').forEach(out), Promise.resolve(0))];
  h.jobContainer.programs = [({ killed }) => until(killed)];
  const backup = h.backups.backup.bind(h.backups);
  h.backups.backup = async (...args) => (await writing, backup(...args));
  await h.send('chat-1', 'Hi');
  await tick();
  const job = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  let ended = false;
  const gone = h.workspace.destroy().then(() => (ended = true));
  await tick();
  await job;
  await tick();
  assert.equal(ended, false, "the chat's HOME is still being written");
  write();
  await gone;
  await h.settle();
});

for (const jobsApart of [true, false])
  test(`the delete stops the sandbox of a job that an earlier life of the object started, and none starts again (jobs now ${jobsApart ? 'apart' : 'shared'})`, async () => {
    const sql = fakeSql();
    const before = harness({ apart: true, deps: { sql } });
    before.jobContainer.programs = [({ killed }) => until(killed)];
    void before.workspace.runJob('job-1', 'Check', SCHEMA);
    await tick();
    assert.equal(before.jobContainer.running, true);
    const after = harness({ apart: before.jobContainer, deps: { sql, jobsApart } });
    await after.workspace.destroy();
    assert.equal(before.jobContainer.running, false);
    assert.equal((await after.workspace.runJob('job-2', 'Check', SCHEMA)).status, 'not-started');
    assert.deepEqual([before.jobContainer.starts.length, after.container.starts.length], [1, 0]);
    await before.settle();
  });

test('the delete stops a job sandbox that this object knows nothing of', async () => {
  const h = harness({ apart: true });
  h.jobContainer.running = true;
  await h.workspace.destroy();
  assert.equal(h.jobContainer.running, false);
});

test('a job sandbox that cannot be stopped makes the delete fail, and the next try ends it', async () => {
  const h = harness({ apart: true });
  h.jobContainer.programs = [({ killed }) => until(killed)];
  const job = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await tick();
  const destroy = h.jobContainer.destroy.bind(h.jobContainer);
  h.jobContainer.destroy = async () => {
    throw new Error('no answer');
  };
  await assert.rejects(h.workspace.destroy(), /no answer/);
  assert.equal(h.jobContainer.running, true);
  assert.deepEqual(h.restarts, ['the delete hangs']);
  h.jobContainer.destroy = destroy;
  await h.workspace.destroy();
  assert.equal(h.jobContainer.running, false);
  await job;
  await h.settle();
});

// Also when the limits cannot be read any more: the limiter then says no, and throws nothing.
for (const room of [{ ok: true }, { ok: false, message: 'Madison could not check this workspace.' }] as const)
  test(`an edit of a message whose limits are still checked when the delete comes changes nothing (room: ${room.ok})`, async () => {
    let go!: () => void;
    const checked = new Promise<void>((resolve) => (go = resolve));
    const h = harness({
      apart: true,
      limiter: {
        allow: async () => ({ ok: true }),
        roomForTurn: async () => {
          await checked;
          return room;
        },
      },
    });
    h.container.programs = [({ out }) => (claudeLines('sess-1', 'Hello').forEach(out), Promise.resolve(0))];
    await h.workspace.sendMessage({ chatId: 'chat-1', messageId: 'm1', text: 'Hi', userEmail: 'staff@example.com' });
    await h.settle();
    const edit = h.workspace.rewindChat({ chatId: 'chat-1', messageId: 'm1' });
    await tick();
    await h.workspace.destroy();
    go();
    assert.deepEqual(await edit, { ok: false, status: 409, message: 'This workspace is being deleted.' });
    assert.deepEqual(h.socket.of('session.rewound'), []);
  });
