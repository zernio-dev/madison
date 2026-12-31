// The Workspace Durable Object with fakes of the container, the mount, the backups and the sockets, and its hook wired
// to it as the platform does: a chat turn, a card that parks the sandbox and resumes it, a job, the limiter, and the
// isolation of runs and workspaces.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHAT_TOOLS, UNATTENDED_MARK } from '@madison/chat-tools';
import { wireChangeOf } from '../../../apps/server/src/ad-changes-v2.ts';
import type { ZernioSource } from '../../../packages/core/madison/workspace-chat-rpc.ts';
import type { ChatImagesLike, SandboxHold } from '../src/ports.ts';
import { RUN_BURST, RUN_PER_SECOND } from '../src/request-rate.ts';
import { claudeLines, FakeSocket, fakeSql, harness, type Program, RIGHTS, runAddresses, toolCall, WS } from './fakes.ts';
import { REPLAY_PART } from '../src/config.ts';
import type { Store } from '../src/store.ts';

// In a variable, so that tsc does not check the core with the Worker's settings: it is checked with its own.
const zernioSource = '../../../packages/core/madison/zernio-login/zernio-source.ts';
const { sameSource } = (await import(zernioSource)) as { sameSource: (a: ZernioSource, b: ZernioSource) => boolean };
/** The login or key that a workspace calls Zernio with: from before every change that a test stages. */
const SOURCE = { zernioWorkspaceId: 'zw-1', since: '1970-01-01T00:00:00.000Z' };

const ASK = 'account_groups_create_account_group';
const STAGEABLE = 'ad_campaigns_update_ad_campaign_status';
const READ = 'ad_campaigns_list_ad_campaigns';

/** A CLI that answers with one text. */
const answers =
  (text: string, session = 'sess-1'): Program =>
  async ({ out }) => {
    for (const line of claudeLines(session, text)) out(line);
    return 0;
  };

/** A job's CLI that answers with structured output (Claude Code's result line). */
const answersJson =
  (structured: unknown): Program =>
  async ({ out }) => {
    for (const line of claudeLines('sess-j', '', structured)) out(line);
    return 0;
  };

/** The result schema of the test jobs. */
const SCHEMA = { type: 'object', properties: { said: { type: 'string' } }, required: ['said'], additionalProperties: false };

/** A CLI that calls one Zernio tool, writes what came back (and, for a job, gives it as `said`), and ends (or waits to be stopped). */
const callsTool =
  (name: string, args: Record<string, unknown>, session = 'sess-1'): Program =>
  async ({ exec, out, request, killed }) => {
    out(claudeLines(session, '')[0]!);
    const { zernio } = runAddresses(exec);
    const res = await request(zernio, { method: 'POST', body: toolCall(name, args), headers: { 'content-type': 'application/json' } });
    const body = (await res.json()) as { result?: { isError?: boolean; content?: { text: string }[] } };
    if (body.result?.isError && /waits for staff/.test(body.result.content?.[0]?.text ?? '')) return killed;
    const said = body.result?.content?.[0]?.text ?? '?';
    for (const line of claudeLines(session, `tool said: ${said}`, { said }).slice(1)) out(line);
    return 0;
  };

test('a chat turn: limiter, a sandbox with no Internet and only the hook, the brain mount, the CLI, and HOME saved', async () => {
  const h = harness();
  h.container.programs = [answers('Hello from Madison')];
  assert.equal(await h.send('chat-1', 'Hi'), null);
  await h.settle();

  assert.deepEqual(h.limiterCalls, [`${WS} turn`]);
  assert.equal(h.container.starts.length, 1);
  const start = h.container.starts[0]!;
  assert.equal(start.enableInternet, false);
  assert.equal(start.instance, 'basic');
  assert.equal(start.image, 'registry.example/madison-sandbox@sha256:abc');
  assert.equal(start.env, undefined, 'the container gets no environment from the object');

  // Hostname intercepts first (backups, the mount, the hook's three hosts), then the catch-alls to the refusal.
  assert.deepEqual(h.container.interceptsAtCli[0], [
    'http backup.sandbox.internal',
    'http s3.sandbox.internal',
    'http ai.madison.internal',
    'http zernio.madison.internal',
    'http tools.madison.internal',
    'all-http *',
    'https *',
  ]);
  assert.deepEqual(h.mounts.mounts, [WS], 'the brain of this workspace, read-only');
  const lay = h.container.execs.findIndex((e) => e.argv.includes('/opt/madison/cloud/sandbox/agent-folder.mts'));
  assert.deepEqual(
    h.container.execs[lay]!.argv.slice(4),
    ['/workspace', '/home/agent', 'chat-reads-only', CHAT_TOOLS.join(',')],
    "Madison's instructions, for the tools of a chat (this harness keeps no edits)",
  );
  assert.ok(lay < h.container.execs.findIndex((e) => e.argv[0] === 'claude'), 'before the CLI starts');

  const cli = h.container.execs.find((e) => e.argv[0] === 'claude')!;
  assert.equal(cli.stdin, 'Hi', 'the prompt goes on stdin');
  assert.ok(cli.argv.includes('--session-id'));
  assert.equal(cli.options.cwd, '/workspace');
  assert.equal(
    cli.options.env!.CLAUDE_CODE_DISABLE_AUTO_MEMORY,
    '1',
    "no memory of Claude Code's own: every chat of the workspace would share it",
  );
  // A chat gets Madison's tools (web_fetch) from the hook, and not Claude Code's own WebFetch (no Internet here).
  const mcp = JSON.parse(cli.argv[cli.argv.indexOf('--mcp-config') + 1]!) as { mcpServers: Record<string, { url: string }> };
  assert.match(mcp.mcpServers.madison!.url, /^http:\/\/tools\.madison\.internal\/t\/[0-9a-f]{64}\/mcp$/);
  assert.equal(cli.argv[cli.argv.indexOf('--disallowedTools') + 1], 'WebFetch,AskUserQuestion,EnterPlanMode,ExitPlanMode');
  // Only the settings of the agent's folder: the saved HOME can hold others, of an earlier turn.
  assert.equal(cli.argv[cli.argv.indexOf('--setting-sources') + 1], 'project');

  assert.deepEqual(h.socket.texts(), ['user: Hi', 'assistant: Hello from Madison']);
  // In madison-agentd's event format, numbered per chat.
  assert.deepEqual(
    h.socket.sent.map((e) => `${e.seq} ${e.sessionId} ${e.type}`),
    [
      '1 chat-1 user.message',
      '2 chat-1 session.status',
      '3 chat-1 assistant.message',
      '4 chat-1 turn.completed',
      '5 chat-1 session.status',
    ],
  );
  assert.deepEqual(h.socket.of('user.message')[0]!.payload, { messageId: 'm-1', text: 'Hi', images: [], userEmail: 'staff@example.com' });
  assert.deepEqual(h.socket.turns(), ['running', 'done']);
  assert.deepEqual(h.backups.calls, ['intercept', `backup /home/agent`]);
  assert.equal(h.container.running, false, 'the sandbox stops after every run: nothing of this run reaches the next');
  assert.deepEqual(h.container.destroyed, ['the chat ended']);
});

test('the next turn starts a new sandbox, gets HOME back from R2 and resumes the CLI session', async () => {
  const h = harness();
  h.container.programs = [answers('one', 'sess-A')];
  await h.send('chat-1', 'first');
  await h.settle();
  await h.send('chat-1', 'second');
  await h.settle();
  const clis = h.container.execs.filter((e) => e.argv[0] === 'claude');
  assert.deepEqual(clis[1]!.argv.slice(clis[1]!.argv.indexOf('--resume'), clis[1]!.argv.indexOf('--resume') + 2), ['--resume', 'sess-A']);
  assert.equal(h.container.starts.length, 2);
  assert.ok(h.backups.calls.includes('restore backup-1 /home/agent'), h.backups.calls.join(', '));
  // Older backups are deleted once a newer one is kept.
  assert.deepEqual(h.backups.deleted, ['backup-1']);
});

test('a lost HOME backup starts new CLI sessions instead of failing', async () => {
  const h = harness();
  h.container.programs = [answers('one', 'sess-A')];
  await h.send('chat-1', 'first');
  await h.settle();
  await h.container.destroy('inactive');
  h.backups.failRestore = true;
  await h.send('chat-1', 'second');
  await h.settle();
  const last = h.container.execs.filter((e) => e.argv[0] === 'claude').at(-1)!;
  assert.ok(!last.argv.includes('--resume'));
  assert.equal(h.socket.turns().at(-1), 'done');
});

test('the limiter can refuse a turn: no sandbox starts', async () => {
  const h = harness({ limiter: { allow: async () => ({ ok: false, message: 'Limit reached, try again at 14:00' }) } });
  assert.equal(await h.send('chat-1', 'Hi'), 'Limit reached, try again at 14:00');
  assert.equal(h.container.starts.length, 0);
  assert.equal(h.socket.texts().length, 0);
});

test('one run at a time per workspace', async () => {
  const h = harness();
  let finish!: (code: number) => void;
  h.container.programs = [async () => new Promise<number>((resolve) => (finish = resolve)), answers('second')];
  assert.equal(await h.send('chat-1', 'Hi'), null);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(await h.send('chat-2', 'Hello'), null);
  assert.equal(h.container.starts.length, 1);
  assert.equal((await h.workspace.runJob('job-1', 'check', SCHEMA)).status, 'busy');
  finish(0);
  await h.settle();
  assert.equal(h.container.starts.length, 2);
  assert.ok(h.socket.texts().includes('assistant: second'), h.socket.texts().join('\n'));
});

test('a card parks the run: the CLI stops, HOME is saved, the sandbox stops, and the run address no longer works', async () => {
  const h = harness();
  h.container.programs = [callsTool(ASK, { name: 'Team A' })];
  await h.send('chat-1', 'Make a group');
  await h.settle();

  const card = h.socket.cards()[0]!;
  assert.equal(card.tool, `mcp__zernio__${ASK}`);
  assert.deepEqual(card.input, { name: 'Team A' });
  assert.equal(card.chatId, 'chat-1');
  assert.equal(h.upstream.got.length, 0, 'the call did not run');
  assert.deepEqual(h.socket.turns(), ['running', 'parked']);
  assert.ok(h.backups.calls.includes('backup /home/agent'));
  assert.equal(h.container.running, false, 'the sandbox sleeps while the card waits');
  assert.deepEqual(h.container.destroyed, ['a card waits']);
  // The run's own watch comes first; the alarm after it is for the end of the card.
  assert.ok(h.alarms.every((at) => at - h.clock.now === 30_000));
  await h.workspace.alarm();
  assert.equal(h.alarms.at(-1)! - h.clock.now, 24 * 60 * 60 * 1000);

  // A new message waits for the card.
  assert.match((await h.send('chat-1', 'and?'))!, /open card/);
  // The parked run's address is refused.
  const cli = h.container.execs.find((e) => e.argv[0] === 'claude')!;
  assert.equal(await h.workspace.scopeOf(runAddresses(cli).zernio.split('/')[4]!), null);
});

test('Allow resumes the chat in a new sandbox, and the allowed call passes once', async () => {
  const h = harness();
  h.container.programs = [
    callsTool(ASK, { name: 'Team A' }, 'sess-A'),
    callsTool(ASK, { name: 'Team A' }, 'sess-A'),
    callsTool(ASK, { name: 'Team A' }, 'sess-A'),
  ];
  await h.send('chat-1', 'Make a group');
  await h.settle();
  const card = h.socket.cards()[0]!;

  assert.equal(h.answer(card.id, true, undefined, 'user-1'), null);
  await h.settle();
  assert.equal(h.container.starts.length, 2);
  const resumed = h.container.execs.filter((e) => e.argv[0] === 'claude')[1]!;
  assert.ok(resumed.argv.includes('--resume') && resumed.argv.includes('sess-A'));
  assert.match(resumed.stdin, /Staff allowed the call of account_groups_create_account_group/);
  assert.equal(h.upstream.got.length, 1, 'the allowed call ran');
  assert.deepEqual(h.socket.closed(), ['allowed']);
  assert.equal(h.socket.turns().at(-1), 'done');

  // The Allow is used up: the same call again opens a new card.
  await h.send('chat-1', 'Again');
  await h.settle();
  assert.equal(h.upstream.got.length, 1);
  assert.equal(h.socket.cards().length, 2);
  // The card was answered once only.
  assert.equal(h.answer(card.id, true, undefined, 'user-1'), 'This card is already closed.');
});

/** A chat whose call of ASK was allowed by `user-1`; `go` is what the model program does then. */
async function allowedCall(isMember: () => Promise<boolean>, go: Program, checkMs = 50) {
  const asked: string[] = [];
  const h = harness({
    deps: {
      checkMs,
      rightsOf: async (_workspaceId, who) => {
        asked.push('userId' in who ? who.userId : who.email);
        return (await isMember()) ? RIGHTS.chat : null;
      },
    },
  });
  h.container.programs = [callsTool(ASK, { name: 'Team A' }), go, answers('done')];
  await h.send('chat-1', 'Make a group');
  await h.settle();
  assert.deepEqual(asked, [], 'no Allow, no question');
  assert.equal(h.answer(h.socket.cards()[0]!.id, true, undefined, 'user-1'), null);
  return { h, asked };
}
const until = async (done: () => boolean) => {
  for (let i = 0; !done(); i += 1) {
    assert.ok(i < 2_000, 'it did not come');
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
};
const callOf = async ({ exec, request }: Parameters<Program>[0], name: string) => {
  const headers = { 'content-type': 'application/json' };
  const res = await request(runAddresses(exec).zernio, { method: 'POST', body: toolCall(ASK, { name }), headers });
  return JSON.stringify(await res.json());
};

test('an Allow counts only while the person who gave it is a member; else the call gets a new card', async () => {
  for (const [what, member, ran] of [
    ['a member', true, 1],
    ['removed', false, 0],
  ] as const) {
    const { h, asked } = await allowedCall(async () => member, callsTool(ASK, { name: 'Team A' }));
    await h.settle();
    assert.deepEqual(asked, ['user-1'], what);
    assert.equal(h.upstream.got.length, ran, what);
    assert.equal(h.socket.cards().length, 2 - ran, what);
  }
});

test('an Allow that could not be checked in time stays for the next try of the call', async () => {
  let tries = 0;
  const said: string[] = [];
  const { h } = await allowedCall(
    () => {
      tries += 1;
      return tries === 1 ? Promise.reject(new Error('down')) : tries === 2 ? new Promise(() => {}) : Promise.resolve(true);
    },
    async (run) => {
      for (let i = 0; i < 3; i++) said.push(await callOf(run, 'Team A'));
      return 0;
    },
  );
  await h.settle();
  assert.match(said[0]!, /could not check who allowed this call/);
  assert.match(said[1]!, /could not check who allowed this call/);
  assert.equal(h.upstream.got.length, 1);
  assert.equal(h.socket.cards().length, 1);
});

test('an allowed call gets its answer when another call of the turn wants a card meanwhile: that card opens at the next try', async () => {
  let member: ((is: boolean) => void) | undefined;
  const { h } = await allowedCall(
    () => new Promise((resolve) => (member = resolve)),
    async (run) => {
      let killed = false;
      void run.killed.then(() => (killed = true));
      const allowed = callOf(run, 'Team A');
      await until(() => member !== undefined);
      const token = /\/t\/([0-9a-f]{64})/.exec(runAddresses(run.exec).zernio)![1]!;
      const other = () => h.workspace.hold(token, { toolName: `mcp__zernio__${ASK}`, input: { name: 'Team B' }, message: 'Allow?' });
      const held = other();
      const asked = h.workspace.askPerson(token, [
        {
          question: 'Which?',
          header: 'Team',
          multiSelect: false,
          options: [
            { label: 'A', description: 'a' },
            { label: 'B', description: 'b' },
          ],
        },
      ]);
      // Longer than a card waits for the words before it: it would be open now.
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(h.socket.cards().length, 1);
      member!(true);
      assert.match((await held).reason!, /staff allowed runs now/);
      assert.match(JSON.stringify(await asked), /staff allowed runs now/);
      assert.doesNotMatch(await allowed, /isError":true/);
      assert.equal(killed, false);
      assert.equal((await other()).held, true);
      return run.killed;
    },
    5_000,
  );
  await h.settle();
  assert.equal(h.upstream.got.length, 1);
  assert.deepEqual(
    h.socket.cards().map((card) => (card.input as { name?: string }).name),
    ['Team A', 'Team B'],
  );
});

test('one Allow lets one call through, also when two equal calls are checked at the same time', async () => {
  const checks: ((is: boolean) => void)[] = [];
  const { h } = await allowedCall(
    () => new Promise((resolve) => checks.push(resolve)),
    async (run) => {
      const calls = [callOf(run, 'Team A'), callOf(run, 'Team A')];
      await until(() => checks.length === 2);
      for (const member of checks) member(true);
      await Promise.all(calls);
      return run.killed;
    },
    5_000,
  );
  await h.settle();
  assert.equal(h.upstream.got.length, 1);
});

test('an allowed call does not run when staff stop the turn while its Allow is checked', async () => {
  let member: ((is: boolean) => void) | undefined;
  const { h } = await allowedCall(
    () => new Promise((resolve) => (member = resolve)),
    async (run) => {
      const call = callOf(run, 'Team A').catch(() => '');
      await until(() => member !== undefined);
      h.workspace.interruptChat('chat-1');
      member!(true);
      await call;
      return run.killed;
    },
    5_000,
  );
  await h.settle();
  assert.equal(h.upstream.got.length, 0);
});

test('an allowed call does not run when plan mode is turned on while its Allow is checked', async () => {
  let member!: (is: boolean) => void;
  let said = '';
  const { h } = await allowedCall(
    () => new Promise((resolve) => (member = resolve)),
    async (run) => {
      const call = callOf(run, 'Team A');
      await new Promise((resolve) => setTimeout(resolve, 5));
      h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
      member(true);
      said = await call;
      return 0;
    },
  );
  await h.settle();
  assert.equal(h.upstream.got.length, 0);
  assert.match(said, /plan mode/i);
});

test('a chat whose HOME had to be emptied goes on in a new session, with its history', async () => {
  const h = harness();
  h.container.programs = [answers('First'), answers('Second')];
  await h.send('chat-1', 'Hi');
  await h.settle();
  h.container.helper = (argv) => (argv.includes('/opt/madison/cloud/sandbox/agent-folder.mts') ? { code: 3 } : undefined);
  await h.send('chat-1', 'And now?');
  await h.settle();
  const cli = h.container.execs.filter((e) => e.argv[0] === 'claude')[1]!;
  assert.ok(cli.argv.includes('--session-id') && !cli.argv.includes('--resume'));
  assert.match(cli.stdin, /First/);
  assert.ok(h.socket.texts().includes('assistant: Second'));
  assert.equal(h.logs.filter((line) => /HOME of run \S+ could not be cleaned/.test(line)).length, 1);
});

test('a write in a scheduled run gets no card, and neither does a call that nobody could read', async () => {
  const h = harness();
  h.container.programs = [callsTool(ASK, { name: 'Team A' }), callsTool(ASK, { name: 'x'.repeat(300_000) })];
  await h.send('chat-1', `Make a group\n\n${UNATTENDED_MARK} do not ask questions.`);
  await h.settle();
  await h.send('chat-1', 'And a big one');
  await h.settle();
  assert.equal(h.socket.cards().length, 0);
  assert.equal(h.upstream.got.length, 0);
  const said = h.socket.texts().join('\n');
  assert.match(said, /nobody is watching to approve it/);
  assert.match(said, /too large for a card/);
});

test('a line of output with too many values is left out, and the turn goes on', async () => {
  const h = harness();
  h.container.programs = [
    async ({ out }) => {
      const [start, ...rest] = claudeLines('sess-1', 'Hello');
      out(start!);
      out(`{"type":"user","message":{"content":[${'{},'.repeat(300_000)}{}]}}`);
      for (const line of rest) out(line);
      return 0;
    },
  ];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.ok(h.socket.texts().includes('assistant: Hello'));
  assert.equal(h.logs.filter((line) => /has too many values/.test(line)).length, 1);
});

test('Deny resumes the chat with the refusal, and the call never runs', async () => {
  const h = harness();
  h.container.programs = [callsTool(ASK, { name: 'Team A' }), answers('Understood.')];
  await h.send('chat-1', 'Make a group');
  await h.settle();
  const card = h.socket.cards()[0]!;
  h.answer(card.id, false, 'Not now', 'user-1');
  await h.settle();
  const resumed = h.container.execs.filter((e) => e.argv[0] === 'claude')[1]!;
  assert.match(resumed.stdin, /Staff denied the call of account_groups_create_account_group: Not now/);
  assert.equal(h.upstream.got.length, 0);
});

test('a card that nobody answers expires on the alarm, and the chat says so', async () => {
  const h = harness();
  h.container.programs = [callsTool(ASK, { name: 'Team A' })];
  await h.send('chat-1', 'Make a group');
  await h.settle();
  const card = h.socket.cards()[0]!;
  h.clock.now += 25 * 60 * 60 * 1000;
  await h.workspace.alarm();
  assert.deepEqual(h.socket.closed(), ['expired']);
  assert.match(h.socket.texts().at(-1)!, /Nobody answered the card/);
  // The turn is over: the browser no longer holds the next message.
  assert.deepEqual(h.socket.turns(), ['running', 'parked', 'error']);
  assert.equal(
    h.socket.of('session.status').at(-1)?.payload && (h.socket.of('session.status').at(-1)!.payload as { status: string }).status,
    'idle',
  );
  assert.equal(h.answer(card.id, true, undefined, 'user-1'), 'This card is already closed.');
  assert.equal(h.container.starts.length, 1, 'no sandbox started for an expired card');
  // The chat takes messages again.
  h.container.programs = [answers('ok')];
  assert.equal(await h.send('chat-1', 'hello'), null);
  await h.settle();
});

test('a job is read-only, and its sandbox is stopped after it: a chat never runs in a job sandbox', async () => {
  const h = harness();
  h.container.programs = [callsTool(STAGEABLE, { campaign_id: '1', status: 'PAUSED', stage: true }), answers('chat answer')];
  const result = await h.workspace.runJob('job-1', 'Check the campaigns', SCHEMA);
  assert.equal(result.status, 'done');
  assert.match((result.status === 'done' && (result.result as { said: string }).said) || '', /Jobs are read-only/);
  assert.equal(h.upstream.got.length, 0);
  assert.deepEqual(h.mounts.mounts.at(-1), WS);
  assert.deepEqual(h.limiterCalls, [`${WS} job`]);
  assert.equal(h.container.running, false);
  assert.ok(!h.backups.calls.some((c) => c.startsWith('backup')), 'a job saves no HOME');

  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.equal(h.container.starts.length, 2);
  assert.equal(h.mounts.mounts.length, 2, 'the chat mounts the brain again in its own sandbox');
});

test('a job never waits for a person: a tool that needs a card is refused at once, and no card opens', async () => {
  const h = harness();
  h.container.programs = [callsTool(ASK, { name: 'x' })];
  const result = await h.workspace.runJob('job-1', 'Make a group', SCHEMA);
  assert.equal(result.status, 'done');
  assert.match((result.status === 'done' && (result.result as { said: string }).said) || '', /Jobs are read-only/);
  assert.equal(h.upstream.got.length, 0);
  assert.equal(h.socket.cards().length, 0);
  assert.ok(
    h.alarms.every((at) => at - h.clock.now === 30_000),
    'no card alarm, only the watch of the run',
  );
  assert.equal(h.container.running, false);
});

test('a sandbox set up for a job is set up again for a chat, even when it still runs', async () => {
  const h = harness();
  h.container.programs = [answers('done'), answers('chat')];
  await h.workspace.runJob('job-1', 'x', SCHEMA);
  // Simulate a job sandbox that is still up (as after a failed stop).
  h.container.start({ image: 'x', instance: 'basic', enableInternet: false });
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.equal(h.container.starts.length, 3);
  assert.equal(h.mounts.mounts.length, 2);
});

test('a turn longer than its cap is stopped, and the chat says so', async () => {
  const h = harness({ deps: { turnMaxMs: 20 } });
  h.container.programs = [async ({ killed }) => killed];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'error');
  assert.match(h.socket.texts().at(-1)!, /took too long and was stopped/);
});

test("the limiter's time cap stops a turn, and the chat gives the limiter's message", async () => {
  const message = 'This turn was stopped: it ran longer than 3 minutes.';
  const asked: string[] = [];
  const h = harness({
    limiter: {
      allow: async () => ({ ok: true }),
      beforeRun: async (ws, kind) => (asked.push(`${ws} ${kind}`), { ok: true, deadline: { ms: 20, message } }),
    },
  });
  h.container.programs = [async ({ killed }) => killed];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.deepEqual(asked, [`${WS} turn`]);
  assert.equal(h.socket.turns().at(-1), 'error');
  assert.equal(h.socket.texts().at(-1), `notice: ${message}`);
});

test('with no sandbox time left today the CLI does not start: the chat says why, and a job is not-started', async () => {
  const message = 'Stopped: limit reached (2 hours of agent time per day), try again tomorrow at 00:00.';
  const h = harness({
    limiter: { allow: async () => ({ ok: true }), beforeRun: async () => ({ ok: true, deadline: { ms: 0, message } }) },
  });
  h.container.programs = [answers('never')];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'error');
  assert.equal(h.socket.texts().at(-1), `notice: ${message}`);
  assert.deepEqual(await h.workspace.runJob('job-t', 'Check', SCHEMA), { status: 'not-started', error: message, plain: true });
  assert.ok(!h.container.execs.some((e) => e.argv[0] === 'claude'), 'no CLI ran');
  assert.equal(h.container.running, false);
});

test('a refused run starts no sandbox: the chat says why, and a job is not-started', async () => {
  const message = 'This workspace is suspended. Chat, jobs and emails are off; the brain and data stay readable.';
  const h = harness({ limiter: { allow: async () => ({ ok: true }), beforeRun: async () => ({ ok: false, message }) } });
  h.container.programs = [answers('never')];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'error');
  assert.equal(h.socket.texts().at(-1), `notice: ${message}`);
  assert.deepEqual(await h.workspace.runJob('job-r', 'Check', SCHEMA), { status: 'not-started', error: message, plain: true });
  assert.equal(h.container.starts.length, 0);
});

test('a message or a job waits for the sandbox of a restart, but not for ever, and counts nothing then', async () => {
  const sql = fakeSql();
  const first = harness({ deps: { sql } });
  let finish!: (code: number) => void;
  first.container.programs = [async () => new Promise<number>((resolve) => (finish = resolve)), answers('Back')];
  await first.send('chat-1', 'Hi');
  await new Promise((r) => setTimeout(r, 10));
  const destroy = first.container.destroy.bind(first.container);
  let stopped!: () => void;
  const stop = new Promise<void>((resolve) => (stopped = resolve));
  first.container.destroy = async (reason) => (await stop, destroy(reason));
  const asked: string[] = [];
  const limiter = { allow: async (_ws: string, kind: string) => (asked.push(kind), { ok: true as const }) };
  const randomUUID = () => crypto.randomUUID();
  const second = harness({ deps: { sql, container: first.container, randomUUID, settleMs: 15 }, limiter });
  assert.equal(second.workspace.restarting, true);
  // 503: the page shows the words and "Send again". (A 409 would leave a queued message waiting with no word.)
  const message = { chatId: 'chat-2', messageId: 'm-wait', text: 'Hi', userEmail: 'staff@example.com' };
  assert.deepEqual(await second.workspace.sendMessage(message), {
    ok: false,
    status: 503,
    message: 'Madison is restarting in this workspace. Try again in a minute.',
  });
  assert.deepEqual(await second.workspace.runJob('job-2', 'Check', SCHEMA), {
    status: 'busy',
    error: 'Madison is restarting in this workspace. Try again in a minute.',
  });
  assert.deepEqual(asked, []);
  stopped();
  assert.equal(await second.workspace.settled('chat'), true);
  assert.equal(second.workspace.restarting, false);
  assert.equal(await second.send('chat-2', 'Hi'), null);
  await second.settle();
  assert.deepEqual(asked, ['turn']);
  finish(0);
  await first.settle();
});

test('a message sent twice at once that takes the last turn is stored, not refused', async () => {
  let left = 1;
  const h = harness({
    limiter: {
      allow: async () =>
        left-- > 0 ? { ok: true } : (await new Promise((r) => setTimeout(r, 5)), { ok: false, message: 'No turns left' }),
    },
  });
  h.container.programs = [answers('Hello')];
  const message = { chatId: 'chat-1', messageId: 'm-twice', text: 'Hi', userEmail: 'staff@example.com' };
  const both = await Promise.all([h.workspace.sendMessage(message), h.workspace.sendMessage(message)]);
  assert.deepEqual(both, [both[0], both[0]]);
  assert.equal(both[0]!.ok, true);
  await h.settle();
  assert.equal(h.socket.of('user.message').length, 1);
});

test('a job that only the runs of now keep from starting is busy, so it is asked for again; other refusals end it', async () => {
  let busy: true | undefined = true;
  const h = harness({ limiter: { allow: async () => ({ ok: false, message: 'Not now', busy }) } });
  assert.deepEqual(await h.workspace.runJob('job-b', 'Check', SCHEMA), { status: 'busy', error: 'Not now' });
  busy = undefined;
  assert.deepEqual(await h.workspace.runJob('job-b', 'Check', SCHEMA), { status: 'not-started', error: 'Not now', plain: true });
});

test('a chat that goes on after its card is checked again but not counted again, and is stopped when refused', async () => {
  const allowed: string[] = [];
  const checked: string[] = [];
  let refuse = false;
  const message = 'Limit reached (2 hours of agent time per day), try again tomorrow at 00:00.';
  const h = harness({
    limiter: {
      allow: async (ws, kind) => (allowed.push(kind), { ok: true }),
      beforeRun: async (ws, kind) => (
        checked.push(kind),
        refuse ? { ok: false, message } : { ok: true, deadline: { ms: 60_000, message: 'x' } }
      ),
    },
  });
  h.container.programs = [callsTool(ASK, { name: 'Team A' }), answers('never')];
  await h.send('chat-1', 'Make a group');
  await h.settle();
  const card = h.socket.cards()[0]!;
  refuse = true;
  assert.equal(h.answer(card.id, true, undefined, 'user-1'), null);
  await h.settle();
  assert.deepEqual(allowed, ['turn'], 'the resume is the same turn');
  assert.deepEqual(checked, ['turn', 'turn']);
  assert.equal(h.container.starts.length, 1, 'no sandbox for the refused resume');
  assert.equal(h.socket.turns().at(-1), 'error');
  assert.equal(
    h.socket.texts().at(-1),
    `notice: ${message} Madison has your answer on the card: write in the chat to go on. She may ask for an Allow again.`,
  );
});

test('the time each sandbox ran is counted when it stops, for a turn and for a job', async () => {
  const used: number[] = [];
  const h = harness({
    limiter: { allow: async () => ({ ok: true }), used: async (ws, seconds) => void used.push(seconds) },
  });
  const slow =
    (seconds: number): Program =>
    async ({ out }) => {
      h.clock.now += seconds * 1000;
      for (const line of claudeLines('sess-1', 'done')) out(line);
      return 0;
    };
  h.container.programs = [slow(90)];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.deepEqual(used, [90]);
  h.container.programs = [
    slow(0),
    async ({ out }) => {
      h.clock.now += 30_000;
      for (const line of claudeLines('sess-j', '', { said: 'ok' })) out(line);
      return 0;
    },
  ];
  await h.workspace.runJob('job-u', 'Check', SCHEMA);
  await h.settle();
  assert.deepEqual(used, [90, 30]);
});

test('what a run held of the day goes back once: with the time of its sandbox, or with none when no sandbox started', async () => {
  const used: [number, SandboxHold | undefined][] = [];
  let n = 0;
  const h = harness({
    limiter: {
      allow: async () => ({ ok: true }),
      beforeRun: async () => ({ ok: true, deadline: { ms: 60_000, message: 'stop' }, held: { seconds: 600, at: ++n } }),
      used: async (_ws, seconds, held) => void used.push([seconds, held]),
    },
  });
  h.container.programs = [
    async ({ out }) => {
      h.clock.now += 90_000;
      for (const line of claudeLines('sess-1', 'done')) out(line);
      return 0;
    },
  ];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.deepEqual(used.splice(0), [[90, { seconds: 600, at: 1 }]]);
  // The brain is not mounted: the sandbox ran, the CLI did not.
  h.mounts.fail = true;
  await h.send('chat-1', 'Again');
  await h.settle();
  assert.deepEqual(used.splice(0), [[0, { seconds: 600, at: 2 }]]);
  // The container does not start at all.
  h.mounts.fail = false;
  h.container.start = () => {
    throw new Error('no capacity');
  };
  await h.workspace.runJob('job-h', 'Check', SCHEMA);
  await h.settle();
  assert.deepEqual(used.splice(0), [[0, { seconds: 600, at: 3 }]]);
  // A sandbox in the way does not stop at the first try: this run gets none.
  const destroy = h.container.destroy.bind(h.container);
  h.container.running = true;
  h.container.destroy = async () => {
    h.container.destroy = destroy;
    throw new Error('not reachable');
  };
  await h.workspace.runJob('job-i', 'Check', SCHEMA);
  await h.settle();
  assert.deepEqual(used.splice(0), [[0, { seconds: 600, at: 4 }]]);
});

for (const kind of ['turn', 'job'] as const)
  test(`a restart gives back what the cut-off run held, before the next ${kind} is checked`, async () => {
    const sql = fakeSql();
    const order: string[] = [];
    const limiter = {
      allow: async (_ws: string, asked: string) => (order.push(`allow ${asked}`), { ok: true as const }),
      beforeRun: async () => {
        order.push('check');
        return { ok: true as const, deadline: { ms: 60_000, message: 'stop' }, held: { seconds: 600, at: 7 } };
      },
      used: async (_ws: string, seconds: number, held?: SandboxHold) => void order.push(`used ${seconds} of ${held?.seconds}`),
    };
    const first = harness({ deps: { sql }, limiter });
    let finish!: (code: number) => void;
    first.container.programs = [async () => new Promise<number>((resolve) => (finish = resolve)), answers('Back')];
    await first.send('chat-1', 'Hi');
    await new Promise((r) => setTimeout(r, 10));
    // The stop of the old sandbox takes a moment; a message comes in meanwhile.
    const destroy = first.container.destroy.bind(first.container);
    first.container.destroy = async (reason) => (await new Promise((r) => setTimeout(r, 10)), destroy(reason));
    const clock = { now: first.clock.now + 30_000 };
    const randomUUID = () => crypto.randomUUID();
    const second = harness({ deps: { sql, container: first.container, now: () => clock.now, randomUUID }, limiter });
    if (kind === 'turn') await second.send('chat-2', 'Hi');
    else await second.workspace.runJob('job-2', 'Check', SCHEMA);
    await second.settle();
    assert.deepEqual(order, ['allow turn', 'check', 'used 30 of 600', `allow ${kind}`, 'check', 'used 0 of 600']);
    finish(0);
    await first.settle();

    // Cut off after the check and before its sandbox started: nothing ran, all of it goes back.
    order.length = 0;
    sql.exec('INSERT OR REPLACE INTO meta (key, value) VALUES (\'sandbox_held\', \'{"seconds":600,"at":7}\')');
    await harness({ deps: { sql }, limiter }).settle();
    assert.deepEqual(order, ['used 0 of 600']);
  });

test('a process left behind by the CLI is refused, and the sandbox stops after a grace time', async () => {
  const h = harness({ deps: { graceMs: 20 } });
  let child: Promise<number[]> | null = null;
  h.container.programs = [
    async ({ exec, out, request, holdOutput }) => {
      for (const line of claudeLines('sess-A', 'one')) out(line);
      holdOutput();
      const { zernio, ai } = runAddresses(exec);
      // The child acts once the CLI has exited, while it still holds the output open.
      child = new Promise((resolve) =>
        setTimeout(async () => {
          const a = await request(zernio, { method: 'POST', body: toolCall(READ, {}) });
          const b = await request(`${ai}/v1/messages`, { method: 'POST', body: '{}' });
          resolve([a.status, b.status]);
        }, 1),
      );
      return 0;
    },
    answers('two'),
  ];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.deepEqual(await child, [421, 421]);
  assert.equal(h.upstream.got.length, 0);
  assert.equal(h.container.running, false);
  assert.ok(h.logs.some((l) => l.includes('did not end in time')));
  // The workspace is not stuck: the next turn runs.
  assert.equal(await h.send('chat-1', 'again'), null);
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'done');
});

test('a cut-off run still saves HOME, and a clean answer with a child left behind counts as done', async () => {
  const h = harness({ deps: { graceMs: 20 } });
  h.container.programs = [
    async ({ out, holdOutput }) => {
      for (const line of claudeLines('sess-A', 'one')) out(line);
      holdOutput();
      return 0;
    },
  ];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'done');
  assert.deepEqual(h.backups.calls, ['intercept', 'backup /home/agent']);
  assert.equal(h.container.running, false);
});

test('when HOME cannot be saved, the sandbox still stops, and the chat goes on from its history: its older session misses a turn', async () => {
  const h = harness();
  h.container.programs = [answers('one', 'sess-A'), answers('two', 'sess-B'), answers('three', 'sess-B')];
  await h.send('chat-1', 'first');
  await h.settle();
  h.backups.failBackup = true;
  await h.send('chat-1', 'second');
  await h.settle();
  assert.equal(h.container.running, false);
  h.backups.failBackup = false;
  assert.equal(await h.send('chat-1', 'third'), null);
  await h.settle();
  const third = h.container.execs.filter((e) => e.argv[0] === 'claude').at(-1)!;
  assert.ok(!third.argv.includes('--resume'));
  assert.match(third.stdin, /Person: second\n\nMadison: two\n\n\[Madison: the end of the history\.\]\n\nthird$/);
  assert.equal(h.container.starts.length, 3);
});

test('a first turn whose sandbox crashed leaves no session: the next one starts new, with what was said', async () => {
  const h = harness();
  h.container.programs = [
    async ({ out }) => {
      for (const line of claudeLines('sess-lost', 'Half an answer')) out(line);
      h.container.running = false;
      return 1;
    },
    answers('two', 'sess-B'),
  ];
  await h.send('chat-1', 'first');
  await h.settle();
  await h.send('chat-1', 'second');
  await h.settle();
  const last = h.container.execs.filter((e) => e.argv[0] === 'claude').at(-1)!;
  assert.ok(!last.argv.includes('--resume'));
  assert.match(last.stdin, /Person: first\n\nMadison: Half an answer/);
});

test('a sandbox that could not be set up saves no HOME: the good backup stays', async () => {
  const h = harness();
  h.container.programs = [answers('one', 'sess-A'), answers('two', 'sess-A')];
  await h.send('chat-1', 'first');
  await h.settle();
  h.mounts.fail = true;
  await h.send('chat-1', 'second');
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'error');
  assert.deepEqual(
    h.backups.calls.filter((c) => c.startsWith('backup')),
    ['backup /home/agent'],
    'only the first turn saved HOME',
  );
  assert.equal(h.container.running, false);
  h.mounts.fail = false;
  await h.send('chat-1', 'third');
  await h.settle();
  const last = h.container.execs.filter((e) => e.argv[0] === 'claude').at(-1)!;
  assert.equal(last.argv[last.argv.indexOf('--resume') + 1], 'sess-A');
  assert.ok(h.backups.calls.includes('restore backup-1 /home/agent'));
});

test('a HOME restore that never ends fails the turn and keeps the backup for the next one', async () => {
  const h = harness({ deps: { homeCopyMs: 20 } });
  h.container.programs = [answers('one', 'sess-A'), answers('two', 'sess-A')];
  await h.send('chat-1', 'first');
  await h.settle();
  h.backups.hangRestore = true;
  await h.send('chat-1', 'second');
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'error');
  assert.equal(h.container.running, false);
  h.backups.hangRestore = false;
  await h.send('chat-1', 'third');
  await h.settle();
  const last = h.container.execs.filter((e) => e.argv[0] === 'claude').at(-1)!;
  assert.equal(last.argv[last.argv.indexOf('--resume') + 1], 'sess-A');
  assert.equal(h.backups.calls.filter((c) => c === 'restore backup-1 /home/agent').length, 2, 'the kept backup is restored again');
});

test('a HOME save that never ends is given up: the run ends and the workspace is free', async () => {
  const h = harness({ deps: { homeCopyMs: 20 } });
  h.container.programs = [answers('one')];
  h.backups.hangBackup = true;
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.equal(h.container.running, false);
  h.backups.hangBackup = false;
  assert.equal(await h.send('chat-1', 'again'), null);
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'done');
});

test('a CLI that ignores the stop at the turn cap is killed, HOME is saved, and its sandbox stops', async () => {
  const h = harness({ deps: { turnMaxMs: 20, graceMs: 20 } });
  h.container.programs = [
    async ({ out }) => {
      for (const line of claudeLines('sess-A', 'one').slice(0, 2)) out(line);
      return new Promise<number>(() => {});
    },
    answers('two'),
  ];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'error');
  assert.deepEqual(h.container.signals, [15, 9], 'SIGTERM at the cap, SIGKILL after the grace time');
  assert.ok(h.backups.calls.includes('backup /home/agent'), 'HOME is saved before the stop');
  assert.equal(h.container.running, false);
  assert.equal(await h.send('chat-1', 'again'), null);
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'done');
});

test('an object reached by another name refuses the workspace', () => {
  const h = harness();
  assert.throws(() => h.workspace.bind(WS, 'ws-other'), /another workspace/);
  assert.throws(() => h.workspace.bind(WS, null), /another workspace/, 'an object with no name is refused');
  assert.doesNotThrow(() => h.workspace.bind(WS, WS));
});

test('the sandbox reaches nothing but the hook: other hosts, HTTP or HTTPS, are refused or do not resolve', async () => {
  const h = harness();
  h.container.programs = [
    async ({ request }) => {
      for (const url of [
        'http://example.com/',
        'https://api.anthropic.com/v1/messages',
        'https://mcp.zernio.com/v2/mcp',
        'http://169.254.169.254/',
      ]) {
        const res = await request(url, { method: 'POST', body: '{}' }).catch(() => null);
        assert.ok(res === null || res.status === 421, url);
      }
      return 0;
    },
  ];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.equal(h.upstream.got.length, 0);
  assert.deepEqual([...new Set(h.container.requests.map((r) => r.to))], ['*']);
});

test('a Durable Object serves one workspace only', () => {
  const h = harness();
  assert.throws(() => h.workspace.bind('ws-other', 'ws-other'), /another workspace/);
  assert.throws(() => h.workspace.bind('../ws', '../ws'), /not a workspace id/);
  assert.throws(() => h.workspace.bind('WS', 'WS'), /not a workspace id/);
  h.workspace.bind(WS, WS);
});

test('the chat socket replays the stored events after a seq, and the chat RPCs check their chat', async () => {
  const h = harness();
  h.container.programs = [callsTool(ASK, { name: 'Team A' }), answers('done')];
  assert.match((await h.send('../x', 'Hi'))!, /Not a chat/);
  assert.match((await h.send('chat-1', '   '))!, /empty/);
  assert.equal(await h.send('chat-1', 'Make a group'), null);
  await h.settle();
  const browser = new FakeSocket();
  h.workspace.replay(browser, 'chat-1', 2);
  assert.deepEqual(
    browser.sent.map((e) => e.seq),
    h.socket.sent.filter((e) => (e.seq as number) > 2).map((e) => e.seq),
  );
  assert.equal(browser.sent[0]!.seq, 3);
  const other = new FakeSocket();
  h.workspace.replay(other, 'chat-2', 0);
  assert.equal(other.sent.length, 0, 'another chat has none of these events');

  const card = h.socket.cards()[0]!;
  const wrong = h.workspace.answerCard({ chatId: 'chat-2', cardId: card.id, allow: true, userId: 'u1', userEmail: 'a@b.c' });
  assert.deepEqual(wrong, { ok: false, status: 404, message: 'No such card.' });
  assert.deepEqual(
    h.workspace.answerCard({ chatId: 'chat-1', cardId: card.id, allow: false, message: ' No ', userId: 'u1', userEmail: 'a@b.c' }),
    {
      ok: true,
    },
  );
  await h.settle();
  assert.deepEqual(h.socket.of('request.resolved')[0]!.payload, {
    requestId: card.id,
    resolution: { kind: 'permission', decision: 'deny', message: 'No' },
    resolvedBy: 'a@b.c',
  });
  assert.deepEqual(await h.workspace.chatRuntime('chat-1'), { runtime: 'claude', newChats: 'claude', chosen: null });
  assert.deepEqual(await h.workspace.chatRuntime('chat-9'), { runtime: null, newChats: 'claude', chosen: null });

  assert.deepEqual(await h.workspace.purgeChat('chat-1'), { ok: true });
  const after = new FakeSocket();
  h.workspace.replay(after, 'chat-1', 0);
  assert.equal(after.sent.length, 0, 'a purged chat keeps no event');
  assert.deepEqual(await h.workspace.chatRuntime('chat-1'), { runtime: null, newChats: 'claude', chosen: null });
});

test('a long chat is replayed in parts: each socket gets one and is closed, and the next goes on with no event lost or twice', () => {
  const h = harness();
  // The object's own store, on the harness's database.
  const store = (h.workspace as unknown as { store: Store }).store;
  const long = 'x'.repeat(70_000);
  // The fourth is larger than a whole part.
  for (let i = 0; i < 40; i++) store.addEvent('chat-1', 'assistant.message', { i, text: i === 3 ? long.repeat(6) : long }, h.clock.now);
  const seqs: unknown[] = [];
  const parts: number[] = [];
  let socket: FakeSocket;
  do {
    socket = new FakeSocket();
    h.workspace.replay(socket, 'chat-1', (seqs.at(-1) as number) ?? 0);
    assert.ok(socket.sent.length > 0, 'each part goes on');
    parts.push(JSON.stringify(socket.sent).length);
    seqs.push(...socket.sent.map((e) => e.seq));
  } while (socket.closedFor === 'more' && parts.length < 100);
  assert.equal(socket.closedFor, null, 'the last one stays open for the live events');
  assert.deepEqual(
    seqs,
    store.eventsAfter('chat-1', 0, 100).map((e) => e.seq),
  );
  assert.ok(parts.length > 5);
  assert.ok(Math.max(...parts) < REPLAY_PART + 7 * long.length, 'a part, and at most the one event that ends it');
});

test('staff can stop a running turn: it ends as interrupted, with no error notice', async () => {
  const h = harness({ deps: { graceMs: 20 } });
  h.container.programs = [async ({ killed }) => killed];
  assert.equal(await h.send('chat-1', 'Hi'), null);
  await new Promise((r) => setTimeout(r, 10));
  h.workspace.interruptChat('chat-2');
  assert.equal(h.socket.turns().at(-1), 'running', 'a stop for another chat does nothing');
  h.workspace.interruptChat('chat-1');
  await h.settle();
  assert.deepEqual(h.socket.turns(), ['running', 'interrupted']);
  assert.equal(h.socket.of('error').length, 0);
  assert.equal(h.container.running, false);
});

test('the model choice is read before each run; a choice that cannot be read keeps the last one', async () => {
  let choice: { provider: 'claude' | 'codex' | 'gemini'; model: string | null } | Error = { provider: 'gemini', model: 'gemini-x' };
  const h = harness({
    deps: {
      modelChoice: async () => {
        if (choice instanceof Error) throw choice;
        return choice;
      },
    },
  });
  assert.deepEqual(await h.workspace.chatRuntime('chat-1'), { runtime: null, newChats: 'gemini', chosen: null });
  choice = new Error('down');
  assert.deepEqual(await h.workspace.chatRuntime('chat-1'), { runtime: null, newChats: 'gemini', chosen: null });
  assert.ok(h.logs.some((l) => l.includes('model choice was not read')));
  choice = { provider: 'codex', model: null };
  assert.deepEqual(await h.workspace.chatRuntime('chat-1'), { runtime: null, newChats: 'codex', chosen: null });
});

test('with no key for its CLI, a chat says so at once: no sandbox, no CLI, the turn ends; the message takes a turn of the limiter', async () => {
  const asked: string[] = [];
  let limited = 0;
  const h = harness({
    limiter: {
      allow: async () => {
        limited += 1;
        return { ok: true };
      },
    },
    deps: {
      modelChoice: async () => ({ provider: 'codex', model: null }),
      hasModelKey: async (workspaceId, provider) => {
        asked.push(`${workspaceId} ${provider}`);
        return false;
      },
    },
  });
  h.container.programs = [answers('never')];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.deepEqual(asked, [`${WS} codex`]);
  assert.equal(limited, 1, 'it is stored, so it takes a turn');
  assert.equal(h.socket.turns().at(-1), 'error');
  assert.equal(h.socket.texts().at(-1), 'notice: Madison has no OpenAI API key yet. The owner can add it in Settings.');
  assert.ok(!h.container.execs.some((e) => e.argv[0] === 'codex' || e.argv[0] === 'claude'), 'no CLI ran');
  assert.equal(h.container.running, false);
});

test('a delete of the workspace while a job reads the key: a plain answer, and no read of the tables', async () => {
  let read!: (has: boolean) => void;
  const h = harness({ deps: { hasModelKey: () => new Promise<boolean>((resolve) => (read = resolve)) } });
  const answer = h.workspace.runJob('job-1', 'Check', { type: 'object' });
  await new Promise((r) => setTimeout(r, 10));
  await h.workspace.destroy();
  h.sql.exec('DROP TABLE jobs');
  read(false);
  const { status } = await answer;
  assert.equal(status, 'not-started');
});

test('a job of a workspace with no key says so: no sandbox starts, nothing is counted, and it may run once there is one', async () => {
  let key = false;
  const h = harness({ deps: { modelChoice: async () => ({ provider: 'gemini', model: null }), hasModelKey: async () => key } });
  const schema = { type: 'object', properties: {} };
  assert.deepEqual(await h.workspace.runJob('job-1', 'Check', schema), {
    status: 'failed',
    error: 'Madison has no Gemini API key yet. The owner can add it in Settings.',
    plain: true,
  });
  assert.deepEqual([h.container.starts.length, h.limiterCalls.length], [0, 0]);
  key = true;
  h.container.programs = [async () => 1];
  await h.workspace.runJob('job-1', 'Check', schema);
  assert.equal(h.container.starts.length, 1);
});

test('with no key and no turn left, the message is refused and not stored', async () => {
  const h = harness({
    limiter: { allow: async () => ({ ok: false, message: 'Limit reached.' }) },
    deps: { hasModelKey: async () => false },
  });
  assert.equal(await h.send('chat-1', 'Hi'), 'Limit reached.');
  await h.settle();
  assert.deepEqual(h.socket.texts(), []);
});

test('a loop in the sandbox cannot flood the database: past its share the run gets a 429, no key is read, and the log has one line', async () => {
  let reads = 0;
  let finish!: (code: number) => void;
  const h = harness({
    secrets: { modelKey: async () => ((reads += 1), 'model-key-of-test'), zernioToken: async () => ((reads += 1), 'zernio-token') },
  });
  h.container.programs = [async () => new Promise<number>((resolve) => (finish = resolve))];
  const start = async (): Promise<string> => {
    await h.send('chat-1', 'Hi');
    await new Promise((r) => setTimeout(r, 10));
    return runAddresses(h.container.execs.filter((e) => e.argv[0] === 'claude').at(-1)!).zernio.split('/')[4]!;
  };
  const token = await start();
  const ask = async (count: number): Promise<number[]> => {
    const model = { path: `http://ai.madison.internal/t/${token}/anthropic/v1/models`, init: { method: 'GET' } };
    const zernio = {
      path: `http://zernio.madison.internal/t/${token}/mcp`,
      init: { method: 'POST', body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' },
    };
    const calls = Array.from({ length: count }, (_, i) => (i % 2 ? zernio : model));
    return (await Promise.all(calls.map(({ path, init }) => h.container.request(path, init)))).map(({ status }) => status);
  };
  const first = await ask(RUN_BURST + 300);
  assert.equal(first.filter((status) => status === 429).length, 300);
  assert.equal(reads, RUN_BURST, 'a refused request reads no key');
  assert.equal(h.logs.filter((line) => line.includes('too many requests')).length, 1);
  // Its share comes back with time, and never more than the burst.
  h.clock.now += 2_000;
  assert.equal((await ask(50)).filter((status) => status !== 429).length, 2 * RUN_PER_SECOND);
  h.clock.now += 3_600_000;
  assert.equal((await ask(RUN_BURST + 10)).filter((status) => status === 429).length, 10);
  finish(1);
  await h.settle();
  assert.match(h.socket.texts().at(-1)!, /too many calls at once/);
});

test('a job that floods has a text of its own: a job has no message to send again', async () => {
  const h = harness();
  h.container.programs = [
    async () => {
      const token = runAddresses(h.container.execs.find((e) => e.argv[0] === 'claude')!).zernio.split('/')[4]!;
      const ask = () => h.container.request(`http://zernio.madison.internal/t/${token}/other`, { method: 'GET' });
      await Promise.all(Array.from({ length: RUN_BURST + 1 }, ask));
      return 1;
    },
  ];
  const result = await h.workspace.runJob('job-1', 'Check the campaigns', SCHEMA);
  assert.equal(result.status, 'failed');
  assert.match(JSON.stringify(result), /too many calls at once in this job\. Later checks run as planned\./);
});

test('a workspace that staff suspend while a run goes: the run stops and the chat says why; a read that fails stops nothing', async () => {
  const message = 'This workspace is suspended.';
  let asked = 0;
  const h = harness({
    limiter: {
      allow: async () => ({ ok: true }),
      mayGoOn: async () => {
        asked += 1;
        if (asked === 1) throw new Error('connection refused');
        return asked < 4 ? { ok: true } : { ok: false, message };
      },
    },
    deps: { stillActiveMs: 5 },
  });
  // A CLI that goes on for a moment after the signal to stop: its addresses are closed already.
  let late = 0;
  h.container.programs = [
    async ({ killed }) => {
      const code = await killed;
      const token = runAddresses(h.container.execs.find((e) => e.argv[0] === 'claude')!).zernio.split('/')[4]!;
      late = (await h.container.request(`http://ai.madison.internal/t/${token}/anthropic/v1/models`, { method: 'GET' })).status;
      return code;
    },
  ];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.equal(late, 421);
  assert.equal(asked, 4, 'nothing asks after the stop');
  assert.equal(h.socket.turns().at(-1), 'error');
  assert.equal(h.socket.texts().at(-1), `notice: ${message}`);
  assert.equal(h.container.running, false);
});

test('a run that prints too much is stopped with a plain text; a very long line of a run is only left out', async () => {
  const h = harness({ deps: { runOutputMax: 4000 } });
  let ended = false;
  h.container.programs = [
    async ({ out, killed }) => {
      out(JSON.stringify({ type: 'user', message: 'x'.repeat(5000) }));
      const code = await killed;
      ended = true;
      return code;
    },
  ];
  await h.send('chat-1', 'Read all');
  await h.settle();
  assert.equal(ended, true);
  assert.equal(h.socket.turns().at(-1), 'error');
  assert.equal(h.socket.texts().at(-1), 'notice: This answer read or wrote too much at once and was stopped. Ask for less in one message.');

  const long = harness();
  long.container.programs = [
    async ({ out }) => {
      out('x'.repeat(9 * 1024 * 1024));
      out(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } }));
      out(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Done.' }));
      return 0;
    },
  ];
  await long.send('chat-1', 'Hi');
  await long.settle();
  assert.ok(
    long.socket.texts().some((text) => text.includes('Done.')),
    long.socket.texts().join(' | '),
  );
});

test('the chats of a workspace store only so much in one day: a turn stops, no new one starts, and the next day goes on', async () => {
  const told: string[] = [];
  const h = harness({
    deps: { storedPerDay: 3000 },
    limiter: { allow: async () => ({ ok: true }), ownCapReached: async (_ws, cap, used, max) => void told.push(`${cap} ${used >= max}`) },
  });
  h.container.programs = [
    async ({ out, killed }) => {
      out(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'y'.repeat(4000) }] } }));
      return killed;
    },
    async () => 0,
  ];
  await h.send('chat-1', 'Write');
  await h.settle();
  assert.match(
    h.socket.texts().at(-1)!,
    /^notice: Stopped: Madison is paused for this workspace because of unusually high use\. Our team was told\. It starts again at \d{4}-\d\d-\d\d 00:00 UTC\./,
  );
  assert.equal(told[0], 'storedChatsPerDay true');
  const starts = h.container.starts.length;
  assert.match((await h.send('chat-2', 'More'))!, /It starts again at 2027-01-16 00:00 UTC\. Write to/);
  assert.equal(h.container.starts.length, starts);
  h.clock.now += 24 * 60 * 60 * 1000;
  assert.equal(await h.send('chat-2', 'More'), null);
  await h.settle();
});

test('a run reads only so much from the brain mount, and all runs of a day too; the person reads why', async () => {
  let begun = 0;
  const h = harness({
    deps: { brainReadsPerRun: 300, brainReadsPerDay: 500 },
    limiter: {
      allow: async () => ({ ok: true }),
      beforeRun: async () => (begun++, { ok: true, deadline: { ms: 60_000, message: 'stop' } }),
    },
  });
  assert.equal(h.workspace.takeBrainReads(200), 0, 'no run, no read');
  const given: number[] = [];
  const reads = async () => {
    for (let i = 0; i < 3; i++) given.push(h.workspace.takeBrainReads(200));
    return 1;
  };
  // The second run ends well all the same: a model call that passed would have cleared its refusal.
  h.container.programs = [
    reads,
    async ({ out }) => {
      await reads();
      for (const line of claudeLines('sess-1', 'done')) out(line);
      return 0;
    },
  ];
  await h.send('chat-1', 'Read');
  await h.settle();
  assert.deepEqual(given, [200, 100, 0]);
  assert.ok(
    h.socket.texts().some((text) => text.includes('read too many files of the brain at once')),
    h.socket.texts().join(' | '),
  );
  // The next run has a new share, up to the day's.
  await h.send('chat-1', 'Again');
  await h.settle();
  assert.deepEqual(given.slice(3), [200, 0, 0]);
  assert.equal(h.socket.turns().at(-1), 'done');
  assert.match(h.socket.texts().at(-1)!, /^notice: Madison is paused for this workspace because of unusually high use\./);
  const starts = h.container.starts.length;
  await h.send('chat-1', 'More');
  await h.settle();
  assert.equal(h.container.starts.length, starts);
  assert.equal(begun, 2, 'nothing of the day is held for a run that does not start');
  assert.match(
    h.socket.texts().at(-1)!,
    /^notice: Madison is paused for this workspace .* It starts again at 2027-01-16 00:00 UTC\. Write to zernio\.com\/support\.$/,
  );
  h.clock.now += 24 * 60 * 60 * 1000;
  h.container.programs = [async () => 0];
  await h.send('chat-1', 'Tomorrow');
  await h.settle();
  assert.equal(h.container.starts.length, starts + 1);
});

test('who may write in a chat: the level of now, and nobody when it cannot be read', async () => {
  let level: keyof typeof RIGHTS | null | 'unread' = 'view';
  const h = harness({
    deps: {
      checkMs: 20,
      rightsOf: async () => {
        if (level === 'unread') throw new Error('connection refused');
        return level && RIGHTS[level];
      },
    },
  });
  const answers: [string | null, number | null][] = [];
  for (level of ['approve', 'chat', 'view', null, 'unread'] as const)
    answers.push([level, (await h.workspace.notAllowedToChat({ userId: 'user-1' }))?.status ?? null]);
  assert.deepEqual(answers, [
    ['approve', null],
    ['chat', null],
    ['view', 403],
    [null, 403],
    ['unread', 503],
  ]);
});

test('no staged ad change is decided in a suspended workspace, nor when its status cannot be read; the list stays open', async () => {
  const id = 'a'.repeat(24);
  const calls: string[] = [];
  let status: 'suspended' | 'unread' = 'suspended';
  let finish!: (code: number) => void;
  const h = harness({
    limiter: {
      allow: async () => ({ ok: true }),
      mayGoOn: async () => {
        if (status === 'unread') throw new Error('connection refused');
        return { ok: false, message: 'This workspace is suspended.' };
      },
    },
    deps: {
      zernioAccess: async () => ({ secret: 'zr-key', source: SOURCE }),
      sameZernio: sameSource,
      adChanges: () => ({
        listStaged: async () => (calls.push('list'), { status: 200, body: { changes: [{ id }] } }),
        campaignsOf: async () => null,
        compare: async () => [],
        together: null,
        results: async () => [],
        decide: async () => (calls.push('decide'), { status: 200, body: { ok: true } }),
      }),
    },
  });
  h.container.programs = [async () => new Promise<number>((resolve) => (finish = resolve))];
  await h.send('chat-1', 'Pause the campaign');
  await new Promise((r) => setTimeout(r, 10));
  const token = runAddresses(h.container.execs.find((e) => e.argv[0] === 'claude')!).zernio.split('/')[4]!;
  assert.equal(await h.workspace.noteStagedChange(token, id), true);
  finish(0);
  await h.settle();
  const decide = () => h.workspace.decideAdChange({ chatId: 'chat-1', changeId: id, decision: 'approve', owner: true });
  assert.deepEqual(await decide(), { status: 403, body: { error: 'This workspace is suspended.' }, asked: false });
  status = 'unread';
  assert.equal((await decide()).status, 503);
  assert.deepEqual(calls, []);
  assert.equal((await h.workspace.adChanges('chat-1')).status, 200);
});

test('the same message sent again while its key is read is one message, one notice, one turn end', async () => {
  let release: (has: boolean) => void = () => {};
  const h = harness({ deps: { hasModelKey: () => new Promise<boolean>((resolve) => (release = resolve)) } });
  h.container.programs = [answers('never')];
  const first = h.workspace.sendMessage({ chatId: 'chat-1', messageId: 'msg-1', text: 'Hi', userEmail: 'a@example.test' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const releaseFirst = release;
  const second = h.workspace.sendMessage({ chatId: 'chat-1', messageId: 'msg-1', text: 'Hi', userEmail: 'a@example.test' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  releaseFirst(false);
  release(false);
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(a, b);
  await h.settle();
  const types = h.socket.sent.filter((e) => e.sessionId === 'chat-1').map((e) => e.type);
  assert.equal(types.filter((t) => t === 'user.message').length, 1);
  assert.equal(types.filter((t) => t === 'error').length, 1);
  assert.equal(types.filter((t) => t === 'turn.completed').length, 1);
});

test("a chat's key check is the chat's own provider; a key that cannot be read lets the run go on", async () => {
  let provider: 'claude' | 'gemini' = 'claude';
  let read: boolean | Error = true;
  const asked: string[] = [];
  const h = harness({
    deps: {
      modelChoice: async () => ({ provider, model: null }),
      hasModelKey: async (_workspaceId, p) => {
        asked.push(p);
        if (read instanceof Error) throw read;
        return read;
      },
    },
  });
  h.container.programs = [answers('one'), answers('two')];
  await h.send('chat-1', 'Hi');
  await h.settle();
  // The owner picks Gemini later: the Claude chat still needs the Anthropic key.
  provider = 'gemini';
  read = new Error('down');
  await h.send('chat-1', 'Again');
  await h.settle();
  assert.deepEqual(asked, ['claude', 'claude']);
  assert.equal(h.container.execs.filter((e) => e.argv[0] === 'claude').length, 2);
  assert.ok(h.logs.some((l) => l.includes('model key was not read')));
});

test('the agent service store keeps small values for the workspace', () => {
  const h = harness();
  h.workspace.storePut('k', 'v');
  assert.equal(h.workspace.storeGet('k'), 'v');
  h.workspace.storePut('k', null);
  assert.equal(h.workspace.storeGet('k'), null);
  assert.throws(() => h.workspace.storePut('k', 'x'.repeat(100_001)), /too large/);
});

test('a restart cuts off a run that was going: it is marked failed, not left running', async () => {
  const sql = fakeSql();
  const first = harness({ deps: { sql } });
  let finish!: (code: number) => void;
  first.container.programs = [async () => new Promise<number>((resolve) => (finish = resolve))];
  await first.send('chat-1', 'Hi');
  await new Promise((r) => setTimeout(r, 10));
  const second = harness({ deps: { sql } });
  assert.ok(
    second.logs.some((line) => /1 run\(s\) cut off by a restart/.test(line)),
    second.logs.join('\n'),
  );
  // Its chat is told, and its turn ends: the browser sends the next message.
  assert.deepEqual(second.socket.turns(), ['error']);
  assert.match(second.socket.texts().at(-1)!, /Madison restarted during this turn/);
  finish(0);
  await first.settle();
});

test('the log line of a restart says what was cut, when the object last lived, how old its isolate is, and that it was not its own', async () => {
  const sql = fakeSql();
  const first = harness({ deps: { sql } });
  let finish!: (code: number) => void;
  first.container.programs = [async () => new Promise<number>((resolve) => (finish = resolve))];
  const running = first.workspace.runJob('job-of-a-customer', 'Check', SCHEMA);
  await new Promise((r) => setTimeout(r, 10));
  const start = first.clock.now;
  first.clock.now = start + 300_000;
  await first.workspace.alarm();
  const now = start + 312_000;
  const lines = (at: number) =>
    harness({ deps: { sql, now: () => at, isolateSince: at - 2_000 } }).logs.filter((line) => /restart/.test(line));
  const [said, later] = [lines(now), lines(now + 1000)];
  finish(0);
  await running;
  assert.deepEqual(said, [
    'workspace ws-test-1: 1 run(s) cut off by a restart: job of 312 s; last sign of life 12 s ago; isolate 2 s old; own restart: no',
  ]);
  assert.deepEqual(later, [], 'said once');
});

test('a storage that does not take the marks of the log line stops neither the alarm, nor a restart of its own, nor the next start', async (t) => {
  // What hangs here never ends: its limits must not hold the test process open.
  const timeout = globalThis.setTimeout;
  t.after(() => {
    globalThis.setTimeout = timeout;
  });
  globalThis.setTimeout = ((...args: Parameters<typeof timeout>) => timeout(...args).unref()) as typeof timeout;
  const store = fakeSql();
  const refused: string[] = [];
  const sql: typeof store = {
    exec(query, ...bindings) {
      const key = String(bindings[0]);
      if (/^(INSERT INTO|DELETE FROM) meta/.test(query) && ['watched_at', 'own_restart'].includes(key)) {
        refused.push(key);
        throw new Error('the storage is full');
      }
      return store.exec(query, ...bindings);
    },
  };
  const first = harness({ deps: { sql } });
  first.container.helper = () => ({ code: 0, never: true });
  await first.send('chat-1', 'Hi');
  await new Promise((r) => timeout(r, 10));
  refused.length = 0;
  first.clock.now += 30_000;
  await first.workspace.alarm();
  assert.deepEqual(refused, ['watched_at']);
  assert.equal(first.alarms.at(-1), first.clock.now + 30_000, 'it keeps watch');
  assert.deepEqual(first.restarts, []);

  first.clock.now += 60 * 60_000;
  await first.workspace.alarm();
  assert.deepEqual(refused, ['watched_at', 'own_restart']);
  assert.deepEqual(first.restarts, ['a run hangs']);
  assert.match(first.logs.join('\n'), /^workspace ws-test-1: a mark for the log is not written: the storage is full$/m);

  refused.length = 0;
  first.container.helper = null;
  const back = harness({
    deps: { sql, container: first.container, now: () => first.clock.now + 1000, randomUUID: () => crypto.randomUUID() },
  });
  assert.deepEqual(refused, ['own_restart']);
  assert.deepEqual(back.socket.turns(), ['error'], 'the chat is told');
  first.container.programs = [answers('Hello')];
  await back.workspace.alarm();
  await back.settle();
  assert.equal(await back.send('chat-2', 'Hi'), null);
  await back.settle();
  assert.equal(back.socket.turns().at(-1), 'done');
});

for (const [what, broken] of Object.entries({
  fails: () => Promise.reject(new Error('no storage')),
  'never answers': () => new Promise<void>(() => {}),
}))
  test(`what hangs ends also when each call to the storage before the restart ${what}`, async (t) => {
    // What hangs here never ends: its limits must not hold the test process open.
    const timeout = globalThis.setTimeout;
    t.after(() => {
      globalThis.setTimeout = timeout;
    });
    globalThis.setTimeout = ((...args: Parameters<typeof timeout>) => timeout(...args).unref()) as typeof timeout;
    const open = timeout(() => {}, 5_000);
    t.after(() => clearTimeout(open));
    const why = what === 'fails' ? ['no storage', 'no storage'] : ['the alarm took too long', 'the sync took too long'];
    const lines = [`workspace ws-test-1: alarm not set: ${why[0]}`, `workspace ws-test-1: the storage is not in step: ${why[1]}`];
    let works = true;
    const deps = { sync: broken, setAlarm: async () => (works ? undefined : broken()), beforeRestartMs: 20 };

    const run = harness({ deps });
    run.container.helper = () => ({ code: 0, never: true });
    await run.send('chat-1', 'Hi');
    await new Promise((r) => timeout(r, 10));
    works = false;
    run.clock.now += 60 * 60_000;
    await run.workspace.alarm();
    assert.deepEqual(run.restarts, ['a run hangs']);
    assert.deepEqual(run.logs.slice(-2), lines);

    const gone = harness({ deps });
    gone.container.running = true;
    gone.container.destroy = () => new Promise<void>(() => {});
    await assert.rejects(gone.workspace.destroy(20), /stopping the runs took too long/);
    assert.deepEqual(gone.restarts, ['the delete hangs']);
    assert.deepEqual(gone.logs.slice(-2), lines);
  });

test('a sandbox left running by a restart is stopped, and its time counted up to the latest end its run could have', async () => {
  const sql = fakeSql();
  const first = harness({ deps: { sql } });
  let finish!: (code: number) => void;
  first.container.programs = [async () => new Promise<number>((resolve) => (finish = resolve))];
  await first.send('chat-1', 'Hi');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(first.container.running, true);
  // The object restarts 30 seconds in; its sandbox still runs.
  const used: number[] = [];
  const limiter = { allow: async () => ({ ok: true as const }), used: async (_ws: string, seconds: number) => void used.push(seconds) };
  const clock = { now: first.clock.now + 30_000 };
  const second = harness({ deps: { sql, container: first.container, now: () => clock.now }, limiter });
  await second.settle();
  assert.equal(first.container.running, false, 'the leftover sandbox is stopped');
  assert.deepEqual(used, [30]);
  finish(0);
  await first.settle();

  // A restart long after a sandbox that nobody saw stop: counted up to its run's cap and the set-up and stop times only.
  const sql2 = fakeSql();
  const third = harness({ deps: { sql: sql2 } });
  let finish2!: (code: number) => void;
  third.container.programs = [async () => new Promise<number>((resolve) => (finish2 = resolve))];
  await third.send('chat-2', 'Hi');
  await new Promise((r) => setTimeout(r, 10));
  const later = { now: third.clock.now + 24 * 60 * 60 * 1000 };
  const fourth = harness({ deps: { sql: sql2, container: third.container, now: () => later.now }, limiter });
  await fourth.settle();
  // TURN_MAX_MS (20 min) + the set-up with its HOME copy (4 min) + the start of the CLI (3 min) + HOME's size and save (4 min)
  // + the brain's copy and staging (6 min) + grace (15 s) + inactivity (2 min).
  assert.equal(used.at(-1), 20 * 60 + 4 * 60 + 3 * 60 + 4 * 60 + 6 * 60 + 15 + 2 * 60);
  finish2(0);
  await third.settle();

  // A leftover found already stopped: counted up to 5 minutes after the hook last saw it, not up to its bound.
  const sql3 = fakeSql();
  const fifth = harness({ deps: { sql: sql3 } });
  let finish3!: (code: number) => void;
  fifth.container.programs = [async () => new Promise<number>((resolve) => (finish3 = resolve))];
  await fifth.send('chat-3', 'Hi');
  await new Promise((r) => setTimeout(r, 10));
  const token = runAddresses(fifth.container.execs.find((e) => e.argv[0] === 'claude')!).zernio.split('/')[4]!;
  fifth.clock.now += 60_000;
  assert.ok(await fifth.workspace.scopeOf(token), 'the hook sees the run one minute in');
  fifth.container.running = false;
  const after = { now: fifth.clock.now + 60 * 60 * 1000 };
  const sixth = harness({ deps: { sql: sql3, container: fifth.container, now: () => after.now }, limiter });
  await sixth.settle();
  assert.equal(used.at(-1), 60 + 5 * 60);
  assert.deepEqual(fifth.container.destroyed, [], 'a stopped sandbox is not stopped again');
  finish3(0);
  await fifth.settle();
});

test("model calls: the run's own address only; the limiter's verdict; tokens counted also after the run ended", async () => {
  const checks: string[] = [];
  const tokens: number[] = [];
  const settled: ({ tokens: number; at: number } | undefined)[] = [];
  let verdict: { ok: true } | { ok: false; message: string; unchecked?: true } = { ok: true };
  const limiter = {
    allow: async () => ({ ok: true as const }),
    canCallModel: async (ws: string, reserve: number) => {
      checks.push(`${ws} ${reserve}`);
      return verdict;
    },
    recordTokens: async (_ws: string, n: number, reserved?: { tokens: number; at: number }) => {
      tokens.push(n);
      settled.push(reserved);
    },
  };
  const h = harness({ limiter });
  let finish!: (code: number) => void;
  h.container.programs = [async () => new Promise<number>((resolve) => (finish = resolve))];
  await h.send('chat-1', 'Hi');
  await new Promise((r) => setTimeout(r, 10));
  const token = runAddresses(h.container.execs.find((e) => e.argv[0] === 'claude')!).zernio.split('/')[4]!;
  assert.deepEqual(await h.workspace.modelAllowed(token, 500), { ok: true });
  assert.deepEqual(await h.workspace.modelAllowed('b'.repeat(64), 500), {
    ok: false,
    message: 'This run of Madison has ended: its addresses no longer work.',
  });
  verdict = { ok: false, message: 'Limit reached' };
  assert.equal((await h.workspace.modelAllowed(token, 500)).ok, false);
  assert.deepEqual(checks, [`${WS} 500`, `${WS} 500`], 'an address that is not the run is refused before the limiter');
  finish(0);
  await h.settle();
  assert.equal(h.logs.filter((line) => /, first AI call \d+/.test(line)).length, 1, 'the log says when the first call was let through');
  await h.workspace.modelUsed(1234.4, { tokens: 5000, at: 9 });
  await h.workspace.modelUsed(0);
  await h.workspace.modelUsed(Number.NaN);
  assert.deepEqual(tokens, [1234, 0], 'a 0 settles a reservation; NaN is dropped');
  assert.deepEqual(settled, [{ tokens: 5000, at: 9 }, undefined], 'the reservation goes to the limiter');
});

test("staged ad changes: the hook keeps them for the run's chat; only that chat lists them, and only an owner decides", async () => {
  const calls: string[] = [];
  const keys: (string | null)[] = ['zr-key'];
  let failing = false;
  const h = harness({
    deps: {
      zernioAccess: async () => ({ secret: keys[0] ?? null, source: SOURCE }),
      sameZernio: sameSource,
      adChanges: (apiKey) => ({
        listStaged: async (only) => {
          if (failing) throw new Error('timeout');
          calls.push(`list ${apiKey} ${(only ?? []).join(',')}`);
          return { status: 200, body: { changes: (only ?? []).map((id) => ({ id })) } };
        },
        campaignsOf: async () => null,
        results: async (confirms) => {
          calls.push(`results ${apiKey} ${confirms.map(({ changeId, jobId }) => `${changeId} ${jobId}`).join(',')}`);
          return confirms.map(({ changeId }) => ({ changeId, state: 'in_progress' as const }));
        },
        compare: async () => [],
        together: null,
        decide: async (changeId, decision, seen) => {
          if (failing) throw new Error('timeout');
          calls.push(`${decision} ${apiKey} ${changeId} ${seen}`);
          return { status: 200, body: { ok: true }, ...(decision === 'approve' ? { change: { id: changeId } } : {}) };
        },
      }),
    },
  });
  const first = 'a'.repeat(24);
  const second = 'b'.repeat(24);
  let finish!: (code: number) => void;
  h.container.programs = [async () => new Promise<number>((resolve) => (finish = resolve))];
  await h.send('chat-1', 'Pause the campaign');
  await new Promise((r) => setTimeout(r, 10));
  const token = runAddresses(h.container.execs.find((e) => e.argv[0] === 'claude')!).zernio.split('/')[4]!;
  assert.equal(await h.workspace.noteStagedChange(token, first), true);
  assert.equal(await h.workspace.noteStagedChange(token, first), true, 'the same change again is kept once');
  assert.equal(await h.workspace.noteStagedChange('c'.repeat(64), second), false, 'another address keeps nothing');
  assert.equal(await h.workspace.noteStagedChange(token, 'not-an-id'), false);
  finish(0);
  await h.settle();
  assert.equal(await h.workspace.noteStagedChange(token, second), false, 'an ended run keeps nothing');

  assert.deepEqual(await h.workspace.adChanges('chat-1'), { status: 200, body: { changes: [{ id: first }], alsoIn: {} } });
  // Another chat staged nothing: Zernio is not even asked.
  assert.deepEqual(await h.workspace.adChanges('chat-2'), { status: 200, body: { changes: [] } });
  assert.deepEqual(calls, [`list zr-key ${first}`]);

  const decide = (over: Partial<Parameters<typeof h.workspace.decideAdChange>[0]>) =>
    h.workspace.decideAdChange({ chatId: 'chat-1', changeId: first, decision: 'approve', owner: true, ...over });
  assert.equal((await decide({ owner: false })).status, 403);
  assert.equal((await decide({ chatId: 'chat-2' })).status, 404, "a change of another chat is not this chat's");
  assert.equal((await decide({ changeId: second })).status, 404);
  assert.equal((await decide({ decision: 'delete' as 'approve' })).status, 400);
  assert.equal((await decide({ owner: false })).asked, false);
  assert.deepEqual(await decide({ seen: 'v1' }), { status: 200, body: { ok: true }, asked: true, change: { id: first } });
  assert.deepEqual(await decide({ decision: 'reject' }), { status: 200, body: { ok: true }, asked: true });
  assert.deepEqual(calls.slice(1), [`approve zr-key ${first} v1`, `reject zr-key ${first} null`]);

  // How confirms stand: only of changes that this chat staged.
  assert.deepEqual(
    await h.workspace.adChangeResults([
      { chatId: 'chat-1', changeId: first, jobId: 'job_1' },
      { chatId: 'chat-2', changeId: first },
      { chatId: 'chat-1', changeId: second },
      { chatId: 'chat-1', changeId: 'not-an-id' },
    ]),
    { results: [{ changeId: first, state: 'in_progress' }] },
  );
  assert.deepEqual(calls.slice(3), [`results zr-key ${first} job_1`]);

  // No Zernio key: a 503 that says so, and no call.
  keys[0] = null;
  assert.deepEqual(await h.workspace.adChangeResults([{ chatId: 'chat-1', changeId: first }]), { results: [] });
  assert.equal((await h.workspace.adChanges('chat-1')).status, 503);
  assert.deepEqual(await decide({}), {
    status: 503,
    body: { error: 'Zernio is not connected for this workspace. Connect it in Settings.' },
    asked: false,
  });
  assert.equal(calls.length, 4);
  // Zernio that does not answer: a 502, and a decision counts as asked (it may have reached the ad network).
  keys[0] = 'zr-key';
  failing = true;
  assert.equal((await h.workspace.adChanges('chat-1')).status, 502);
  assert.deepEqual(await decide({}), {
    status: 502,
    body: { error: 'Zernio did not answer. Read the change again before you decide it again.' },
    asked: true,
  });
  failing = false;

  // A purged chat's changes go with it.
  await h.workspace.purgeChat('chat-1');
  keys[0] = 'zr-key';
  assert.deepEqual(await h.workspace.adChanges('chat-1'), { status: 200, body: { changes: [] } });
});

test('a change that is confirmed again after an outage has no wait of before, also after the object slept', async (t) => {
  const id = 'a'.repeat(24);
  let isOut = true;
  let status = 'staged';
  const change = () => ({
    id,
    operation: 'updateAd',
    status,
    adAccountId: 'act_1',
    accountId: 'login',
    platform: 'tiktok',
    target: { type: 'ad', id: 'ad1', name: 'Shoes' },
    creates: false,
    job: null,
    result: null,
    error: null,
    leftBehind: [],
    createdAt: '2026-01-01T10:00:00.000Z',
    input: { params: {}, query: {}, body: { name: 'Boots' } },
    diff: null,
  });
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    reads += 1;
    if (isOut) throw new TypeError('fetch failed');
    if (!String(input).endsWith(`/ads/changes/${id}`) && init?.method !== 'POST') return new Response('{}', { status: 404 });
    if (init?.method === 'POST') status = 'confirmed';
    return Response.json(change());
  });
  const deps = { sql: fakeSql(), zernioAccess: async () => ({ secret: 'zr-key', source: SOURCE }), sameZernio: sameSource };
  const h = harness({ deps });
  let finish!: (code: number) => void;
  h.container.programs = [async () => new Promise<number>((resolve) => (finish = resolve))];
  await h.send('chat-1', 'Rename the ad');
  await new Promise((r) => setTimeout(r, 10));
  const token = runAddresses(h.container.execs.find((e) => e.argv[0] === 'claude')!).zernio.split('/')[4]!;
  await h.workspace.noteStagedChange(token, id);
  finish(0);
  await h.settle();

  const asked = [{ chatId: 'chat-1', changeId: id }];
  assert.deepEqual(await h.workspace.adChangeResults(asked), { results: [{ changeId: id, state: 'later' }] });
  const before = reads;
  assert.deepEqual(await harness({ deps }).workspace.adChangeResults(asked), { results: [{ changeId: id, state: 'later' }] });
  assert.equal(reads, before, 'the object that slept keeps the wait');
  // Waits that this version cannot read count as none.
  const [kept] = deps.sql.exec("SELECT value FROM meta WHERE key = 'ad_change_result_waits'").toArray();
  deps.sql.exec("UPDATE meta SET value = '{' WHERE key = 'ad_change_result_waits'");
  assert.deepEqual(await harness({ deps }).workspace.adChangeResults(asked), { results: [{ changeId: id, state: 'later' }] });
  assert.ok(reads > before);
  deps.sql.exec("UPDATE meta SET value = ? WHERE key = 'ad_change_result_waits'", kept!.value as string);
  isOut = false;
  const { version } = await wireChangeOf(change(), { readIds: async () => null, readBidding: async () => null });
  const reply = await h.workspace.decideAdChange({
    chatId: 'chat-1',
    changeId: id,
    decision: 'approve',
    owner: true,
    seen: version as string,
  });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  const woken = harness({ deps });
  for (const { workspace } of [h, woken])
    assert.deepEqual(await workspace.adChangeResults(asked), { results: [{ changeId: id, state: 'done' }] });
});

/** Chats that staged ad changes, and a Zernio that the test drives. `campaigns`: what it answers for a change. */
async function stagedChats(
  chats: Record<string, string[]>,
  campaigns: (id: string) => Promise<string[] | null>,
  zernio: { now: ZernioSource | null; staging: ZernioSource | null } = { now: SOURCE, staging: SOURCE },
) {
  const decided: string[] = [];
  const asked: string[] = [];
  const closed = new Set<string>();
  const h = harness({
    deps: {
      othersWaitMs: 30,
      zernioAccess: async () => ({ secret: 'zr-key', source: zernio.now }),
      sameZernio: sameSource,
      adChanges: () => ({
        listStaged: async (only) => ({
          status: 200,
          body: { changes: (only ?? []).filter((id) => !closed.has(id)).map((id) => ({ id, campaignIds: ['111'] })) },
          open: Object.values(chats)
            .flat()
            .filter((id) => !closed.has(id)),
        }),
        campaignsOf: async (id) => {
          asked.push(id);
          return campaigns(id);
        },
        results: async (confirms) => confirms.map(({ changeId: of }) => ({ changeId: of, state: 'done' as const })),
        compare: async () => [],
        together: null,
        // As Zernio answers a discard.
        decide: async (id, decision) => {
          decided.push(`${decision} ${id}`);
          return { status: 204, body: null };
        },
      }),
    },
  });
  for (const [chatId, ids] of Object.entries(chats)) {
    let finish!: (code: number) => void;
    h.container.programs = [async () => new Promise<number>((resolve) => (finish = resolve))];
    const before = h.container.execs.length;
    await h.send(chatId, 'Pause the campaign');
    await new Promise((r) => setTimeout(r, 10));
    const token = runAddresses(h.container.execs.slice(before).find((e) => e.argv[0] === 'claude')!).zernio.split('/')[4]!;
    for (const id of ids) assert.equal(await h.workspace.noteStagedChange(token, id, zernio.staging), true);
    finish(0);
    await h.settle();
  }
  const alsoIn = async () => ((await h.workspace.adChanges('chat-1')).body as { alsoIn?: unknown }).alsoIn;
  return { h, asked, closed, alsoIn, decided };
}
const changeId = (letter: string) => letter.repeat(24);

test('staged ad changes: a change is confirmed only in the Zernio workspace that it was staged in, and can always be discarded', async () => {
  const [first, second] = [changeId('a'), changeId('b')];
  const at = (zernioWorkspaceId: string | null, since: string): ZernioSource => ({ zernioWorkspaceId, since });
  const zernio = { now: SOURCE as ZernioSource | null, staging: SOURCE as ZernioSource | null };
  const { h, decided } = await stagedChats({ 'chat-1': [first, second] }, async () => null, zernio);
  const decide = (id: string, decision: 'approve' | 'reject' = 'approve') =>
    h.workspace.decideAdChange({ chatId: 'chat-1', changeId: id, decision, owner: true });
  // Another workspace, one that nothing names, and a login that changed while its token was renewed.
  for (const now of [at('zw-2', '2026-01-01T00:00:00.000Z'), at(null, '2026-01-01T00:00:00.000Z'), null]) {
    zernio.now = now;
    for (const id of [first, second]) {
      const answer = await decide(id);
      assert.equal(answer.status, 409);
      assert.equal(answer.asked, false);
      assert.match(JSON.stringify(answer.body), /Discard it, and ask Madison to make it again/);
    }
  }
  assert.deepEqual(decided, []);
  zernio.now = at('zw-2', '2026-01-01T00:00:00.000Z');
  assert.equal((await decide(second, 'reject')).status, 204);
  // Connected again with the same workspace, after the change was staged.
  zernio.now = at('zw-1', '2099-01-01T00:00:00.000Z');
  assert.equal((await decide(first)).status, 204);
  assert.deepEqual(decided, [`reject ${second}`, `approve ${first}`]);
});

test('staged ad changes: one with no workspace on file is confirmed only with the login or key that was there before it', async () => {
  const id = changeId('a');
  const zernio = { now: SOURCE as ZernioSource | null, staging: null as ZernioSource | null };
  const { h, decided } = await stagedChats({ 'chat-1': [id] }, async () => null, zernio);
  const decide = () => h.workspace.decideAdChange({ chatId: 'chat-1', changeId: id, decision: 'approve', owner: true });
  zernio.now = { ...SOURCE, since: new Date(h.clock.now + 1).toISOString() };
  assert.equal((await decide()).status, 409);
  const results = async () => (await h.workspace.adChangeResults([{ chatId: 'chat-1', changeId: id }])).results.length;
  assert.equal(await results(), 0, 'another login does not know the change, so it is not asked');
  zernio.now = SOURCE;
  assert.equal(await results(), 1);
  assert.equal((await decide()).status, 204);
  assert.deepEqual(decided, [`approve ${id}`]);
});

test('staged ad changes: one that was staged while the login changed is of no login of now, and can only be discarded', async () => {
  const id = changeId('a');
  const { h, decided } = await stagedChats({ 'chat-1': [id] }, async () => null, {
    now: SOURCE,
    // What the hook says when it read no source for the call.
    staging: { zernioWorkspaceId: null, since: '' },
  });
  const decide = (decision: 'approve' | 'reject') => h.workspace.decideAdChange({ chatId: 'chat-1', changeId: id, decision, owner: true });
  assert.equal((await decide('approve')).status, 409);
  assert.equal((await decide('reject')).status, 204);
  assert.deepEqual(decided, [`reject ${id}`]);
});

test('staged ad changes: a list names the other chats with an open change for the same campaign, and reads each change once', async () => {
  const [own, theirs, both, elsewhere, old] = ['a', 'b', 'c', 'd', 'e'].map(changeId) as [string, string, string, string, string];
  const { h, asked, closed, alsoIn } = await stagedChats(
    { 'chat-1': [own, both], 'chat-2': [theirs, both], 'chat-3': [elsewhere, old] },
    async (id) => (id === theirs || id === old ? ['111', '222'] : ['333']),
  );
  closed.add(old);
  assert.deepEqual(await alsoIn(), { [own]: ['chat-2'], [both]: ['chat-2'] });
  assert.deepEqual([...asked].sort(), [theirs, elsewhere], 'not its own, and none that is not open any more');
  assert.deepEqual(await alsoIn(), { [own]: ['chat-2'], [both]: ['chat-2'] });
  assert.equal(asked.length, 2);
  // Discarded here: it is not named any more, at once.
  await h.workspace.decideAdChange({ chatId: 'chat-2', changeId: theirs, decision: 'reject', owner: true });
  assert.deepEqual(await alsoIn(), {});
  // Nothing of its own is open any more.
  closed.add(own).add(both);
  assert.deepEqual(await h.workspace.adChanges('chat-1'), { status: 200, body: { changes: [] } });
});

test('staged ad changes: the changes of other chats never hold up or break a list, and are read a few at a time', async () => {
  const theirs = ['1', '2', '3', '4', '5', '6'].map(changeId);
  let answer: () => Promise<string[] | null> = async () => null;
  const { h, asked, alsoIn } = await stagedChats({ 'chat-1': [changeId('a')], 'chat-2': theirs }, () => answer());
  assert.deepEqual(await alsoIn(), {}, 'refused');
  assert.equal(asked.length, 4);
  assert.deepEqual(await alsoIn(), {});
  assert.equal(asked.length, 4, 'a failed read is not tried again at once');
  h.clock.now += 61_000;
  answer = async () => Promise.reject(new Error('timeout'));
  assert.deepEqual(await alsoIn(), {}, 'failed');
  assert.equal(asked.length, 5, 'the others wait then too');
  // Slow: no list waits for it, and two lists share it.
  h.clock.now += 61_000;
  const late: (() => void)[] = [];
  answer = () => new Promise((resolve) => late.push(() => resolve(['111'])));
  assert.deepEqual(await Promise.all([alsoIn(), alsoIn()]), [{}, {}]);
  assert.equal(asked.length, 6);
  answer = async () => ['111'];
  late[0]!();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await alsoIn(), { [changeId('a')]: ['chat-2'] }, 'the next list has it');
  assert.equal(new Set(asked).size, 6, 'and reads the rest');
});

test('staged ad changes: changes that Zernio never gives do not keep the other ones from being read', async () => {
  const theirs = ['1', '2', '3', '4', '5'].map(changeId);
  let last = '';
  const { h, asked, alsoIn } = await stagedChats({ 'chat-1': [changeId('a')], 'chat-2': theirs }, async (id) =>
    id === last ? ['111'] : null,
  );
  await alsoIn();
  assert.equal(asked.length, 4);
  // The one that was not tried is the only one that Zernio gives.
  last = theirs.find((id) => !asked.includes(id))!;
  h.clock.now += 61_000;
  assert.deepEqual(await alsoIn(), { [changeId('a')]: ['chat-2'] });
  assert.equal(asked[4], last);
  // The others take turns.
  h.clock.now += 61_000;
  await alsoIn();
  assert.deepEqual(asked.slice(8), [asked[3], asked[5], asked[6], asked[7]]);
});

test('a job answers with the JSON of its structured output, and the CLI gets the result schema', async () => {
  const h = harness();
  h.container.programs = [answersJson({ said: 'ok' })];
  assert.deepEqual(await h.workspace.runJob('job-1', 'Check', SCHEMA), { status: 'done', result: { said: 'ok' } });
  const cli = h.container.execs.find((e) => e.argv[0] === 'claude')!;
  assert.equal(cli.argv[cli.argv.indexOf('--json-schema') + 1], JSON.stringify(SCHEMA));
  assert.equal(cli.stdin, 'Check', 'the prompt as the Workflow built it, with no line added');
});

test('a job runs once: a second call of the same job gets the stored answer, and the agent does not run again', async () => {
  const h = harness();
  h.container.programs = [answersJson({ said: 'first' }), answersJson({ said: 'second' })];
  const first = await h.workspace.runJob('job-1', 'Check', SCHEMA);
  assert.deepEqual(first, { status: 'done', result: { said: 'first' } });
  assert.deepEqual(await h.workspace.runJob('job-1', 'Check', SCHEMA), first);
  assert.equal(h.container.execs.filter((e) => e.argv[0] === 'claude').length, 1);
  // A failure is stored too.
  h.container.programs = [answers('no json')];
  const failed = await h.workspace.runJob('job-2', 'Check', SCHEMA);
  assert.deepEqual(failed, { status: 'failed', error: 'The job ended without a JSON answer.' });
  assert.deepEqual(await h.workspace.runJob('job-2', 'Check', SCHEMA), failed);
});

test('a second call while the job runs answers busy, and a job cut off by a restart is not run again', async () => {
  const h = harness();
  let finish!: (code: number) => void;
  h.container.programs = [
    async ({ out }) => {
      await new Promise<number>((resolve) => (finish = resolve));
      for (const line of claudeLines('sess-j', '', { said: 'late' })) out(line);
      return 0;
    },
  ];
  const running = h.workspace.runJob('job-1', 'Check', SCHEMA);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(await h.workspace.runJob('job-1', 'Check', SCHEMA), { status: 'busy', error: 'This job runs now.' });
  finish(0);
  assert.deepEqual(await running, { status: 'done', result: { said: 'late' } });

  // The object restarted during job-2: it started, has no answer, and no run of it goes on.
  h.sql.exec("INSERT INTO jobs (id, answer, started_at) VALUES ('job-2', NULL, ?)", Date.now());
  const cut = await h.workspace.runJob('job-2', 'Check', SCHEMA);
  assert.equal(cut.status, 'failed');
  assert.match(cut.status === 'failed' ? cut.error : '', /cut off/);
  assert.equal(h.container.execs.filter((e) => e.argv[0] === 'claude').length, 1, 'job-2 never ran');
});

test('a job with a result schema that is not an object is refused before it runs', async () => {
  const h = harness();
  const answer = await h.workspace.runJob('job-1', 'Check', [] as unknown as Record<string, unknown>);
  assert.equal(answer.status, 'not-started');
  assert.equal((await h.workspace.runJob('bad id!', 'Check', SCHEMA)).status, 'not-started');
  assert.equal(h.container.starts.length, 0);
});

test('a job whose sandbox failed before the CLI started is not kept: the agent never ran, so a retry runs it', async () => {
  const h = harness();
  h.mounts.fail = true;
  const first = await h.workspace.runJob('job-1', 'Check', SCHEMA);
  assert.equal(first.status, 'not-started', 'the agent never ran');
  assert.equal(h.container.execs.filter((e) => e.argv[0] === 'claude').length, 0);
  h.mounts.fail = false;
  h.container.programs = [answersJson({ said: 'ok' })];
  assert.deepEqual(await h.workspace.runJob('job-1', 'Check', SCHEMA), { status: 'done', result: { said: 'ok' } });
});

test('a Gemini job: the note and JSON instructions come first, and its answer is the text after the last tool call', async () => {
  const h = harness();
  h.workspace.configure({ provider: 'gemini' });
  const line = (e: Record<string, unknown>) => JSON.stringify(e);
  h.container.programs = [
    async ({ out }) => {
      out(line({ type: 'init', session_id: 'g-1' }));
      out(line({ type: 'message', role: 'assistant', content: 'I check {campaign} first.', delta: true }));
      out(line({ type: 'tool_use', tool_name: 'x', tool_id: 't1', parameters: {} }));
      out(line({ type: 'tool_result', tool_id: 't1', status: 'success' }));
      out(line({ type: 'message', role: 'assistant', content: '{"said":"o', delta: true }));
      out(line({ type: 'message', role: 'assistant', content: 'k"}', delta: true }));
      out(line({ type: 'result', status: 'success' }));
      return 0;
    },
  ];
  assert.deepEqual(await h.workspace.runJob('job-g', 'Check the ads.', SCHEMA), { status: 'done', result: { said: 'ok' } });
  const cli = h.container.execs.find((e) => e.argv[0] === 'gemini')!;
  assert.ok(cli.stdin.startsWith('This is a job, not a chat'), 'the job note first, as madison-agentd');
  assert.ok(cli.stdin.endsWith('\n\nCheck the ads.'));
});

test("a job's CLI and a chat's run in the agent's folder, where the paths of their texts start; a job has none of Madison's tools", async () => {
  const h = harness();
  h.container.programs = [answersJson({ said: 'ok' })];
  await h.workspace.runJob('job-cwd', 'Start from knowledge/data-sources/INDEX.md', SCHEMA);
  await h.send('c-cwd', 'hello');
  await h.settle();
  const clis = h.container.execs.filter((e) => e.argv[0] === 'claude');
  assert.deepEqual(
    clis.map((e) => e.options.cwd),
    ['/workspace', '/workspace'],
  );
  const laid = h.container.execs.filter((e) => e.argv.includes('/opt/madison/cloud/sandbox/agent-folder.mts')).map((e) => e.argv.slice(6));
  assert.deepEqual(laid, [
    ['job', ''],
    ['chat-reads-only', CHAT_TOOLS.join(',')],
  ]);
  // A job changes nothing: its assets are the read-only mount itself.
  assert.equal(h.container.execs.find((e) => e.argv[4]?.includes('cp -R'))!.argv.at(-1), 'link');
});

test('a job the limiter refuses is not-started and not kept: the same job id runs when the limiter allows it', async () => {
  let allow = false;
  const h = harness({ limiter: { allow: async () => (allow ? { ok: true } : { ok: false, message: 'Job limit reached today.' }) } });
  assert.deepEqual(await h.workspace.runJob('job-l', 'Check', SCHEMA), {
    status: 'not-started',
    error: 'Job limit reached today.',
    plain: true,
  });
  assert.equal(h.container.starts.length, 0);
  allow = true;
  h.container.programs = [answersJson({ said: 'ok' })];
  assert.deepEqual(await h.workspace.runJob('job-l', 'Check', SCHEMA), { status: 'done', result: { said: 'ok' } });
});

test('a call of the same job refused by the limiter while the job started meanwhile gets that run, not not-started', async () => {
  const waits: ((answer: { ok: true } | { ok: false; message: string }) => void)[] = [];
  const h = harness({ limiter: { allow: () => new Promise((resolve) => waits.push(resolve)) } });
  h.container.programs = [answersJson({ said: 'ok' })];
  const first = h.workspace.runJob('job-r', 'Check', SCHEMA);
  const second = h.workspace.runJob('job-r', 'Check', SCHEMA);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(waits.length, 2);
  waits[0]!({ ok: true });
  assert.deepEqual(await first, { status: 'done', result: { said: 'ok' } });
  waits[1]!({ ok: false, message: 'Job limit reached today.' });
  assert.deepEqual(await second, { status: 'done', result: { said: 'ok' } });
  assert.equal(h.container.execs.filter((e) => e.argv[0] === 'claude').length, 1);
});

test('a retried call that comes while a job ends, before its answer is kept, gets busy or the answer, never cut off', async () => {
  // The second call's limiter answers k microtasks after the sandbox stops: in the gap between the run's end and the
  // answer kept, among others.
  for (const ok of [true, false])
    for (let k = 0; k < 30; k++) {
      const waits: ((answer: { ok: true } | { ok: false; message: string }) => void)[] = [];
      const h = harness({ limiter: { allow: () => new Promise((resolve) => waits.push(resolve)) } });
      h.container.programs = [answersJson({ said: 'ok' })];
      const destroy = h.container.destroy.bind(h.container);
      h.container.destroy = async (...args: Parameters<typeof destroy>) => {
        void (async () => {
          for (let i = 0; i < k; i++) await Promise.resolve();
          waits[1]!(ok ? { ok: true } : { ok: false, message: 'refused' });
        })();
        return destroy(...args);
      };
      const first = h.workspace.runJob('job-r', 'Check', SCHEMA);
      const second = h.workspace.runJob('job-r', 'Check', SCHEMA);
      await new Promise((resolve) => setTimeout(resolve, 0));
      waits[0]!({ ok: true });
      assert.deepEqual(await first, { status: 'done', result: { said: 'ok' } });
      const answer = await second;
      assert.ok(answer.status === 'busy' || answer.status === 'done', `ok=${ok} k=${k}: ${JSON.stringify(answer)}`);
      assert.deepEqual(await h.workspace.runJob('job-r', 'Check', SCHEMA), { status: 'done', result: { said: 'ok' } });
    }
});

test('a job whose CLI never started frees its id; a later run of it stays busy for a third call until its answer', async () => {
  // The second call's limiter answers k microtasks after the first call deleted its row: its run starts while the first
  // call still ends. A third call during that run must get busy, never cut off.
  for (let k = 0; k < 12; k++) {
    const waits: ((answer: { ok: true } | { ok: false; message: string }) => void)[] = [];
    let calls = 0;
    const h = harness({
      limiter: { allow: () => (calls++ < 2 ? new Promise((resolve) => waits.push(resolve)) : Promise.resolve({ ok: true })) },
    });
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const held: Program = async ({ out }) => {
      await gate;
      for (const line of claudeLines('sess-j', '', { said: 'ok' })) out(line);
      return 0;
    };
    h.mounts.fail = true;
    // The object's store (private): the test acts at the moment the first call deletes its row.
    const store = (h.workspace as unknown as { store: { forgetJob(id: string): void } }).store;
    const forget = store.forgetJob.bind(store);
    store.forgetJob = (id: string) => {
      forget(id);
      h.mounts.fail = false;
      h.container.programs = [held];
      void (async () => {
        for (let i = 0; i < k; i++) await Promise.resolve();
        waits[1]!({ ok: true });
      })();
    };
    const first = h.workspace.runJob('job-x', 'Check', SCHEMA);
    const second = h.workspace.runJob('job-x', 'Check', SCHEMA);
    await new Promise((resolve) => setTimeout(resolve, 0));
    waits[0]!({ ok: true });
    assert.equal((await first).status, 'not-started', `k=${k}`);
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    const third = await h.workspace.runJob('job-x', 'Check', SCHEMA);
    open();
    assert.deepEqual(await second, { status: 'done', result: { said: 'ok' } }, `k=${k}`);
    assert.ok(third.status === 'busy' || third.status === 'done', `k=${k}: ${JSON.stringify(third)}`);
  }
});

test('a Stop while the sandbox starts keeps the agent from starting at all', async () => {
  const h = harness();
  h.container.programs = [answers('should not run')];
  assert.equal(await h.send('chat-1', 'Hi'), null);
  h.workspace.interruptChat('chat-1');
  await h.settle();
  assert.equal(h.container.execs.filter((e) => e.argv[0] === 'claude').length, 0, 'the CLI never ran');
  assert.deepEqual(h.socket.turns(), ['running', 'interrupted']);
  assert.equal(h.container.running, false);
});

test('a message sent again with the same id is the stored one: no second message and no second turn', async () => {
  const h = harness();
  h.container.programs = [answers('ok'), answers('again')];
  const message = { chatId: 'chat-1', messageId: 'm-same', text: 'Hi', userEmail: 'staff@example.com' };
  const first = await h.workspace.sendMessage(message);
  assert.ok(first.ok);
  // While the turn runs, and after it ended: the same answer, never a 409 or a new turn.
  assert.deepEqual(await h.workspace.sendMessage(message), first);
  await h.settle();
  assert.deepEqual(await h.workspace.sendMessage(message), first);
  await h.settle();
  assert.equal(h.socket.of('user.message').length, 1);
  assert.equal(h.limiterCalls.length, 1);
  assert.equal(h.container.execs.filter((e) => e.argv[0] === 'claude').length, 1);
});

test("a chat that keeps an older provider runs that provider's default model, not the new choice's", async () => {
  let choice: { provider: 'claude' | 'codex' | 'gemini'; model: string | null } = { provider: 'claude', model: 'claude-x' };
  const h = harness({ deps: { modelChoice: async () => choice } });
  h.container.programs = [answers('ok'), answers('ok')];
  await h.send('chat-1', 'Hi');
  await h.settle();
  choice = { provider: 'codex', model: 'gpt-x' };
  await h.send('chat-1', 'And?');
  await h.settle();
  const [first, second] = h.container.execs.filter((e) => e.argv[0] === 'claude');
  assert.ok(first!.argv.includes('claude-x'), first!.argv.join(' '));
  assert.ok(!second!.argv.includes('gpt-x') && !second!.argv.includes('claude-x'), second!.argv.join(' '));
});

test('a deleted chat closes its cards unanswered and does not go on', async () => {
  const h = harness();
  h.container.programs = [callsTool(ASK, { name: 'Team A' })];
  await h.send('chat-1', 'Make a group');
  await h.settle();
  const card = h.socket.cards()[0]!;
  h.workspace.closeChat('chat-1');
  assert.deepEqual(h.socket.closed(), ['expired']);
  assert.deepEqual(h.socket.turns(), ['running', 'parked', 'interrupted']);
  assert.equal(h.answer(card.id, true, undefined, 'user-1'), 'This card is already closed.');
  await h.settle();
  assert.equal(h.container.starts.length, 1, 'no sandbox started after the delete');
  assert.equal(h.upstream.got.length, 0);
});

/** The turn events of one chat: running, parked, done, error or interrupted. */
const turnsOf = (h: ReturnType<typeof harness>, chatId: string): string[] =>
  h.socket.sent.flatMap((e) => {
    if (e.sessionId !== chatId) return [];
    const p = e.payload as Record<string, unknown>;
    if (e.type === 'session.status')
      return p.status === 'running' ? ['running'] : p.status === 'waiting' ? ['parked'] : p.status === 'idle' ? ['idle'] : [];
    if (e.type === 'turn.completed') return [p.status === 'success' ? 'done' : String(p.status)];
    return [];
  });

test('a deleted chat whose answered card waits behind another run ends its turn, and never goes on', async () => {
  const h = harness();
  let finish!: (code: number) => void;
  h.container.programs = [callsTool(ASK, { name: 'Team A' }), async () => new Promise<number>((resolve) => (finish = resolve))];
  await h.send('chat-1', 'Make a group');
  await h.settle();
  const card = h.socket.cards()[0]!;
  assert.equal(await h.send('chat-2', 'Something long'), null);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.answer(card.id, true, undefined, 'user-1'), null, 'the Allow is taken; chat-1 waits for chat-2');
  h.workspace.closeChat('chat-1');
  assert.deepEqual(turnsOf(h, 'chat-1'), ['running', 'parked', 'interrupted', 'idle']);
  finish(0);
  await h.settle();
  assert.equal(h.container.execs.filter((e) => e.argv[0] === 'claude').length, 2, 'chat-1 did not go on');
  assert.equal(h.upstream.got.length, 0);
});

test('a chat deleted while its parked run still saves HOME ends its turn, not waiting', async () => {
  const h = harness({ deps: { homeCopyMs: 30 } });
  h.container.programs = [callsTool(ASK, { name: 'Team A' })];
  h.backups.hangBackup = true;
  await h.send('chat-1', 'Make a group');
  for (let i = 0; i < 50 && h.socket.cards().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(h.socket.cards().length, 1);
  h.workspace.closeChat('chat-1');
  await h.settle();
  assert.deepEqual(h.socket.closed(), ['expired']);
  assert.deepEqual(turnsOf(h, 'chat-1'), ['running', 'interrupted', 'idle']);
});

test('a chat answered before a restart goes on after it, on the alarm', async (t) => {
  const sql = fakeSql();
  const first = harness({ deps: { sql } });
  let finish!: (code: number) => void;
  first.container.programs = [callsTool(ASK, { name: 'Team A' }), async () => new Promise<number>((resolve) => (finish = resolve))];
  await first.send('chat-1', 'Make a group');
  await first.settle();
  const card = first.socket.cards()[0]!;
  await first.send('chat-2', 'Something long');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(first.answer(card.id, true, undefined, 'user-1'), null);
  t.after(async () => {
    finish(0);
    await first.settle();
  });
  // The object restarts while chat-2 runs: chat-1's Allow has not gone on yet.
  let n = 0;
  const second = harness({
    deps: {
      sql,
      randomHex: () => `f${(++n).toString(16).padStart(63, '0')}`,
      randomUUID: () => `00000000-0000-4000-9000-${(++n).toString().padStart(12, '0')}`,
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(second.alarms.length, 1);
  assert.deepEqual(turnsOf(second, 'chat-2'), ['error', 'idle']);
  assert.deepEqual(turnsOf(second, 'chat-1'), []);
  second.container.programs = [answers('done after the restart')];
  await second.workspace.alarm();
  await second.settle();
  assert.deepEqual(turnsOf(second, 'chat-1'), ['running', 'done', 'idle']);
});

test('while a run goes the alarm keeps watch, with nobody there; an idle object sets none and starts no sandbox', async () => {
  const h = harness();
  let go!: () => void;
  const gate = new Promise<void>((resolve) => (go = resolve));
  h.container.programs = [async ({ out }) => (await gate, claudeLines('sess-1', 'Hello').forEach((line) => out(line)), 0)];
  await h.send('chat-1', 'Hi');
  await new Promise((r) => setTimeout(r, 10));
  // Each alarm sets the next one, within the 70 seconds after which a quiet object can be put away.
  for (let round = 1; round <= 5; round++) {
    assert.equal(h.alarms.length, round);
    assert.equal(h.alarms.at(-1)! - h.clock.now, 30_000);
    h.clock.now = h.alarms.at(-1)!;
    await h.workspace.alarm();
  }
  go();
  await h.settle();
  assert.deepEqual(h.socket.turns(), ['running', 'done']);
  // The alarm that was set for the run comes once more, finds nothing, and is the last one.
  const set = h.alarms.length;
  h.clock.now = h.alarms.at(-1)!;
  await h.workspace.alarm();
  assert.equal(h.alarms.length, set);
  assert.equal(h.container.starts.length, 1);
  assert.equal(h.container.running, false);
});

test('one alarm for a card and a run: the earliest wins, and the end of the card is not lost', async () => {
  const h = harness();
  let go!: () => void;
  const gate = new Promise<void>((resolve) => (go = resolve));
  h.container.programs = [
    callsTool(ASK, { name: 'Team A' }),
    async ({ out }) => (await gate, claudeLines('s', 'x').forEach((l) => out(l)), 0),
  ];
  await h.send('chat-1', 'Make a group');
  await h.settle();
  const ends = h.clock.now + 24 * 60 * 60 * 1000;
  // Another chat runs while the card waits.
  await h.send('chat-2', 'Hi');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.alarms.at(-1)! - h.clock.now, 30_000);
  go();
  await h.settle();
  h.clock.now = h.alarms.at(-1)!;
  await h.workspace.alarm();
  assert.equal(h.alarms.at(-1), ends, 'with no run left it is set for the card');
  h.clock.now = ends;
  await h.workspace.alarm();
  assert.deepEqual(h.socket.closed(), ['expired']);
});

test('an object lost in the middle of a turn comes back by its alarm: the text stays, and the chat says that the turn stopped', async () => {
  const sql = fakeSql();
  let gone!: (code: number) => void;
  const lost = new Promise<number>((resolve) => (gone = resolve));
  const first = harness({ deps: { sql } });
  first.container.programs = [
    async ({ out }) => {
      out(claudeLines('sess-1', 'I looked at two of the five campaigns.')[0]!);
      out(claudeLines('sess-1', 'I looked at two of the five campaigns.')[1]!);
      return lost;
    },
  ];
  await first.send('chat-1', 'How are my ads?');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(first.alarms.length, 1, 'the alarm is in the storage of the object: it comes also when the object is gone');
  // Nobody opens the chat: only the alarm starts the object again.
  const back = harness({ deps: { sql, container: first.container, now: () => first.alarms[0]! } });
  await back.workspace.alarm();
  await back.settle();
  assert.equal(first.container.running, false, 'the sandbox that was left is stopped');
  const set = back.alarms.length;
  await back.workspace.alarm();
  assert.equal(back.alarms.length, set, 'and nothing keeps the object awake');
  const page = new FakeSocket();
  back.workspace.replay(page, 'chat-1', 0);
  assert.deepEqual(page.texts(), [
    'user: How are my ads?',
    'assistant: I looked at two of the five campaigns.',
    'notice: Madison restarted during this turn, so it stopped. Send your message again.',
  ]);
  assert.equal(page.turns().at(-1), 'error');
  // In the test the lost object is still there, with the timers of its turn: it ends, so that the test process can end.
  gone(137);
  await first.settle();
});

test('a run that hangs ends its object, also with a page open, and the next alarm frees the workspace', async (t) => {
  // What hangs here never ends, and its time limits are minutes of the real clock: they must not hold the test process open.
  const timeout = globalThis.setTimeout;
  t.after(() => {
    globalThis.setTimeout = timeout;
  });
  globalThis.setTimeout = ((...args: Parameters<typeof timeout>) => timeout(...args).unref()) as typeof timeout;
  const sql = fakeSql();
  const first = harness({ deps: { sql } });
  first.container.helper = () => ({ code: 0, never: true });
  await first.send('chat-1', 'Hi');
  await new Promise((r) => timeout(r, 10));
  // Its set-up hangs. No run that goes well is ended: 20 minutes for the turn, and 35 for all that can be around it.
  const from = first.clock.now;
  while (first.restarts.length === 0 && first.alarms.length < 200) {
    first.clock.now = first.alarms.at(-1)!;
    await first.workspace.alarm();
    // An open page asks the object something all the time.
    await first.workspace.adChanges('chat-1');
  }
  assert.deepEqual(first.restarts, ['a run hangs']);
  const minutes = (first.clock.now - from) / 60_000;
  assert.ok(minutes > 55 && minutes < 56, String(minutes));
  assert.equal(first.alarms.at(-1)! - first.clock.now, 1000, 'it comes back at once');
  first.container.helper = null;
  const back = harness({
    deps: { sql, container: first.container, now: () => first.alarms.at(-1)!, randomUUID: () => crypto.randomUUID() },
  });
  assert.match(back.logs.join('\n'), /cut off by a restart: chat of \d+ s; .*; own restart: a run hangs$/m);
  first.container.programs = [answers('Hello')];
  await back.workspace.alarm();
  await back.settle();
  assert.equal(await back.send('chat-2', 'Hi'), null, 'not busy any more');
  await back.settle();
  assert.equal(back.socket.turns().at(-1), 'done');
});

test('a chat that could not go on from its card yet keeps the alarm near, also with the card of another chat far away', async () => {
  const h = harness();
  h.container.programs = [callsTool(ASK, { name: 'A' }), callsTool(ASK, { name: 'B' }, 'sess-2'), answers('Went on')];
  await h.send('chat-1', 'one');
  await h.settle();
  await h.send('chat-2', 'two');
  await h.settle();
  // Its answer is stored, and the object restarts before the chat goes on. The first alarm after that fails.
  h.sql.exec("UPDATE cards SET status = 'allowed' WHERE chat_id = 'chat-1'");
  const exec = h.sql.exec.bind(h.sql);
  h.sql.exec = (query, ...bindings) => {
    if (/approvals/.test(query)) throw new Error('disk full');
    return exec(query, ...bindings);
  };
  await assert.rejects(h.workspace.alarm(), /disk full/);
  h.sql.exec = exec;
  assert.equal(h.alarms.at(-1)! - h.clock.now, 30_000, 'not at the end of the other card');
  await h.workspace.alarm();
  await h.settle();
  assert.ok(h.socket.texts().includes('assistant: Went on'));
});

test('an alarm that fails does not come again at once', async () => {
  const h = harness();
  h.container.programs = [callsTool(ASK, { name: 'Team A' })];
  await h.send('chat-1', 'Make a group');
  await h.settle();
  h.clock.now += 25 * 60 * 60 * 1000;
  const exec = h.sql.exec.bind(h.sql);
  h.sql.exec = (query, ...bindings) => {
    if (/^UPDATE cards/.test(query)) throw new Error('disk full');
    return exec(query, ...bindings);
  };
  await assert.rejects(h.workspace.alarm(), /disk full/);
  assert.equal(h.alarms.at(-1)! - h.clock.now, 30_000);
  h.sql.exec = exec;
  await h.workspace.alarm();
  assert.deepEqual(h.socket.closed(), ['expired']);
});

// ---- The delete of the workspace (destroy) ----

test('the delete stops a running turn and its sandbox at once: no HOME and no brain edit is saved, and nothing starts after it', async () => {
  const h = harness();
  let late: Response | null = null;
  h.container.programs = [
    async ({ exec, request, killed, out }) => {
      out(claudeLines('sess-1', '')[0]!);
      const { zernio } = runAddresses(exec);
      const code = await killed;
      // A call that the CLI still makes after the kill reaches no one: its address is closed, or its sandbox is gone.
      late = await request(zernio, { method: 'POST', body: toolCall(READ, {}), headers: { 'content-type': 'application/json' } }).catch(
        () => null,
      );
      return code;
    },
  ];
  await h.send('chat-1', 'Something long');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.container.running, true);
  await h.workspace.destroy();
  assert.equal(h.container.running, false);
  assert.deepEqual(h.container.signals, [9]);
  assert.equal(late, null);
  assert.deepEqual(h.upstream.got, [], 'nothing reached Zernio or a model');
  assert.ok(!h.backups.calls.some((call) => call.startsWith('backup')), h.backups.calls.join(', '));
  assert.equal(h.socket.turns().at(-1), 'interrupted');

  const starts = h.container.starts.length;
  assert.equal(await h.send('chat-1', 'Again'), 'This workspace is being deleted.');
  assert.deepEqual(await h.workspace.runJob('job-1', 'Do it', SCHEMA), {
    status: 'not-started',
    error: 'This workspace is being deleted.',
    plain: true,
  });
  await h.workspace.alarm();
  await h.settle();
  assert.equal(h.container.starts.length, starts);
  // A delete that stopped halfway is run again.
  await h.workspace.destroy();
});

test('the delete ends a job too, and a chat whose card is answered does not go on', async () => {
  const h = harness();
  h.container.programs = [callsTool(ASK, { name: 'Team A' }), async ({ killed }) => killed];
  await h.send('chat-1', 'Make a group');
  await h.settle();
  const card = h.socket.cards()[0]!;
  const job = h.workspace.runJob('job-1', 'Do it', SCHEMA);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.container.running, true);
  const upstream = h.upstream.got.length;
  const gone = h.workspace.destroy();
  h.answer(card.id, true, undefined, 'user-1');
  await gone;
  assert.notEqual((await job).status, 'done');
  await h.settle();
  assert.equal(h.container.running, false);
  assert.equal(h.container.starts.length, 2, 'the chat and the job, and no third sandbox');
  assert.equal(h.upstream.got.length, upstream);
});

test('a turn whose limits are still checked when the delete comes starts no sandbox', async () => {
  let go!: () => void;
  const checked = new Promise<void>((resolve) => (go = resolve));
  const h = harness({
    limiter: {
      allow: async () => ({ ok: true }),
      beforeRun: async () => {
        await checked;
        return { ok: true, deadline: { ms: 60_000, message: '' } };
      },
    },
  });
  h.container.programs = [answers('never')];
  await h.send('chat-1', 'Hi');
  await new Promise((r) => setTimeout(r, 10));
  const gone = h.workspace.destroy();
  go();
  await gone;
  await h.settle();
  assert.equal(h.container.starts.length, 0);
});

test('the delete waits until the sandbox time is counted, and says so when a run does not end', async () => {
  const used: number[] = [];
  const h = harness({
    limiter: {
      allow: async () => ({ ok: true }),
      used: async (_ws: string, seconds: number) => {
        await new Promise((r) => setTimeout(r, 5));
        used.push(seconds);
      },
    },
  });
  h.container.programs = [async ({ killed }) => killed];
  await h.send('chat-1', 'Hi');
  await new Promise((r) => setTimeout(r, 10));
  h.clock.now += 30_000;
  await h.workspace.destroy();
  assert.deepEqual(used, [30]);

  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const stuck = harness({
    limiter: {
      allow: async () => ({ ok: true }),
      beforeRun: async () => {
        await held;
        return { ok: true, deadline: { ms: 60_000, message: '' } };
      },
    },
  });
  await stuck.send('chat-1', 'Hi');
  await new Promise((r) => setTimeout(r, 10));
  await assert.rejects(stuck.workspace.destroy(20), /stopping the runs took too long/);
  release();
  await stuck.workspace.destroy();
  await stuck.settle();
});

test('a sandbox stop that never answers does not hold the delete for ever, and the next try works', async () => {
  const h = harness();
  h.container.running = true;
  const destroy = h.container.destroy.bind(h.container);
  h.container.destroy = () => new Promise<void>(() => {});
  await assert.rejects(h.workspace.destroy(20), /stopping the runs took too long/);
  assert.deepEqual(h.restarts, ['the delete hangs']);
  assert.equal(h.alarms.at(-1)! - h.clock.now, 1000, 'the fresh object starts also when nobody tries again');
  h.container.destroy = destroy;
  await h.workspace.destroy(1000);
  assert.equal(h.container.running, false);
});

test('the delete waits for images that are still being saved, also after their message was refused, and saves none after it', async () => {
  const kept: string[] = [];
  let write!: () => void;
  const r2 = new Promise<void>((resolve) => (write = resolve));
  const chatImages: ChatImagesLike = {
    typeOf: () => 'image/png',
    save: async (_ws, _chat, message) => {
      await r2;
      kept.push(message);
    },
    read: async () => null,
    drop: async () => {},
  };
  const h = harness({ deps: { chatImages, imageMs: 20 } });
  const send = (messageId: string) =>
    h.workspace.sendMessage({ chatId: 'chat-1', messageId, text: 'Look', images: [new Uint8Array(9)], userEmail: 'staff@example.com' });
  const late = await send('m1');
  assert.ok(!late.ok && late.status === 503);
  const inTime = send('m2');
  await new Promise((r) => setTimeout(r, 1));
  let ended = false;
  const gone = h.workspace.destroy().then(() => (ended = true));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(ended, false);
  write();
  await gone;
  assert.deepEqual(kept, ['m1', 'm2'], 'all of it is there for the delete of the files, which comes next');
  assert.deepEqual(await inTime, { ok: false, status: 409, message: 'This workspace is being deleted.' });
  assert.ok(!(await send('m3')).ok);
  assert.equal(kept.length, 2);
  assert.equal(h.container.starts.length, 0);
});

test('a short model call that the delete meets reaches no provider', async () => {
  let choose!: () => void;
  const chosen = new Promise<void>((resolve) => (choose = resolve));
  const h = harness({ deps: { modelChoice: async () => (await chosen, { provider: 'claude', model: null }) } });
  const title = h.workspace.writeTitle({ text: 'Why did the cost jump?' });
  await h.workspace.destroy();
  assert.equal(h.workspace.deleted, true);
  choose();
  assert.equal((await title).ok, false);
  assert.deepEqual(h.upstream.got, []);
});

test('a model call whose tokens are still checked when the delete comes is not sent', async () => {
  let go!: () => void;
  const checked = new Promise<void>((resolve) => (go = resolve));
  const h = harness({ limiter: { allow: async () => ({ ok: true }), canCallModel: async () => (await checked, { ok: true }) } });
  const title = h.workspace.writeTitle({ text: 'Why did the cost jump?' });
  await new Promise((r) => setTimeout(r, 10));
  await h.workspace.destroy();
  go();
  assert.equal((await title).ok, false);
  assert.deepEqual(h.upstream.got, []);
});

test('a message, a title and a job that wait while the storage goes read that the workspace is deleted, or fail in words', async () => {
  let choose!: () => void;
  const chosen = new Promise<void>((resolve) => (choose = resolve));
  const h = harness({ deps: { modelChoice: async () => (await chosen, { provider: 'claude', model: null }) } });
  const waiting = [h.send('chat-1', 'Hi'), h.workspace.writeTitle({ text: 'Why did the cost jump?' })] as const;
  const job = assert.rejects(h.workspace.runJob('job-1', 'Do it', SCHEMA), /This workspace is being deleted/);
  await new Promise((r) => setTimeout(r, 10));
  await h.workspace.destroy();
  // As index.ts does next.
  const tables = h.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").toArray();
  for (const { name } of tables) h.sql.exec(`DROP TABLE "${name}"`);
  choose();
  assert.equal(await waiting[0], 'This workspace is being deleted.');
  assert.equal((await waiting[1]).ok, false);
  await job;
  assert.equal(h.container.starts.length, 0);
});

test('the export reads every event of a chat, in parts, and those of no other chat', async () => {
  const h = harness();
  // The object's own store, on the harness's database.
  const store = (h.workspace as unknown as { store: Store }).store;
  const text = 'x'.repeat(400_000);
  for (let index = 0; index < 30; index += 1) store.addEvent('chat-1', 'message.done', { index, text }, h.clock.now);
  store.addEvent('chat-2', 'message.done', { index: 0 }, h.clock.now);
  const parts: number[] = [];
  const seen: unknown[] = [];
  for (let after = 0; ;) {
    const part = h.workspace.chatEvents('chat-1', after);
    if (part.length === 0) break;
    parts.push(part.length);
    seen.push(...part.map((event) => event.payload.index));
    after = part.at(-1)!.seq;
  }
  assert.deepEqual(
    seen,
    Array.from({ length: 30 }, (_, index) => index),
  );
  assert.ok(parts.length > 1 && Math.max(...parts) <= 16, `one answer stays small: ${parts.join(', ')}`);
  assert.deepEqual(h.workspace.chatEvents('../chat-1', 0), []);
});
