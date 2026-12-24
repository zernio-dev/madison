// A cloud chat's brain edits: each chat run gets a fresh writable copy of the brain with its own staged
// files on top; after the run, what it changed in the four folders is staged in R2 (outside the brain) and the chat's
// card is told; the app takes the staged files to publish them, and the decision clears them. The sandbox's brain
// folder is simulated here: the copy, the hash list, `cat`, and the staged files written back.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { cardFiles } from '../src/brain-copy.ts';
import { FOLDER_SCRIPT } from '../src/config.ts';
import type { BrainEditsLike } from '../src/ports.ts';
import { claudeLines, harness, type Program, WS } from './fakes.ts';

// The core's side, loaded as index.ts bundles it; by a built path (as limits.test.ts does), so that this project's type
// check does not take in the core's files, which the core checks with its own settings.
type Bucket = {
  objects: Map<string, { data: Uint8Array }>;
  put(key: string, data: Uint8Array, options?: { customMetadata?: Record<string, string> }): Promise<unknown>;
};
type Staged = Awaited<ReturnType<BrainEditsLike['staged']>>;
type Core = {
  brainBase(bucket: Bucket, ws: string): ReturnType<BrainEditsLike['base']>;
  readChatStaged(bucket: Bucket, ws: string, chat: string): Promise<Staged>;
  stageChat(bucket: Bucket, ws: string, chat: string, input: Parameters<BrainEditsLike['stage']>[2]): ReturnType<BrainEditsLike['stage']>;
  stagedPaths(bucket: Bucket, ws: string, chat: string): ReturnType<BrainEditsLike['paths']>;
  stagedCard(bucket: Bucket, ws: string, chat: string): ReturnType<BrainEditsLike['card']>;
  dropChatStaged(bucket: Bucket, ws: string, chat: string, ifVersion?: string): Promise<boolean>;
  pruneChatStaged(bucket: Bucket, ws: string, chat: string, signal?: AbortSignal): Promise<void>;
};
const store = '../../../packages/core/madison/brain/store/';
const { brainBase, readChatStaged, stageChat, stagedCard, stagedPaths, dropChatStaged, pruneChatStaged } = (await import(
  `${store}chat-staged.ts`
)) as Core;
const { FakeR2 } = (await import(`${store}__tests__/fake-r2.ts`)) as { FakeR2: new () => Bucket };

/** The agent's folder, where skills are in `.claude/skills/`; the brain keeps them in `skills/`. */
const FOLDER = '/workspace/';
const text = (s: string) => new TextEncoder().encode(s);
const sha = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

/** The R2 side as index.ts wires it, over a fake bucket. */
const editsOver = (bucket: Bucket): BrainEditsLike => ({
  base: (ws) => brainBase(bucket, ws),
  staged: (ws, chat) => readChatStaged(bucket, ws, chat),
  stage: (ws, chat, input) => stageChat(bucket, ws, chat, input),
  paths: (ws, chat) => stagedPaths(bucket, ws, chat),
  card: (ws, chat) => stagedCard(bucket, ws, chat),
  drop: (ws, chat, ifVersion) => dropChatStaged(bucket, ws, chat, ifVersion),
  prune: (ws, chat, signal) => pruneChatStaged(bucket, ws, chat, signal),
});

/** A brain in the bucket (with each file's SHA-256, as the store writes it). */
async function brainIn(bucket: Bucket, files: Record<string, string>) {
  for (const [path, data] of Object.entries(files))
    await bucket.put(`ws/${WS}/brain/${path}`, text(data), { customMetadata: { sha256: sha(data) } });
}

/** A harness whose sandbox has a brain folder: the read-only mount (the bucket) and a writable copy of it. */
function brainHarness(
  opts: { apart?: true; failCopy?: boolean; hangCopy?: boolean; hangRead?: boolean; failStage?: boolean; failLay?: boolean } = {},
) {
  const bucket = new FakeR2();
  const edits = editsOver(bucket);
  if (opts.failStage) edits.stage = async () => Promise.reject(new Error('R2 is down'));
  const h = harness({ apart: opts.apart, deps: { brainEdits: edits, brainCopyMs: opts.hangCopy || opts.hangRead ? 50 : 10_000 } });
  /** The agent's folder in the sandbox, by the brain's paths: null while a run has its texts only (nothing of it is staged). */
  const sandbox = { copy: null as Map<string, Uint8Array> | null, copies: 0 };
  const mount = () => {
    const files = new Map<string, Uint8Array>();
    const prefix = `ws/${WS}/brain/`;
    for (const [key, object] of bucket.objects) if (key.startsWith(prefix)) files.set(key.slice(prefix.length), object.data);
    return files;
  };
  const rel = (path: string) => (path.startsWith(FOLDER) ? path.slice(FOLDER.length).replace(/^\.claude\/skills\//, 'skills/') : null);
  const agentPath = (path: string) => path.replace(/^skills\//, '.claude/skills/');
  h.container.helper = (argv, _stdin, raw) => {
    const script = argv[0] === 'sh' ? (argv[2] ?? '') : argv[2] === 'sh' ? (argv[4] ?? '') : '';
    if (argv.includes(FOLDER_SCRIPT)) return { code: opts.failLay ? 1 : 0 };
    if (script.includes('cp -R')) {
      if (argv.at(-1) === 'link') {
        sandbox.copy = null;
        return { code: 0 };
      }
      if (opts.failCopy) return { code: 1 };
      if (opts.hangCopy) return { code: 0, never: true };
      sandbox.copy = mount();
      sandbox.copies += 1;
      return { code: 0 };
    }
    if (script.includes('cat > "$2"')) {
      const path = rel(argv[5] ?? '');
      if (!sandbox.copy || !path) return { code: 1 };
      sandbox.copy.set(path, raw);
      return { code: 0 };
    }
    if (script.includes('sha256sum -z')) {
      const list = [...(sandbox.copy ?? mount())].map(([path, data]) => `${sha(data)}  ./${agentPath(path)}\0`).join('');
      return { code: 0, out: text(list) };
    }
    if (argv[0] === 'rm' && argv[1] === '-f') {
      const path = rel(argv[3] ?? '');
      if (sandbox.copy && path) sandbox.copy.delete(path);
      return { code: 0 };
    }
    if (script.includes('cat -- "$1"')) {
      if (opts.hangRead) return { code: 0, never: true };
      const path = rel(argv[4] ?? '');
      const data = path ? sandbox.copy?.get(path) : undefined;
      return data ? { code: 0, out: data } : { code: 1 };
    }
    return undefined;
  };
  return { h, bucket, sandbox, brainEdits: edits };
}

/** A CLI that changes the copy (path to new text, or null to remove it), then answers. */
const edits =
  (
    sandbox: { copy: Map<string, Uint8Array> | null },
    changes: Record<string, string | null>,
    seen?: (copy: Map<string, string>) => void,
  ): Program =>
  async ({ out }) => {
    if (seen) seen(new Map([...(sandbox.copy ?? new Map())].map(([p, d]) => [p, new TextDecoder().decode(d)])));
    for (const [path, data] of Object.entries(changes)) {
      if (!sandbox.copy) throw new Error('the brain is read-only here');
      if (data === null) sandbox.copy.delete(path);
      else sandbox.copy.set(path, text(data));
    }
    for (const line of claudeLines('sess-1', 'Done.')) out(line);
    return 0;
  };

test('a chat run edits a copy of the brain; the changes in the four folders are staged and the card is told', async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'CLAUDE.md': '# Acme\n', 'knowledge/a.md': 'one\n', 'knowledge/old.md': 'x\n' });
  h.container.programs = [
    edits(sandbox, { 'knowledge/a.md': 'one\ntwo\n', 'knowledge/new.md': 'new\n', 'knowledge/old.md': null, 'madison.yaml': 'k: v\n' }),
  ];
  assert.equal(await h.send('chat-1', 'Build the brain'), null);
  await h.settle();

  assert.deepEqual(h.socket.turns(), ['running', 'done']);
  const staged = h.socket.of('session.staged');
  assert.equal(staged.length, 1);
  const files = (staged[0]!.payload as { files: { path: string; status: string }[] }).files;
  assert.deepEqual(
    files.map((f) => `${f.path} ${f.status}`),
    ['knowledge/a.md modified', 'knowledge/new.md added', 'knowledge/old.md deleted'],
  );
  // The brain itself is unchanged until a person publishes; the settings file was never staged.
  assert.equal(new TextDecoder().decode(bucket.objects.get(`ws/${WS}/brain/knowledge/a.md`)!.data), 'one\n');
  assert.ok(![...bucket.objects.keys()].some((k) => k.includes('chat-staged') && k.endsWith('madison.yaml')));

  // The Brain step reads the same files; the app takes them to publish, then tells the object.
  const run = await h.workspace.brainRun('chat-1');
  assert.ok(run.ok);
  assert.equal(run.status, 'idle');
  assert.equal(run.staged.length, 3);
  assert.equal(run.version, (staged[0]!.payload as { version: string }).version);
  // Its turns and its last words go with it: the app shows them for a build that has no file, or that failed.
  assert.ok(run.last.every(({ type }) => ['user.message', 'error', 'assistant.message', 'turn.completed'].includes(type)));
  assert.deepEqual(run.last.at(-1), { type: 'turn.completed', payload: { status: 'success', result: null } });
  const taken = await h.workspace.stagedBrain('chat-1');
  assert.ok(taken.ok);
  assert.deepEqual(new Map(taken.files).get('knowledge/new.md'), text('new\n'));
  const decided = await h.workspace.stagedBrainDecided('chat-1', {
    decision: 'approve',
    userEmail: 'member@example.com',
    id: 'v-1',
    version: taken.version,
    files: taken.entries.map((e) => e.path),
  });
  assert.ok(decided.ok);
  assert.equal(await readChatStaged(bucket, WS, 'chat-1'), null, 'the staged files are gone');
  const committed = h.socket.of('session.committed')[0]!.payload as Record<string, unknown>;
  assert.equal(committed.approvedBy, 'member@example.com');
  assert.equal(committed.sha, null, 'a version of the brain, not a git commit');
  assert.equal(committed.version, 'v-1');
  assert.equal((await h.workspace.stagedBrain('chat-1')).ok, false, 'nothing is left to publish');
  // One line of the log says where the time went: numbers only.
  const steps = ['sandbox asked', 'sandbox up', 'sandbox ready', 'brain copied', 'folder ready', 'agent started', 'first word'];
  const line = new RegExp(
    `^run [\\w-]+: ms from its start: ${steps.map((step) => `${step} \\d+`).join(', ')}; brain: \\d+ files, \\d+ bytes$`,
  );
  assert.equal(h.logs.filter((one) => line.test(one)).length, 1);
  assert.equal(h.logs.filter((one) => one.includes('ms from its start')).length, 1);
});

test('a decision names the staged set of the card: for another one, the card gets the set as it is now', async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'CLAUDE.md': '# Acme\n', 'knowledge/a.md': 'one\n' });
  h.container.programs = [
    edits(sandbox, { 'knowledge/a.md': 'two\n' }),
    edits(sandbox, { 'knowledge/b.md': 'b\n', 'CLAUDE.md': null }),
    edits(sandbox, {}),
  ];
  const cards = () => h.socket.of('session.staged').map((e) => e.payload as { files: { path: string }[]; version: string });
  await h.send('chat-1', 'one');
  await h.settle();
  await h.send('chat-1', 'two');
  await h.settle();
  const [first, second] = cards();
  assert.ok(first!.version && second!.version && first!.version !== second!.version);
  assert.deepEqual(
    second!.files.map((f) => f.path),
    ['knowledge/a.md', 'knowledge/b.md'],
    'CLAUDE.md is not removed',
  );
  assert.match(JSON.stringify(h.socket.of('error').at(-1)!.payload), /CLAUDE\.md stays in the brain/);

  const now = await h.workspace.stagedBrain('chat-1', second!.version);
  assert.ok(now.ok && now.version === second!.version);
  assert.equal(cards().length, 2, 'the card has this set already');
  for (const shown of [first!.version, null]) {
    const taken = await h.workspace.stagedBrain('chat-1', shown);
    assert.ok(taken.ok && taken.version === second!.version);
    assert.deepEqual(cards().at(-1), second);
  }
  assert.equal(cards().length, 4);

  // Published by a person while a newer set was staged: that set stays, and its card comes back after the decision.
  await h.workspace.stagedBrainDecided('chat-1', {
    decision: 'approve',
    userEmail: 'member@example.com',
    id: 'v-1',
    version: first!.version,
    files: ['knowledge/a.md'],
  });
  await h.settle();
  assert.equal(cards().length, 5);
  assert.ok(Number(h.socket.of('session.staged').at(-1)!.seq) > Number(h.socket.of('session.committed').at(-1)!.seq));

  // Decided in one tab, then pressed in another that still shows it: that card gets empty.
  const { version } = second!;
  const files = ['knowledge/a.md', 'knowledge/b.md'];
  await h.workspace.stagedBrainDecided('chat-1', { decision: 'reject', userEmail: 'member@example.com', version, files });
  assert.equal((await h.workspace.stagedBrain('chat-1', version)).ok, false);
  assert.deepEqual(cards().at(-1), { files: [], version: null });
});

test('the next run of a chat goes on from its staged files; another chat in the same sandbox never sees them', async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  const seen: Map<string, string>[] = [];
  h.container.programs = [
    edits(sandbox, { 'knowledge/a.md': 'mine\n' }),
    edits(sandbox, { 'knowledge/b.md': 'b\n' }, (copy) => seen.push(copy)),
    edits(sandbox, {}, (copy) => seen.push(copy)),
  ];
  await h.send('chat-1', 'one');
  await h.settle();
  await h.send('chat-1', 'two');
  await h.settle();
  await h.send('chat-2', 'other');
  await h.settle();

  assert.equal(sandbox.copies, 3, 'a fresh copy for each run');
  assert.equal(seen[0]!.get('knowledge/a.md'), 'mine\n', "chat-1's second run starts from its staged file");
  assert.equal(seen[1]!.get('knowledge/a.md'), 'one\n', 'chat-2 sees the brain, not what chat-1 staged');
  const one = await readChatStaged(bucket, WS, 'chat-1');
  assert.deepEqual(
    one?.entries.map((e) => e.path),
    ['knowledge/a.md', 'knowledge/b.md'],
  );
  assert.equal(await readChatStaged(bucket, WS, 'chat-2'), null);
  assert.equal(h.socket.of('session.staged').length, 2, 'chat-2 changed nothing and had nothing staged');
});

test('plan mode: the plan sees what the chat staged and stages nothing; a turn put into plan mode keeps the edits from before', async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  const mode = (permissionMode: 'plan' | 'default') => h.workspace.setChatMode({ chatId: 'chat-1', permissionMode });
  const seen: Map<string, string>[] = [];
  h.container.programs = [
    async (ctx) => {
      sandbox.copy!.set('knowledge/a.md', text('mine\n'));
      mode('plan');
      await new Promise((resolve) => setTimeout(resolve, 50));
      return edits(sandbox, { 'knowledge/late.md': 'late\n' })(ctx);
    },
    edits(sandbox, { 'knowledge/planned.md': 'no\n' }, (copy) => seen.push(copy)),
    async (ctx) => {
      mode('default');
      return edits(sandbox, {})(ctx);
    },
  ];
  const stagedNow = async () => (await readChatStaged(bucket, WS, 'chat-1'))?.entries.map((e) => e.path);
  await h.send('chat-1', 'edit');
  await h.settle();
  assert.deepEqual(await stagedNow(), ['knowledge/a.md']);
  await h.send('chat-1', 'plan');
  await h.settle();
  assert.equal(seen[0]!.get('knowledge/a.md'), 'mine\n');
  assert.deepEqual(await stagedNow(), ['knowledge/a.md']);
  assert.deepEqual(
    h.socket.texts().filter((line) => /can only read the brain/.test(line)),
    [],
  );
  // Out of plan mode in the middle of a turn: its folder keeps no edit, and the person reads so.
  await h.send('chat-1', 'plan more');
  await h.settle();
  assert.equal(h.socket.texts().filter((line) => /can only read the brain in this turn/.test(line)).length, 1);
});

test('a chat that goes into plan mode while its folder is made stages nothing of that turn', async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  const helper = h.container.helper!;
  h.container.helper = (argv, ...rest) => {
    if (argv.some((part) => part.includes('cp -R'))) h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
    return helper(argv, ...rest);
  };
  h.container.programs = [edits(sandbox, { 'knowledge/a.md': 'two\n' })];
  await h.send('chat-1', 'edit');
  await h.settle();
  assert.equal(sandbox.copies, 1);
  assert.equal(await readChatStaged(bucket, WS, 'chat-1'), null);
});

test('a job that starts and ends while a chat runs leaves the chat its brain edits', async () => {
  const { h, bucket, sandbox } = brainHarness({ apart: true });
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  let go!: () => void;
  const gate = new Promise<void>((resolve) => (go = resolve));
  const edit = edits(sandbox, { 'knowledge/a.md': 'one\ntwo\n' });
  h.container.programs = [async (ctx) => (await gate, edit(ctx))];
  h.jobContainer.programs = [async ({ out }) => (claudeLines('sess-j', '', { said: 'x' }).forEach((line) => out(line)), 0)];
  await h.send('chat-1', 'Edit');
  await new Promise((resolve) => setTimeout(resolve, 10));
  const schema = { type: 'object', properties: { said: { type: 'string' } } };
  assert.equal((await h.workspace.runJob('job-1', 'Check', schema)).status, 'done');
  go();
  await h.settle();
  const run = await h.workspace.brainRun('chat-1');
  assert.deepEqual(run.ok && run.staged.map((file) => file.path), ['knowledge/a.md']);
});

test('a reject drops the staged files and says so; a purge of the chat drops them too', async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  h.container.programs = [edits(sandbox, { 'knowledge/a.md': 'two\n' })];
  await h.send('chat-1', 'edit');
  await h.settle();
  const decided = await h.workspace.stagedBrainDecided('chat-1', {
    decision: 'reject',
    userEmail: 'x@example.com',
    files: ['knowledge/a.md'],
  });
  assert.ok(decided.ok);
  assert.deepEqual(h.socket.of('session.discarded')[0]!.payload, { files: ['knowledge/a.md'], discardedBy: 'x@example.com' });
  assert.equal(await readChatStaged(bucket, WS, 'chat-1'), null);

  await h.send('chat-1', 'again');
  await h.settle();
  assert.ok(await readChatStaged(bucket, WS, 'chat-1'));
  h.workspace.closeChat('chat-1');
  const purged = await h.workspace.purgeChat('chat-1');
  assert.ok(purged.ok);
  await h.settle();
  assert.equal([...bucket.objects.keys()].filter((k) => k.includes('chat-staged')).length, 0);
});

test('a copy that fails leaves the chat the texts of the brain, its edits are not kept, and the run goes on', async () => {
  const { h, bucket, sandbox } = brainHarness({ failCopy: true });
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  h.container.programs = [
    async ({ out }) => {
      for (const line of claudeLines('sess-1', sandbox.copy ? 'writable' : 'read-only')) out(line);
      return 0;
    },
  ];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.equal(h.socket.texts()[0], 'user: Hi');
  assert.match(h.socket.texts()[1]!, /^notice: Madison can only read the brain in this turn/, 'the person is told');
  assert.equal(h.socket.texts()[2], 'assistant: read-only');
  // And so is the agent: its instructions do not say that its edits are kept.
  assert.ok(h.container.execs.some((e) => e.argv.includes(FOLDER_SCRIPT) && e.argv.includes('chat-reads-only')));
  const cli = h.container.execs.find((e) => e.argv[0] === 'claude')!;
  assert.match(cli.argv[cli.argv.indexOf('--append-system-prompt') + 1]!, /In this turn you can only read them/);
  assert.ok(h.logs.some((l) => /no writable brain copy/.test(l)));
  assert.equal(h.socket.of('session.staged').length, 0);
});

test('the staged files are refused while the chat runs; ids are checked', async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => (release = resolve));
  h.container.programs = [
    async ({ out }) => {
      sandbox.copy?.set('knowledge/a.md', text('two\n'));
      await hold;
      for (const line of claudeLines('sess-1', 'Done.')) out(line);
      return 0;
    },
  ];
  await h.send('chat-1', 'edit');
  // Until the CLI runs.
  for (let i = 0; i < 100; i++) {
    const run = await h.workspace.brainRun('chat-1');
    if (run.ok && run.status === 'running') break;
    await new Promise((r) => setTimeout(r, 1));
  }
  const busy = await h.workspace.stagedBrain('chat-1');
  assert.equal(busy.ok, false);
  assert.equal(!busy.ok && busy.status, 409);
  release();
  await h.settle();
  assert.ok((await h.workspace.stagedBrain('chat-1')).ok);
  for (const bad of ['../x', 'a/b', '']) {
    assert.equal((await h.workspace.brainRun(bad)).ok, false);
    assert.equal((await h.workspace.stagedBrain(bad)).ok, false);
  }
});

test("a staged removal is laid on the next run's copy, and a copy or a read that hangs ends at the deadline", async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n', 'knowledge/b.md': 'b\n' });
  const seen: Map<string, string>[] = [];
  h.container.programs = [edits(sandbox, { 'knowledge/b.md': null }), edits(sandbox, {}, (copy) => seen.push(copy))];
  await h.send('chat-1', 'remove b');
  await h.settle();
  await h.send('chat-1', 'again');
  await h.settle();
  assert.equal(seen[0]!.has('knowledge/b.md'), false, "the chat's removal is on its copy");
  assert.deepEqual(
    (await readChatStaged(bucket, WS, 'chat-1'))?.entries.map((e) => `${e.path} ${e.status}`),
    ['knowledge/b.md deleted'],
  );

  const hung = brainHarness({ hangCopy: true });
  await brainIn(hung.bucket, { 'knowledge/a.md': 'one\n' });
  hung.h.container.programs = [edits(hung.sandbox, {})];
  assert.equal(await hung.h.send('chat-1', 'Hi'), null);
  await hung.h.settle();
  assert.ok(hung.h.logs.some((l) => /no writable brain copy \(brain copy took too long\)/.test(l)));
  assert.deepEqual(hung.h.socket.turns(), ['running', 'done'], 'the run goes on with the read-only brain');
});

test('a page that is not plain text is not kept, and the chat names it', async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  h.container.programs = [edits(sandbox, { 'knowledge/a.md': 'two\n', 'knowledge/b.md': 'a\0b' })];
  await h.send('chat-1', 'edit');
  await h.settle();
  const said = h.socket.texts().join('\n');
  assert.match(said, /Not kept: knowledge\/b\.md\. A page of the brain must be plain UTF-8 text\./);
  assert.doesNotMatch(said, /too many wait already/);
  assert.deepEqual(
    (await readChatStaged(bucket, WS, 'chat-1'))!.entries.map(({ path }) => path),
    ['knowledge/a.md'],
  );
});

test("a run's changed file that cannot be read in time is skipped; a staging that fails is the chat's notice", async () => {
  const slow = brainHarness({ hangRead: true });
  await brainIn(slow.bucket, { 'knowledge/a.md': 'one\n' });
  slow.h.container.programs = [edits(slow.sandbox, { 'knowledge/a.md': 'two\n' })];
  await slow.h.send('chat-1', 'edit');
  await slow.h.settle();
  assert.ok(slow.h.socket.texts().some((t) => /could not keep this turn's brain edits/.test(t)));
  assert.equal(await readChatStaged(slow.bucket, WS, 'chat-1'), null);

  const down = brainHarness({ failStage: true });
  await brainIn(down.bucket, { 'knowledge/a.md': 'one\n' });
  down.h.container.programs = [edits(down.sandbox, { 'knowledge/a.md': 'two\n' })];
  await down.h.send('chat-1', 'edit');
  await down.h.settle();
  assert.deepEqual(down.h.socket.turns(), ['running', 'done'], 'the turn itself is done');
  assert.ok(down.h.socket.texts().some((t) => /could not keep this turn's brain edits/.test(t)));
  assert.ok(down.h.logs.some((l) => /brain edits not staged \(R2 is down\)/.test(l)));
  assert.equal(down.h.socket.of('session.staged').length, 0, 'nothing is staged, so there is no card');
});

test('a staging that stops after it wrote the set still shows that set: the card before it publishes nothing', async () => {
  const { h, bucket, sandbox, brainEdits } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  const cards = () => h.socket.of('session.staged').map((e) => e.payload as { files: { path: string }[]; version: string });
  const { stage } = brainEdits;
  h.container.programs = [
    edits(sandbox, { 'knowledge/a.md': 'two\n' }),
    edits(sandbox, { 'knowledge/b.md': 'b\n' }),
    edits(sandbox, { 'knowledge/c.md': 'c\n' }),
  ];
  await h.send('chat-1', 'one');
  await h.settle();
  brainEdits.stage = async (...args) => {
    await stage(...args);
    throw new Error('R2 is slow');
  };
  await h.send('chat-1', 'two');
  await h.settle();
  const [before, now] = cards();
  assert.deepEqual(
    now!.files.map((f) => f.path),
    ['knowledge/a.md', 'knowledge/b.md'],
  );
  assert.equal(now!.version, (await readChatStaged(bucket, WS, 'chat-1'))!.version);
  assert.notEqual(before!.version, now!.version);
  assert.ok(h.socket.texts().some((t) => /could not check this turn's brain edits. The card shows what was kept/.test(t)));
  assert.ok(!h.socket.texts().some((t) => /could not keep/.test(t)));

  // The card cannot be made now either: the old one stays, and a decision on it gets the version of now.
  const { card } = brainEdits;
  brainEdits.card = async () => Promise.reject(new Error('R2 is slow'));
  await h.send('chat-1', 'three');
  await h.settle();
  assert.equal(cards().length, 2);
  brainEdits.card = card;
  const taken = await h.workspace.stagedBrain('chat-1', now!.version);
  assert.ok(taken.ok && taken.version !== now!.version);
  assert.equal(cards().at(-1)!.version, taken.version);
});

test('a decision drops only the set the person saw: a turn that staged again keeps its new edits, less what was published', async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  h.container.programs = [edits(sandbox, { 'knowledge/a.md': 'two\n' }), edits(sandbox, { 'knowledge/c.md': 'c\n' })];
  await h.send('chat-1', 'edit a');
  await h.settle();
  const taken = await h.workspace.stagedBrain('chat-1');
  assert.ok(taken.ok);
  // The app publishes a.md; meanwhile another turn of the chat stages c.md over a.md.
  await h.send('chat-1', 'add c');
  await h.settle();
  await brainIn(bucket, { 'knowledge/a.md': 'two\n' });
  const decided = await h.workspace.stagedBrainDecided('chat-1', {
    decision: 'approve',
    userEmail: 'member@example.com',
    id: 'v-2',
    version: taken.version,
    files: ['knowledge/a.md'],
  });
  assert.ok(decided.ok);
  assert.deepEqual(
    (await readChatStaged(bucket, WS, 'chat-1'))?.entries.map((e) => e.path),
    ['knowledge/c.md'],
  );
  // A reject of an old set leaves the new one too.
  const rejected = await h.workspace.stagedBrainDecided('chat-1', {
    decision: 'reject',
    userEmail: 'member@example.com',
    version: taken.version,
    files: ['knowledge/a.md'],
  });
  assert.ok(rejected.ok);
  assert.deepEqual(
    (await readChatStaged(bucket, WS, 'chat-1'))?.entries.map((e) => e.path),
    ['knowledge/c.md'],
  );
});

test('while a turn runs, an Approve only tells the chat (its staging leaves out what was published) and a Reject waits', async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => (release = resolve));
  h.container.programs = [
    edits(sandbox, { 'knowledge/a.md': 'two\n' }),
    async ({ out }) => {
      sandbox.copy?.set('knowledge/c.md', text('c\n'));
      await hold;
      for (const line of claudeLines('sess-1', 'Done.')) out(line);
      return 0;
    },
  ];
  await h.send('chat-1', 'edit a');
  await h.settle();
  const taken = await h.workspace.stagedBrain('chat-1');
  assert.ok(taken.ok);
  await h.send('chat-1', 'add c');
  for (let i = 0; i < 100; i++) {
    const run = await h.workspace.brainRun('chat-1');
    if (run.ok && run.status === 'running') break;
    await new Promise((r) => setTimeout(r, 1));
  }
  // The app published a.md; the object is told while the turn runs.
  await brainIn(bucket, { 'knowledge/a.md': 'two\n' });
  const reject = await h.workspace.stagedBrainDecided('chat-1', {
    decision: 'reject',
    userEmail: 'm@example.com',
    version: taken.version,
    files: [],
  });
  assert.equal(!reject.ok && reject.status, 409);
  const approve = await h.workspace.stagedBrainDecided('chat-1', {
    decision: 'approve',
    userEmail: 'm@example.com',
    id: 'v-3',
    version: taken.version,
    files: ['knowledge/a.md'],
  });
  assert.ok(approve.ok);
  assert.equal(h.socket.of('session.committed').length, 1);
  assert.ok(await readChatStaged(bucket, WS, 'chat-1'), 'nothing changed in R2 while the turn runs');
  release();
  await h.settle();
  assert.deepEqual(
    (await readChatStaged(bucket, WS, 'chat-1'))?.entries.map((e) => e.path),
    ['knowledge/c.md'],
  );
});

test('an Approve during a turn whose staging does not run: what was published leaves the set once the turn ends', async () => {
  const { h, bucket, sandbox, brainEdits } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => (release = resolve));
  h.container.programs = [
    edits(sandbox, { 'knowledge/a.md': 'two\n' }),
    async ({ out }) => {
      await hold;
      for (const line of claudeLines('sess-1', 'Done.')) out(line);
      return 0;
    },
  ];
  await h.send('chat-1', 'edit a');
  await h.settle();
  const taken = await h.workspace.stagedBrain('chat-1');
  assert.ok(taken.ok);
  brainEdits.stage = async () => Promise.reject(new Error('R2 is down'));
  await h.send('chat-1', 'go on');
  for (let i = 0; i < 100; i++) {
    const run = await h.workspace.brainRun('chat-1');
    if (run.ok && run.status === 'running') break;
    await new Promise((r) => setTimeout(r, 1));
  }
  await brainIn(bucket, { 'knowledge/a.md': 'two\n' });
  const approve = await h.workspace.stagedBrainDecided('chat-1', {
    decision: 'approve',
    userEmail: 'm@example.com',
    id: 'v-3',
    version: taken.version,
    files: ['knowledge/a.md'],
  });
  assert.ok(approve.ok);
  release();
  await h.settle();
  assert.equal(await readChatStaged(bucket, WS, 'chat-1'), null);
});

test('the brain copy of a run whose sandbox stopped by itself is never the base of a later run', async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  h.container.programs = [
    edits(sandbox, { 'knowledge/a.md': 'two\n' }),
    async () => {
      h.container.running = false;
      return 0;
    },
  ];
  await h.send('chat-1', 'edit');
  await h.settle();
  // The sandbox stops by itself during the second run: no staging, and its copy is gone.
  await h.send('chat-1', 'again');
  await h.settle();
  // The third run fails in its set-up, before its copy: its new sandbox has nothing of the brain yet.
  const helper = h.container.helper!;
  h.container.helper = (argv, stdin, raw) => {
    if (argv[0] !== 'mkdir') return helper(argv, stdin, raw);
    sandbox.copy = new Map();
    return { code: 1 };
  };
  await h.send('chat-1', 'third');
  await h.settle();
  assert.deepEqual(
    (await readChatStaged(bucket, WS, 'chat-1'))?.entries.map((e) => `${e.path} ${e.status}`),
    ['knowledge/a.md modified'],
  );
});

for (const by of ['the end of the turn', 'plan mode in the turn'] as const)
  test(`a restart while the edits of an answer are kept (${by}): the chat says that some can be missing, and the turn ends well`, async () => {
    const { h, bucket, sandbox, brainEdits } = brainHarness();
    await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
    let staging!: () => void;
    const reached = new Promise<void>((resolve) => (staging = resolve));
    brainEdits.stage = () => (staging(), new Promise(() => {}));
    const edit = edits(sandbox, { 'knowledge/a.md': 'two\n' });
    h.container.programs = [
      async (ctx) => {
        const code = await edit(ctx);
        if (by === 'plan mode in the turn') h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
        return code;
      },
    ];
    await h.send('chat-1', 'edit a');
    await reached;
    // The run ends, and its end waits for that staging.
    await new Promise((resolve) => setTimeout(resolve, 20));
    harness({ deps: { sql: h.sql } });
    const last = h.sql.exec("SELECT type, payload FROM events WHERE type IN ('error', 'turn.completed') ORDER BY seq").toArray();
    assert.deepEqual(
      last.map((row) => row.type),
      ['error', 'turn.completed'],
    );
    assert.match(String(last[0]!.payload), /restarted right after this answer/);
    assert.match(String(last[1]!.payload), /"status":"success"/);
  });

test('a sandbox that stops by itself at the end of an answer: the chat says that edits can be lost', async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  const edit = edits(sandbox, { 'knowledge/a.md': 'two\n' });
  h.container.programs = [
    async (ctx) => {
      const code = await edit(ctx);
      h.container.running = false;
      return code;
    },
  ];
  await h.send('chat-1', 'edit a');
  await h.settle();
  assert.equal(h.socket.texts().filter((text) => /those changes are lost/.test(text)).length, 1);
  assert.equal(await readChatStaged(bucket, WS, 'chat-1'), null);
});

test('a staging that still reads files when its sandbox stops by itself ends before the next run starts', async () => {
  const { h, bucket, brainEdits } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  let end!: () => void;
  brainEdits.stage = () => new Promise((resolve) => (end = () => resolve({ files: [], skipped: [], lost: false, changed: false })));
  h.container.programs = [
    async () => {
      h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
      // The staging of plan mode has started, then the sandbox stops.
      await new Promise((resolve) => setTimeout(resolve, 20));
      h.container.running = false;
      return 0;
    },
  ];
  await h.send('chat-1', 'edit');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(await h.send('chat-2', 'Hi'), null);
  assert.equal(h.container.starts.length, 1);
  end();
  await h.settle();
  assert.equal(h.container.starts.length, 2);
});

test('a run whose folder has no instructions does not start: Madison never goes on as a plain agent program', async () => {
  const { h, bucket } = brainHarness({ failLay: true });
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  h.container.programs = [async () => assert.fail('the CLI started')];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.match(h.socket.texts().at(-1)!, /^notice: Madison could not start this answer/);
  assert.equal(h.container.running, false);
});

test('a chat that changes a skill stages it at its path in the brain, and gets it back at its path in the folder', async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'skills/own/SKILL.md': 'one\n' });
  const seen: Map<string, string>[] = [];
  h.container.programs = [edits(sandbox, { 'skills/own/SKILL.md': 'two\n' }), edits(sandbox, {}, (copy) => seen.push(copy))];
  await h.send('chat-1', 'edit the skill');
  await h.settle();
  assert.deepEqual(
    (await readChatStaged(bucket, WS, 'chat-1'))?.entries.map((e) => `${e.path} ${e.status}`),
    ['skills/own/SKILL.md modified'],
  );
  await h.send('chat-1', 'again');
  await h.settle();
  assert.equal(seen[0]!.get('skills/own/SKILL.md'), 'two\n');
  assert.ok(h.container.execs.some((e) => e.argv.at(-1) === '/workspace/.claude/skills/own/SKILL.md'));
});

test('the Brain step gets the paths and states, with no diff', async () => {
  const { h, bucket, sandbox } = brainHarness();
  await brainIn(bucket, { 'knowledge/a.md': 'one\n' });
  h.container.programs = [edits(sandbox, { 'knowledge/a.md': 'two\n' })];
  assert.deepEqual(await h.workspace.brainRun('chat-1'), { ok: true, status: 'queued', staged: [], version: null, last: [] });
  // Of the message only its start: it says that the turn built the brain.
  await h.send('chat-1', `/company-brain https://shop.example/ ${'x'.repeat(5_000)}`);
  await h.settle();
  const run = await h.workspace.brainRun('chat-1');
  assert.ok(run.ok);
  const { last, version, ...rest } = run;
  assert.ok(Array.isArray(last) && version);
  assert.deepEqual(last[0], { type: 'user.message', payload: { text: '/company-brain https://shop.example/ xxx' } });
  assert.deepEqual(rest, {
    ok: true,
    status: 'idle',
    staged: [{ path: 'knowledge/a.md', status: 'modified', additions: 0, deletions: 0, diff: '' }],
  });
});

test("the chat's card keeps its event under the row limit: past the budget, a note stands in for a diff", () => {
  const file = (path: string, size: number) => ({ path, status: 'added' as const, additions: 1, deletions: 0, diff: 'x'.repeat(size) });
  const shown = cardFiles([file('a.md', 1_500_000), file('b.md', 300_000), file('c.md', 200_000), file('d.md', 10)]);
  assert.deepEqual(
    shown.map((f) => f.diff.length),
    [shown[0]!.diff.length, 300_000, 200_000, 10],
  );
  // The big one gives way, also when it comes first.
  assert.match(shown[0]!.diff, /diff left out/);
  // A diff of quotes counts as JSON counts it (each one escaped).
  const quoted = cardFiles([file('a.md', 0), { ...file('q.md', 0), diff: '"'.repeat(1_000_000) }]);
  assert.match(quoted[1]!.diff, /diff left out/);
  // 1000 files of the longest paths and big diffs: every file is listed, and the event stays under 2 MB.
  const many = cardFiles(Array.from({ length: 1000 }, (_, i) => file(`knowledge/${String(i).padStart(790, 'p')}.md`, 20_000)));
  assert.equal(many.length, 1000);
  assert.ok(new TextEncoder().encode(JSON.stringify({ files: many })).length < 2_000_000);
});
