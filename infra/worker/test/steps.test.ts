// The steps of a turn: a tool that the CLI called shows in the chat with its answer, for each of the three CLIs, as self-hosted shows it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Steps } from '../src/steps.ts';
import { harness, type Harness, runAddresses, toolCall } from './fakes.ts';

type Block = Record<string, unknown> & { type: string };
const line = (value: unknown) => JSON.stringify(value);
/** The chat's log in short: each text, thought and step with its answer. */
function shown(h: Harness): unknown[] {
  const answers = new Map(h.socket.of('tool.result').map(({ payload }) => [(payload as Block).toolUseId, payload as Block]));
  return h.socket
    .of('assistant.message')
    .flatMap(({ payload }) => (payload as { content: Block[] }).content)
    .map((block) => {
      if (block.type === 'text') return block.text;
      if (block.type === 'thinking') return { thinking: block.thinking };
      const answer = answers.get(block.id);
      return [block.name, block.input, answer?.content, answer?.isError];
    });
}
async function turn(provider: 'claude' | 'codex' | 'gemini', lines: unknown[]): Promise<Harness> {
  const h = harness();
  h.workspace.configure({ provider });
  h.container.programs = [
    async ({ out }) => {
      for (const one of lines) out(line(one));
      return 0;
    },
  ];
  await h.send('chat-1', 'How is spend?');
  await h.settle();
  return h;
}
const FAILED = /^This step did not work\. Madison knows why and can try another way\. \(Error ID: [A-Z0-9]{8}\)$/;

test('Claude Code: thoughts, texts and calls in their order, each call with its answer; a helper agent shows only as the call that started it', async () => {
  const assistant = (content: unknown[], more = {}) => ({ type: 'assistant', message: { content }, ...more });
  const user = (content: unknown[], more = {}) => ({ type: 'user', message: { role: 'user', content }, ...more });
  const h = await turn('claude', [
    { type: 'system', subtype: 'init', session_id: 's' },
    assistant([{ type: 'thinking', thinking: 'First the campaigns.' }]),
    assistant([{ type: 'text', text: 'I look.' }]),
    assistant([
      { type: 'tool_use', id: 'a', name: 'mcp__zernio__call_tool', input: { name: 'ads_list' } },
      { type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool_use', id: 'c', name: 'Task', input: { description: 'Read' } },
      { type: 'tool_use', id: 'd', name: 'mcp__madison__render_chart', input: {} },
    ]),
    assistant([{ type: 'text', text: 'I am the helper.' }], { parent_tool_use_id: 'c' }),
    assistant([{ type: 'tool_use', id: 'x', name: 'Read', input: {} }], { parent_tool_use_id: 'c' }),
    user([{ type: 'tool_result', tool_use_id: 'x', content: 'secret' }], { parent_tool_use_id: 'c' }),
    user([{ type: 'tool_result', tool_use_id: 'b', content: 'no such file', is_error: true }]),
    user([
      {
        type: 'tool_result',
        tool_use_id: 'a',
        content: [
          { type: 'text', text: '{"items":[]}' },
          { type: 'image', source: {} },
        ],
      },
      { type: 'tool_result', tool_use_id: 'c', content: 'Done.' },
      { type: 'tool_result', tool_use_id: 'd', content: 'Drawn.' },
      { type: 'tool_result', tool_use_id: 'a', content: 'again' },
    ]),
    assistant([{ type: 'text', text: 'Spend is flat.' }]),
    { type: 'result', subtype: 'success', is_error: false, session_id: 's' },
  ]);
  const [thought, look, bash, zernio, task, last, ...rest] = shown(h);
  assert.deepEqual([thought, look, last, rest], [{ thinking: 'First the campaigns.' }, 'I look.', 'Spend is flat.', []]);
  assert.deepEqual(zernio, ['mcp__zernio__call_tool', { name: 'ads_list' }, '{"items":[]}\n[image]', false]);
  assert.deepEqual(task, ['Task', { description: 'Read' }, 'Done.', false]);
  const [name, input, content, isError] = bash as unknown[];
  assert.deepEqual([name, input, isError], ['Bash', { command: 'ls' }, true]);
  assert.match(String(content), FAILED);
  // What a shell command printed stays out of the log.
  assert.ok(h.logs.some((log) => log.includes('a step failed') && log.includes('Bash')) && !h.logs.join().includes('no such file'));
});

test('Codex: its commands and tools show with their answers', async () => {
  const item = (value: Record<string, unknown>) => ({ type: 'item.completed', item: value });
  const h = await turn('codex', [
    { type: 'thread.started', thread_id: 't' },
    item({ id: 'item_0', type: 'reasoning', text: 'Look first.' }),
    { type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: 'ls', status: 'in_progress' } },
    item({ id: 'item_1', type: 'command_execution', command: 'ls', aggregated_output: 'a.md\n', exit_code: 0, status: 'completed' }),
    item({
      id: 'item_2',
      type: 'mcp_tool_call',
      server: 'madison',
      tool: 'web_fetch',
      arguments: { url: 'https://example.com' },
      result: { content: [{ type: 'text', text: 'The page.' }] },
      status: 'completed',
    }),
    item({ id: 'item_3', type: 'mcp_tool_call', server: 'zernio', tool: 'x', arguments: {}, error: { message: 'down' }, status: 'failed' }),
    item({ id: 'item_4', type: 'file_change', changes: [{ path: 'knowledge/a.md', kind: 'update' }], status: 'completed' }),
    item({ id: 'item_5', type: 'agent_message', text: 'Done.' }),
    { type: 'turn.completed' },
  ]);
  const all = shown(h) as unknown[][];
  assert.match(String(all[3]![2]), FAILED);
  all[3]![2] = 'failed';
  assert.deepEqual(all, [
    { thinking: 'Look first.' },
    ['Bash', { command: 'ls' }, 'a.md\n', false],
    ['mcp__madison__web_fetch', { url: 'https://example.com' }, 'The page.', false],
    ['mcp__zernio__x', {}, 'failed', true],
    ['Edit files', { files: 'knowledge/a.md' }, '', false],
    'Done.',
  ]);
});

test('Gemini: the pieces of a text are one message, and its tools have the names that the chat knows', async () => {
  const say = (content: string) => ({ type: 'message', role: 'assistant', content, delta: true });
  const h = await turn('gemini', [
    { type: 'init', session_id: 'g' },
    say('I look at **the '),
    say('campaigns**.'),
    { type: 'tool_use', tool_name: 'mcp_zernio_call_tool', tool_id: '1', parameters: { name: 'ads_list' } },
    { type: 'tool_result', tool_id: '1', status: 'success', output: '{}' },
    { type: 'tool_use', tool_name: 'read_file', tool_id: '2', parameters: { file_path: 'CLAUDE.md' } },
    { type: 'tool_result', tool_id: '2', status: 'success' },
    say('Spend '),
    say('is flat.'),
    { type: 'result', status: 'success' },
  ]);
  assert.deepEqual(shown(h), [
    'I look at **the campaigns**.',
    ['mcp__zernio__call_tool', { name: 'ads_list' }, '{}', false],
    ['Read', { file_path: 'CLAUDE.md' }, '', false],
    'Spend is flat.',
  ]);
});

test('a Gemini answer that ends with no last line is kept', async () => {
  const h = await turn('gemini', [{ type: 'message', role: 'assistant', content: 'Half', delta: true }]);
  assert.deepEqual(shown(h), ['Half']);
});

test("long answers and inputs are cut, a turn has 200 steps at most, and no step holds the run's own address", async () => {
  const h = harness();
  let token = '';
  h.container.programs = [
    async ({ exec, out }) => {
      token = /\/t\/([0-9a-f]{64})/.exec(runAddresses(exec).madison!)![1]!;
      const call = (id: string, input: object, content: string) => {
        out(line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input }] } }));
        out(line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } }));
      };
      out(
        line({
          type: 'assistant',
          message: {
            content: [
              { type: 'thinking', thinking: token },
              { type: 'text', text: token },
            ],
          },
        }),
      );
      // On the place of the cut too.
      call('long', { command: `${'x'.repeat(2_980)}${token}${'x'.repeat(20_000)}` }, `${'y'.repeat(7_980)}${token}${'y'.repeat(20_000)}`);
      for (let n = 0; n < 250; n++) call(`n${n}`, { command: 'ls' }, 'ok');
      return 0;
    },
  ];
  await h.send('chat-1', 'hello');
  await h.settle();
  const [thought, said, ...steps] = shown(h);
  assert.deepEqual([thought, said], [{ thinking: '…' }, '…']);
  const all = steps as [string, { command: string }, string, boolean][];
  assert.equal(all.length, 200);
  assert.ok(all[0]![1].command.length < 3_100 && all[0]![1].command.endsWith('[cut]'));
  assert.ok(all[0]![2].length < 8_100 && all[0]![2].endsWith('[cut]'));
  assert.ok(token && !JSON.stringify(h.socket.sent).includes(token.slice(0, 12)));
});

test('a call with many long fields still shows its short ones', async () => {
  const long = { a: 'x'.repeat(9_000), b: 'y'.repeat(9_000), c: 'z'.repeat(9_000) };
  const h = await turn('claude', [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Write', input: { file_path: 'a.md', ...long } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] } },
  ]);
  const [[, input]] = shown(h) as [[string, Record<string, string>]];
  assert.equal(input.file_path, 'a.md');
  assert.ok(input.a!.length > 500 && JSON.stringify(input).length < 8_000);
});

test('a call that waits on a card shows as the card only', async () => {
  const h = harness({ deps: { runAction: async () => ({ ok: true, result: {} }) } });
  h.container.programs = [
    async ({ exec, out, request }) => {
      const name = 'mcp__zernio__call_tool';
      out(line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r', name: 'Read', input: {} }] } }));
      out(line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r', content: 'read' }] } }));
      // A name of a card that the CLI does not have: no card, so no step.
      out(line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'q', name: 'ExitPlanMode', input: {} }] } }));
      out(
        line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'q', content: 'No such tool.', is_error: true }] } }),
      );
      out(line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'w', name, input: { name: 'posts_create' } }] } }));
      await request(`${runAddresses(exec).madison!}`, { method: 'POST', body: toolCall('delete_chat', { sessionId: 'a'.repeat(24) }) });
      out(line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'w', content: 'waits' }] } }));
      return 0;
    },
  ];
  await h.send('chat-1', 'hello');
  await h.settle();
  assert.equal(h.socket.of('request.opened').length, 1);
  assert.deepEqual(shown(h), [['Read', {}, 'read', false]]);
});

test('the words that Gemini wrote before an Allow card stand before it, also those that come after the call reached the hook', async () => {
  const h = harness({ deps: { textFirstMs: 20 } });
  h.workspace.configure({ provider: 'gemini' });
  h.container.programs = [
    async ({ exec, out, killed }) => {
      const say = (content: string) => out(line({ type: 'message', role: 'assistant', content, delta: true }));
      const token = /\/t\/([0-9a-f]{64})/.exec(JSON.stringify([exec.argv, ...h.container.files.values()]))![1]!;
      say('I will now ');
      const held = h.workspace.hold(token, { toolName: 'mcp__zernio__posts_create', input: {}, message: 'Allow?' });
      say('make the post.');
      assert.equal((await held).held, true);
      say(' Not for the person.');
      return killed;
    },
  ];
  await h.send('chat-1', 'post it');
  await h.settle();
  assert.deepEqual(shown(h), ['I will now make the post.']);
  const order = h.socket.sent.map(({ type }) => type).filter((type) => type === 'assistant.message' || type === 'request.opened');
  assert.deepEqual(order, ['assistant.message', 'request.opened']);
});

test('the input of a call is cut when the call comes, with no part of the address of the run, and never in the middle of an emoji', () => {
  const secret = 'f'.repeat(64);
  const steps = new Steps(secret);
  const input = { text: `${'a'.repeat(2_999)}\u{1f600}${'b'.repeat(20_000)}`, url: `http://x/t/${secret}/mcp` };
  steps.called([{ id: '1', name: 'Bash', input }]);
  input.text = 'changed later';
  const [step] = steps.ended([{ id: '1', content: `${'c'.repeat(7_999)}\u{1f600}`, isError: false }]);
  assert.deepEqual(step!.input, { text: `${'a'.repeat(2_999)}\n[cut]`, url: 'http://x/t/…/mcp' });
  assert.equal(step!.content, `${'c'.repeat(7_999)}\n[cut]`);
});
