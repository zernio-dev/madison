// Madison's own tools that the thread draws: render_chart and propose_rule, through the object and the hook as the
// platform wires them. The chat gets the call and its result as events of madison-agentd's shape, whatever CLI made it; a wrong
// input, a turn that ended and a job put nothing in a chat.

import './long-timers.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHAT_TOOLS } from '@madison/chat-tools';
import { CARD_MS, MAX_SHOWN } from '../src/config.ts';
import type { Provider, Scope, ShownCall } from '../src/ports.ts';
import type { WorkspaceDeps } from '../src/workspace.ts';
import { serveTools, type ToolsDeps } from '../src/web-mcp.ts';
import { afterHistory, claudeLines, FakeSocket, fakeSql, harness, type Program, toolCall, WS } from './fakes.ts';

type ToolAnswer = { result?: { isError?: boolean; content?: { text: string }[]; tools?: Listed[] }; error?: { code: number } };
type Listed = { name: string; description: string; inputSchema: { type: string; required?: string[] } };

const CHART = {
  type: 'bar',
  title: 'Spend by campaign',
  x: { key: 'campaign', type: 'category' },
  series: [{ key: 'spend', label: 'Spend', format: 'currency' }],
  data: [
    { campaign: 'Brand', spend: 120 },
    { campaign: 'Summer Sale', spend: 340 },
  ],
  currency: 'EUR',
};
const RULE = {
  why: 'Spend doubled last week.',
  customerId: '1234567890',
  name: 'Spend watch',
  level: 'campaign',
  every: '1h',
  conditions: [{ metric: 'spend', window: 'last_3d', op: '>', value: 100 }],
};

const LINES: Record<Provider, string[]> = {
  claude: claudeLines('sess-1', 'Here it is.'),
  codex: [
    JSON.stringify({ type: 'thread.started', thread_id: 'sess-1' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Here it is.' } }),
    JSON.stringify({ type: 'turn.completed' }),
  ],
  gemini: [
    JSON.stringify({ type: 'init', session_id: 'sess-1' }),
    JSON.stringify({ type: 'message', role: 'assistant', content: 'Here it is.' }),
    JSON.stringify({ type: 'result', status: 'success' }),
  ],
};

/** A CLI that sends the tools host these messages, keeps the answers in `said`, and then answers in text. */
const calls =
  (messages: string[], said: ToolAnswer[], provider: Provider = 'claude'): Program =>
  async ({ exec, out, request }) => {
    const run = /\/t\/[0-9a-f]{64}/.exec(JSON.stringify([exec.argv, exec.options.env]))![0];
    for (const body of messages) {
      const res = await request(`http://tools.madison.internal${run}/mcp`, { method: 'POST', body });
      said.push(res.status === 200 ? ((await res.json()) as ToolAnswer) : { error: { code: res.status } });
    }
    for (const line of LINES[provider]) out(line);
    return 0;
  };

type Block = { type: string; id: string; name: string; input: Record<string, unknown> };
/** The tool calls that the chat got, each with its result. */
const shown = (h: ReturnType<typeof harness>) => {
  const results = h.socket.of('tool.result').map((e) => e.payload as { toolUseId: string; content: string; isError: boolean });
  return h.socket
    .of('assistant.message')
    .flatMap((e) => ((e.payload as { content: Block[] }).content ?? []).map((block) => ({ chat: e.sessionId, block })))
    .filter(({ block }) => block.type === 'tool_use')
    .map(({ chat, block }) => ({ chat, block, result: results.find((r) => r.toolUseId === block.id) }));
};
const text = (a: ToolAnswer | undefined): string => a?.result?.content?.[0]?.text ?? '';

test('a chat is offered exactly CHAT_TOOLS, each with its description and an input schema', async () => {
  const said: ToolAnswer[] = [];
  const h = harness();
  h.container.programs = [calls([JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })], said)];
  await h.send('chat-1', 'go');
  await h.settle();
  const tools = said[0]!.result!.tools!;
  assert.deepEqual(
    tools.map((t) => t.name),
    [...CHAT_TOOLS],
  );
  for (const tool of tools) {
    assert.ok(tool.description.length > 40, tool.name);
    assert.equal(tool.inputSchema.type, 'object');
  }
  assert.deepEqual(tools.find((t) => t.name === 'render_chart')!.inputSchema.required, ['type', 'title', 'x', 'series', 'data']);
});

for (const provider of ['claude', 'codex', 'gemini'] as const)
  test(`${provider}: a chart and a rule are in the chat as a self-hosted chat has them`, async () => {
    const said: ToolAnswer[] = [];
    const h = harness({ deps: { modelChoice: async () => ({ provider, model: null }) } });
    h.container.programs = [calls([toolCall('render_chart', CHART, 1), toolCall('propose_rule', RULE, 2)], said, provider)];
    await h.send('chat-1', 'Show me the spend');
    await h.settle();
    assert.equal(text(said[0]), 'Chart shown to the user.');
    assert.match(text(said[1]), /The rule does not exist yet/);
    const [chart, rule] = shown(h);
    assert.equal(chart!.chat, 'chat-1');
    assert.equal(chart!.block.name, 'mcp__madison__render_chart');
    assert.deepEqual(chart!.block.input, CHART);
    assert.deepEqual(chart!.result, { toolUseId: chart!.block.id, content: 'Chart shown to the user.', isError: false });
    assert.equal(rule!.block.name, 'mcp__madison__propose_rule');
    assert.deepEqual(rule!.block.input, RULE);
    assert.equal(shown(h).length, 2);
    // The cards come before the words that follow them, and the turn ends well.
    assert.equal(h.socket.texts().at(-1), 'assistant: Here it is.');
    assert.equal(h.socket.turns().at(-1), 'done');
  });

test('a wrong input goes back to the model to fix, and the chat shows nothing of it', async () => {
  const said: ToolAnswer[] = [];
  const h = harness();
  h.container.programs = [
    calls(
      [
        toolCall('render_chart', { ...CHART, data: [{ campaign: 'Brand', spend: '120' }] }, 1),
        toolCall('propose_rule', { ...RULE, conditions: [] }, 2),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'render_chart' } }),
        toolCall('no_such_tool', {}, 4),
      ],
      said,
    ),
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  assert.match(text(said[0]), /^Invalid chart spec, fix it and call again:\n.*must be a number or null/);
  assert.match(text(said[1]), /^Invalid rule, fix it and call again:/);
  assert.ok(said.slice(0, 3).every((a) => a.result?.isError === true));
  assert.equal(said[3]!.error!.code, -32602);
  assert.deepEqual(shown(h), []);
});

test('the chat is the run’s own: a chat or a workspace named in the arguments changes nothing', async () => {
  const said: ToolAnswer[] = [];
  const h = harness();
  h.container.programs = [
    calls([toolCall('render_chart', { ...CHART, chatId: 'chat-2', workspaceId: 'ws-other', x: { ...CHART.x, note: 'extra' } })], said),
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  assert.deepEqual(
    shown(h).map((s) => s.chat),
    ['chat-1'],
  );
  // Fields that the tool does not have are not kept.
  assert.deepEqual(shown(h)[0]!.block.input, CHART);
});

test('a card that is too large, or a message that is, is refused, and the chat shows nothing of it', async () => {
  const said: ToolAnswer[] = [];
  const h = harness();
  h.container.programs = [
    calls(
      [
        toolCall('render_chart', { ...CHART, subtitle: 'x'.repeat(130 * 1024) }),
        toolCall('render_chart', { ...CHART, source: 'x'.repeat(260 * 1024) }),
      ],
      said,
    ),
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  assert.equal(text(said[0]), 'This is larger than 128 KB. Send fewer rows or shorter texts.');
  assert.deepEqual(said[1], { error: { code: 413 } });
  assert.deepEqual(shown(h), []);
});

test('the words that the CLI wrote before a call stand above its card, and a turn that is stopped meanwhile shows no card', async () => {
  const said: ToolAnswer[] = [];
  const h = harness({ deps: { textFirstMs: 20 } });
  h.container.programs = [
    async (ctx) => {
      // The call reaches the object before the line of text does.
      const call = calls([toolCall('render_chart', CHART)], said)(ctx);
      await new Promise((resolve) => setTimeout(resolve, 5));
      ctx.out(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Here is the chart:' }] } }));
      return call;
    },
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  const order = h.socket.of('assistant.message').map((e) => (e.payload as { content: Block[] }).content[0]!.type);
  assert.deepEqual(order, ['text', 'tool_use', 'text']);

  const stopped = harness({ deps: { textFirstMs: 20 } });
  const refused: ToolAnswer[] = [];
  stopped.container.programs = [
    async (ctx) => {
      const call = calls([toolCall('render_chart', CHART, 1), toolCall('render_chart', CHART, 2)], refused)(ctx);
      await new Promise((resolve) => setTimeout(resolve, 5));
      stopped.workspace.interruptChat('chat-1');
      return call;
    },
  ];
  await stopped.send('chat-1', 'go');
  await stopped.settle();
  assert.deepEqual(shown(stopped), []);
  assert.ok(refused.every((a) => a.error !== undefined || a.result?.isError === true));
});

test('a chat of more events than one step of the replay comes whole and in order', async () => {
  const h = harness();
  h.container.programs = [
    async ({ out }) => {
      for (let i = 0; i < 230; i++) out(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `line ${i}` }] } }));
      for (const line of claudeLines('sess-1', 'done')) out(line);
      return 0;
    },
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  const socket = new FakeSocket();
  h.workspace.replay(socket, 'chat-1', 0);
  assert.ok(socket.sent.length > 230);
  assert.deepEqual(socket.sent, h.socket.sent);
});

test('a turn shows a limited number of charts and cards', async () => {
  const said: ToolAnswer[] = [];
  const h = harness();
  h.container.programs = [
    calls(
      Array.from({ length: MAX_SHOWN + 1 }, (_, i) => toolCall('render_chart', CHART, i + 1)),
      said,
    ),
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  assert.equal(shown(h).length, MAX_SHOWN);
  assert.equal(said.at(-1)!.result!.isError, true);
  assert.match(text(said.at(-1)), /which is the most/);
});

test('a token of a run that ended, or of no run, puts nothing in a chat', async () => {
  const h = harness();
  let token = '';
  h.container.programs = [
    async (ctx) => {
      token = /\/t\/([0-9a-f]{64})/.exec(JSON.stringify(ctx.exec.argv))![1]!;
      return calls([], [])(ctx);
    },
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  const call: ShownCall = { name: 'render_chart', input: CHART, answer: 'Chart shown to the user.' };
  assert.equal((await h.workspace.showTool(token, call)).ok, false);
  assert.equal((await h.workspace.showTool('f'.repeat(64), call)).ok, false);
  assert.deepEqual(shown(h), []);
});

const CHAT: Scope = { kind: 'chat', chatId: 'chat-1', turnId: 't-1' };
/** One message to the tools host itself, with these parts of its object. */
const serve = async (body: string, scope: Scope, deps: Partial<ToolsDeps>): Promise<ToolAnswer> => {
  const res = await serveTools(new Request('http://tools.madison.internal/mcp', { method: 'POST', body }), 'token', 'ws-test-1', scope, {
    read: async (request) => ({ bytes: new Uint8Array(await request.arrayBuffer()) }),
    room: async () => null,
    noteCall: async () => {},
    webFetch: async () => ({ ok: true }),
    siteRefusal: async () => null,
    runAction: async () => ({ ok: true, text: '{}' }),
    showTool: async () => ({ ok: true }),
    askPerson: async () => ({ ok: true }),
    proposePlan: async () => ({ ok: true }),
    publishReport: async () => ({ ok: true, reportId: 'a'.repeat(24), revision: 1 }),
    fetch,
    ...deps,
  });
  return (await res.json()) as ToolAnswer;
};

const REPORT = {
  title: 'Weekly performance',
  summary: 'Spend up 12%, CPA flat',
  blocks: [
    { type: 'markdown', text: '## Summary\n\nSpend rose.' },
    { type: 'chart', chart: CHART },
  ],
};
const REPORT_ID = 'a'.repeat(24);
/** The table of reports: one chat's report, with the revision it is at. */
const reportTable = () => {
  const saved: { workspaceId: string; chatId: string; title: string }[] = [];
  let revision = 0;
  const saveReport: WorkspaceDeps['saveReport'] = async (workspaceId, chatId, report) => {
    if (report.reportId !== undefined && report.reportId !== REPORT_ID) return null;
    saved.push({ workspaceId, chatId, title: report.title });
    return { reportId: REPORT_ID, revision: ++revision };
  };
  return { saved, saveReport };
};

test('publish_report keeps the report, and the chat has its card, its content and its next revision', async () => {
  const said: ToolAnswer[] = [];
  const table = reportTable();
  const h = harness({ deps: { saveReport: table.saveReport } });
  h.container.programs = [
    calls(
      [
        toolCall('publish_report', { ...REPORT, workspaceId: 'ws-other', chatId: 'chat-2' }, 1),
        toolCall('publish_report', { ...REPORT, reportId: REPORT_ID, title: 'Weekly performance (v2)' }, 2),
      ],
      said,
    ),
  ];
  await h.send('chat-1', 'Write the weekly report');
  await h.settle();
  assert.deepEqual(table.saved, [
    { workspaceId: WS, chatId: 'chat-1', title: REPORT.title },
    { workspaceId: WS, chatId: 'chat-1', title: 'Weekly performance (v2)' },
  ]);
  assert.equal(
    text(said[0]),
    `${JSON.stringify({ reportId: REPORT_ID, revision: 1 })}\nReport published. Pass this reportId to revise it.`,
  );
  assert.match(text(said[1]), /Report revised \(revision 2\)/);
  assert.deepEqual(
    h.socket.of('session.report').map((e) => e.payload),
    [
      { reportId: REPORT_ID, revision: 1, ...REPORT },
      { reportId: REPORT_ID, revision: 2, ...REPORT, title: 'Weekly performance (v2)' },
    ],
  );
  const [first] = shown(h);
  assert.equal(first!.block.name, 'mcp__madison__publish_report');
  assert.deepEqual(first!.block.input, { title: REPORT.title, summary: REPORT.summary });
  assert.deepEqual(first!.result, { toolUseId: first!.block.id, content: text(said[0]), isError: false });
});

test('a wrong report, an id of no report of this chat, and a table that fails or hangs publish nothing', async () => {
  const said: ToolAnswer[] = [];
  const table = reportTable();
  let row: 'works' | 'fails' | 'hangs' = 'works';
  const h = harness({
    deps: {
      saveReportMs: 5,
      saveReport: async (...args) => {
        if (args[2].title === 'fails') row = 'fails';
        if (args[2].title === 'hangs') row = 'hangs';
        if (row === 'fails') throw new Error('Failed query: insert into madison_chat_reports\nparams: the text of the report');
        if (row === 'hangs') return new Promise(() => {});
        return table.saveReport!(...args);
      },
    },
  });
  h.container.programs = [
    calls(
      [
        toolCall('publish_report', { ...REPORT, blocks: [{ type: 'markdown', text: '![x](https://x.example/a.png)' }] }, 1),
        toolCall('publish_report', { ...REPORT, reportId: 'b'.repeat(24) }, 2),
        toolCall('publish_report', { ...REPORT, title: 'fails' }, 3),
        toolCall('publish_report', { ...REPORT, title: 'hangs' }, 4),
      ],
      said,
    ),
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  assert.match(text(said[0]), /^Invalid report, fix it and call again:\nblocks\.0\.text: markdown images are not allowed/);
  assert.match(text(said[1]), /^No report b{24} was published in this conversation/);
  for (const answer of said.slice(2)) assert.match(text(answer), /^Madison could not save the report\. .* \(Error ID: \w+\)$/);
  assert.ok(said.every((a) => a.result?.isError === true));
  assert.deepEqual(shown(h), []);
  assert.deepEqual(h.socket.of('session.report'), []);
  assert.ok(h.logs.some((line) => /publish_report.*Failed query/.test(line)));
  assert.ok(!h.logs.some((line) => line.includes('the text of the report')));
});

test('a card that waits for the text before it is dropped when another call parks the turn', async () => {
  const said: ToolAnswer[] = [];
  const h = harness({ deps: { textFirstMs: 20 } });
  h.container.programs = [
    async (ctx) => {
      const token = /\/t\/([0-9a-f]{64})/.exec(JSON.stringify(ctx.exec.argv))![1]!;
      const held = h.workspace.hold(token, { toolName: 'posts_create', input: {}, message: 'Allow?' });
      await new Promise((resolve) => setTimeout(resolve, 5));
      const code = await calls([toolCall('render_chart', CHART)], said)(ctx);
      assert.equal((await held).held, true);
      return code;
    },
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  assert.deepEqual(shown(h), []);
  assert.equal(said[0]!.result!.isError, true);
});

const BUDGET = {
  question: 'Which budget do you want?',
  header: 'Budget',
  options: [
    { label: 'Low', description: '10 a day' },
    { label: 'High', description: '50 a day' },
  ],
};
/** The card's own form of it, with what the call left out. */
const BUDGET_SHOWN = { ...BUDGET, multiSelect: false };
/** A CLI that asks, and works on until its turn is stopped. */
const asks =
  (questions: unknown[], said: ToolAnswer[], provider: Provider = 'claude'): Program =>
  async (ctx) => {
    await calls([toolCall('ask_question', { questions })], said, provider)({ ...ctx, out: () => {} });
    ctx.out(LINES[provider][0]!);
    return ctx.killed;
  };
const says =
  (heard: string[], provider: Provider = 'claude'): Program =>
  async ({ exec, out }) => {
    heard.push(afterHistory(exec.stdin));
    for (const line of LINES[provider]) out(line);
    return 0;
  };

for (const provider of ['claude', 'codex', 'gemini'] as const)
  test(`${provider}: a question is a card, the turn waits, and it goes on with the answer`, async () => {
    const said: ToolAnswer[] = [];
    const heard: string[] = [];
    const h = harness({ deps: { modelChoice: async () => ({ provider, model: null }) } });
    h.container.programs = [asks([BUDGET], said, provider), says(heard, provider)];
    await h.send('chat-1', 'Make a campaign');
    await h.settle();
    assert.match(text(said[0]), /Your turn stops here/);
    const opened = h.socket.of('request.opened').map((e) => e.payload as Record<string, unknown>);
    assert.equal(opened.length, 1);
    const id = String(opened[0]!.requestId);
    assert.deepEqual(opened[0], { requestId: id, kind: 'question', toolUseId: id, questions: [BUDGET_SHOWN] });
    assert.deepEqual(shown(h)[0]!.block, { type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [BUDGET_SHOWN] } });
    assert.equal(h.socket.turns().at(-1), 'parked');

    const person = { chatId: 'chat-1', cardId: id, userId: 'u-1', userEmail: 'staff@example.com' };
    // Not an Allow, not in another chat, and not without an answer to what was asked.
    assert.equal(h.workspace.answerCard({ ...person, allow: true }).ok, false);
    assert.equal(h.workspace.answerQuestion({ ...person, chatId: 'chat-2', answers: { [BUDGET.question]: 'Low' } }).ok, false);
    assert.equal(h.workspace.answerQuestion({ ...person, answers: { 'Another question?': 'Low', [BUDGET.question]: ' ' } }).ok, false);
    assert.deepEqual(h.workspace.answerQuestion({ ...person, answers: { [BUDGET.question]: 'Low', extra: 'x' } }), { ok: true });
    assert.equal(h.workspace.answerQuestion({ ...person, answers: { [BUDGET.question]: 'High' } }).ok, false);
    await h.settle();
    assert.equal(heard.length, 1);
    assert.match(heard[0]!, /The person answered your questions on the card\.\n\nQuestion: Which budget do you want\?\nAnswer: Low\n/);
    assert.deepEqual(h.socket.of('request.resolved')[0]!.payload, {
      requestId: id,
      kind: 'question',
      resolution: { answers: { [BUDGET.question]: 'Low' } },
      resolvedBy: 'staff@example.com',
    });
    assert.equal(shown(h)[0]!.result!.isError, false);
    assert.equal(h.socket.turns().at(-1), 'done');
  });

test('a question with no choice, a label twice or the same question twice goes back to the model', async () => {
  const said: ToolAnswer[] = [];
  const h = harness();
  const wrong = [[{ ...BUDGET, options: [] }], [{ ...BUDGET, options: [BUDGET.options[0], BUDGET.options[0]] }], [BUDGET, BUDGET], []];
  h.container.programs = [
    calls(
      wrong.map((questions, i) => toolCall('ask_question', { questions }, i + 1)),
      said,
    ),
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  for (const answer of said) assert.match(text(answer), /^Invalid questions, fix them and call again:/);
  assert.deepEqual(h.socket.cards(), []);
  assert.equal(h.socket.turns().at(-1), 'done');
});

test('Stop closes an open card and ends the turn, a question and an Allow / Deny card alike; the next message runs', async () => {
  for (const kind of ['question', 'permission'] as const) {
    const h = harness();
    const heard: string[] = [];
    const holds: Program = async (ctx) => {
      const token = /\/t\/([0-9a-f]{64})/.exec(JSON.stringify(ctx.exec.argv))![1]!;
      await h.workspace.hold(token, { toolName: 'mcp__zernio__posts_create', input: {}, message: 'Allow?' });
      return ctx.killed;
    };
    h.container.programs = [kind === 'question' ? asks([BUDGET], []) : holds, says(heard)];
    await h.send('chat-1', 'go');
    await h.settle();
    assert.match((await h.send('chat-1', 'never mind'))!, /Answer the open card/);
    h.workspace.interruptChat('chat-2');
    assert.equal(h.socket.turns().at(-1), 'parked');
    h.workspace.interruptChat('chat-1');
    assert.equal(h.socket.turns().at(-1), 'interrupted');
    const { resolution } = h.socket.of('request.resolved')[0]!.payload as { resolution: Record<string, unknown> };
    assert.deepEqual(
      resolution,
      kind === 'question'
        ? { cancelled: true, reason: 'interrupted' }
        : { kind: 'permission', decision: 'deny', message: 'The turn was stopped before an answer.' },
    );
    assert.equal(await h.send('chat-1', 'Do something else'), null);
    await h.settle();
    // The model does not take the new message for the answer.
    assert.equal(heard.length, 1);
    assert.match(heard[0]!, /^\[Madison: nobody answered your last card.*not the answer\.\]\n\nDo something else$/);
  }
});

test('answers are not lost when the turn that goes on cannot start: the next message has them, once', async () => {
  const heard: string[] = [];
  let refuses = false;
  const limiter: WorkspaceDeps['limiter'] = {
    allow: async () => ({ ok: true }),
    beforeRun: async () =>
      refuses ? { ok: false, message: 'The limit of the month is reached.' } : { ok: true, deadline: { ms: 60_000, message: 'x' } },
  };
  const h = harness({ deps: { limiter } });
  h.container.programs = [asks([BUDGET], []), says(heard), says(heard)];
  await h.send('chat-1', 'go');
  await h.settle();
  const cardId = String((h.socket.of('request.opened')[0]!.payload as { requestId: string }).requestId);
  refuses = true;
  const answers = { [BUDGET.question]: 'High' };
  assert.deepEqual(h.workspace.answerQuestion({ chatId: 'chat-1', cardId, answers, userId: 'u-1', userEmail: 'staff@example.com' }), {
    ok: true,
  });
  await h.settle();
  assert.deepEqual(heard, []);
  assert.match(
    h.socket.texts().at(-1)!,
    /The limit of the month is reached\. Madison has your answer on the card: write in the chat to go on\./,
  );
  refuses = false;
  for (const message of ['Go on', 'Thanks']) {
    assert.equal(await h.send('chat-1', message), null);
    await h.settle();
  }
  assert.match(heard[0]!, /Answer: High\n[\s\S]*\n\nGo on$/);
  assert.equal(heard[1], 'Thanks');
});

test('answers stay when the CLI cannot start or the object restarts, and Stop makes them no order any more', async () => {
  const ANSWERED =
    /^The person answered your questions on the card\.[\s\S]*Answer: High\n\nGo on with the task\.\n\n\[Madison: the message below is newer than the answer above\. [^\n]+\]\n\nNext$/;
  const cases = {
    exec: ANSWERED,
    restart: ANSWERED,
    stop: /^\[Madison: the person stopped your turn after the answer below\.[\s\S]*Answer: High\n\nNext$/,
    'stop, and the CLI starts': /^\[Madison: the person stopped your turn after the answer below\.[\s\S]*Answer: High\n\nNext$/,
    // The turn ended well, and only its files were not kept: the answer is no order a second time.
    home: /^\[Madison: this also happened in this chat\.[^\n]+\]\nThe person answered your questions on the card\.[\s\S]*Answer: High\n\nNext$/,
  };
  for (const [what, expected] of Object.entries(cases)) {
    const heard: string[] = [];
    const sql = fakeSql();
    const h = harness({ deps: { sql } });
    h.container.programs = [asks([BUDGET], []), says(what === 'home' ? [] : heard), says(heard)];
    await h.send('chat-1', 'go');
    await h.settle();
    const cardId = String((h.socket.of('request.opened')[0]!.payload as { requestId: string }).requestId);
    const exec = h.container.exec.bind(h.container);
    let arrived!: () => void;
    const atCli = new Promise<void>((resolve) => (arrived = resolve));
    h.container.exec = (argv, options) => {
      if (argv[0] !== 'claude') return exec(argv, options);
      arrived();
      if (what.startsWith('stop')) h.workspace.interruptChat('chat-1');
      if (what === 'home') h.backups.failBackup = true;
      if (what === 'home' || what === 'stop, and the CLI starts') {
        if (what !== 'home') h.container.programs = [says([]), says([]), says(heard)];
        return exec(argv, options);
      }
      return what === 'restart' ? new Promise(() => {}) : Promise.reject(new Error('the sandbox is gone'));
    };
    const answers = { [BUDGET.question]: 'High' };
    h.workspace.answerQuestion({ chatId: 'chat-1', cardId, answers, userId: 'u-1', userEmail: 'staff@example.com' });
    await atCli;
    let next = h;
    if (what === 'restart') {
      let n = 0;
      next = harness({
        deps: {
          sql,
          randomHex: () => `f${(++n).toString(16).padStart(63, '0')}`,
          randomUUID: () => `00000000-0000-4000-9000-${(++n).toString().padStart(12, '0')}`,
        },
      });
      next.container.programs = [says(heard)];
    } else {
      await h.settle();
      h.container.exec = exec;
      h.backups.failBackup = false;
    }
    if (what.startsWith('stop')) {
      assert.equal(h.socket.turns().at(-1), 'interrupted');
      assert.ok(!h.socket.texts().some((line) => line.startsWith('notice: ')));
    } else if (what === 'exec')
      assert.match(next.socket.texts().at(-1)!, /Madison has your answer on the card: write in the chat to go on\./);
    else if (what === 'restart')
      assert.match(next.socket.texts().at(-1)!, /Send your message again, or write in the chat to go on: she still has your answer/);
    assert.deepEqual(heard, []);
    // Its own id: the second harness counts its messages from 1 again.
    const sent = await next.workspace.sendMessage({ chatId: 'chat-1', messageId: 'm-next', text: 'Next', userEmail: 'staff@example.com' });
    assert.equal(sent.ok, true);
    await next.settle();
    assert.match(heard[0]!, expected);
  }
});

test('a call that used its Allow is not asked for again after its turn failed, and a stopped Allow or Deny is no order', async () => {
  const CALL = { toolName: 'mcp__zernio__posts_create', input: { text: 'Hi' } };
  for (const end of ['used', 'used, HOME not saved', 'allow, stopped', 'deny, stopped'] as const) {
    const heard: string[] = [];
    const h = harness();
    const token = (ctx: Parameters<Program>[0]) => /\/t\/([0-9a-f]{64})/.exec(JSON.stringify(ctx.exec.argv))![1]!;
    h.container.programs = [
      async (ctx) => {
        await h.workspace.hold(token(ctx), { ...CALL, message: 'Allow?' });
        return ctx.killed;
      },
      async (ctx) => {
        if (end.startsWith('used')) {
          assert.equal(await h.workspace.useApproval(token(ctx), CALL.toolName, CALL.input), true);
          h.backups.failBackup = end !== 'used';
          return end === 'used' ? 1 : says([])(ctx);
        }
        h.workspace.interruptChat('chat-1');
        return ctx.killed;
      },
      says(heard),
    ];
    await h.send('chat-1', 'go');
    await h.settle();
    const cardId = String((h.socket.of('request.opened')[0]!.payload as { requestId: string }).requestId);
    h.workspace.answerCard({ chatId: 'chat-1', cardId, allow: end !== 'deny, stopped', userId: 'u-1', userEmail: 'staff@example.com' });
    await h.settle();
    h.backups.failBackup = false;
    const said = h.socket.texts().at(-1)!;
    await h.send('chat-1', 'Next');
    await h.settle();
    if (end.startsWith('used')) {
      if (end === 'used') assert.match(said, /^notice: .*Madison may already have made the call that you allowed: check it/);
      assert.ok(!/again/.test(said.replace(/ask for it again/, '')), said);
      assert.match(
        heard[0]!,
        /^\[Madison: this also happened in this chat\.[^\n]+\]\nStaff allowed the call of posts_create on its card\.\n/,
      );
      assert.match(heard[0]!, /The call of posts_create that staff allowed was let through\. [^\n]+\n\nNext$/);
      assert.ok(!heard[0]!.includes('again now'));
      // The session has it now: said once.
      h.container.programs = [says(heard)];
      await h.send('chat-1', 'More');
      await h.settle();
      assert.equal(heard[1], 'More');
    } else {
      assert.match(heard[0]!, /^\[Madison: the person stopped your turn/);
      assert.match(
        heard[0]!,
        end === 'deny, stopped' ? /Staff denied the call of posts_create\./ : /Staff allowed the call of posts_create on its card\./,
      );
      assert.ok(!heard[0]!.includes('again now'));
    }
  }
});

test('a run that a suspension stops cannot use the Allow of its person any more', async () => {
  const CALL = { toolName: 'mcp__zernio__posts_create', input: { text: 'Hi' } };
  let suspended = false;
  let usedLate: boolean | null | undefined;
  const h = harness({
    limiter: {
      allow: async () => ({ ok: true }),
      mayGoOn: async () => (suspended ? { ok: false, message: 'This workspace is suspended.' } : { ok: true }),
    },
    deps: { stillActiveMs: 5 },
  });
  const token = (ctx: Parameters<Program>[0]) => /\/t\/([0-9a-f]{64})/.exec(JSON.stringify(ctx.exec.argv))![1]!;
  h.container.programs = [
    async (ctx) => {
      await h.workspace.hold(token(ctx), { ...CALL, message: 'Allow?' });
      return ctx.killed;
    },
    async (ctx) => {
      suspended = true;
      const code = await ctx.killed;
      usedLate = await h.workspace.useApproval(token(ctx), CALL.toolName, CALL.input);
      return code;
    },
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  const cardId = String((h.socket.of('request.opened')[0]!.payload as { requestId: string }).requestId);
  h.workspace.answerCard({ chatId: 'chat-1', cardId, allow: true, userId: 'u-1', userEmail: 'staff@example.com' });
  await h.settle();
  assert.equal(usedLate, false);
});

test('a restart after an allowed call was let through says so, to the person and to the agent', async (t) => {
  const CALL = { toolName: 'mcp__zernio__posts_create', input: { text: 'Hi' } };
  const sql = fakeSql();
  const h = harness({ deps: { sql } });
  const token = (ctx: Parameters<Program>[0]) => /\/t\/([0-9a-f]{64})/.exec(JSON.stringify(ctx.exec.argv))![1]!;
  let finish!: (code: number) => void;
  let used!: () => void;
  const letThrough = new Promise<void>((resolve) => (used = resolve));
  h.container.programs = [
    async (ctx) => {
      await h.workspace.hold(token(ctx), { ...CALL, message: 'Allow?' });
      return ctx.killed;
    },
    async (ctx) => {
      await h.workspace.useApproval(token(ctx), CALL.toolName, CALL.input);
      used();
      return new Promise<number>((resolve) => (finish = resolve));
    },
  ];
  t.after(async () => {
    finish(0);
    await h.settle();
  });
  await h.send('chat-1', 'go');
  await h.settle();
  const cardId = String((h.socket.of('request.opened')[0]!.payload as { requestId: string }).requestId);
  assert.equal(h.answer(cardId, true, undefined, 'u-1'), null);
  await letThrough;
  const heard: string[] = [];
  // Its own ids: the second harness counts from 1 again.
  let n = 0;
  const next = harness({
    deps: {
      sql,
      randomHex: () => `f${(++n).toString(16).padStart(63, '0')}`,
      randomUUID: () => `00000000-0000-4000-9000-${(++n).toString().padStart(12, '0')}`,
    },
  });
  next.container.programs = [says(heard)];
  assert.equal(
    next.socket.texts().at(-1),
    'notice: Madison restarted during this turn, so it stopped. Madison may already have made the call that you allowed: check it before you ask for it again.',
  );
  await next.workspace.sendMessage({ chatId: 'chat-1', messageId: 'm-next', text: 'Next', userEmail: 'staff@example.com' });
  await next.settle();
  assert.match(heard[0]!, /The call of posts_create that staff allowed was let through\. [^\n]+\n\nNext$/);
});

test('an earlier answer is not lost when the next question opens and HOME cannot be saved', async () => {
  const heard: string[] = [];
  const h = harness();
  const cards = () => h.socket.of('request.opened').map((e) => String((e.payload as { requestId: string }).requestId));
  h.container.programs = [
    asks([BUDGET], []),
    (ctx) => {
      h.backups.failBackup = true;
      return asks([BUDGET], [])(ctx);
    },
    says(heard),
  ];
  const answer = (label: string, i: number) =>
    h.workspace.answerQuestion({
      chatId: 'chat-1',
      cardId: cards()[i]!,
      answers: { [BUDGET.question]: label },
      userId: 'u-1',
      userEmail: 'staff@example.com',
    });
  await h.send('chat-1', 'go');
  await h.settle();
  assert.equal(answer('High', 0).ok, true);
  await h.settle();
  h.backups.failBackup = false;
  assert.equal(answer('Low', 1).ok, true);
  await h.settle();
  assert.match(
    heard[0]!,
    /^\[Madison: this also happened in this chat\.[\s\S]*Answer: High\n\nThe person answered your questions on the card\.[\s\S]*Answer: Low\n\nGo on with the task\.$/,
  );
});

test('a restart does not speak of an answer when nobody gave one', async (t) => {
  const sql = fakeSql();
  const h = harness({ deps: { sql } });
  let finish!: (code: number) => void;
  h.container.programs = [asks([BUDGET], []), () => new Promise<number>((resolve) => (finish = resolve))];
  t.after(async () => {
    finish(0);
    await h.settle();
  });
  await h.send('chat-1', 'go');
  await h.settle();
  h.workspace.interruptChat('chat-1');
  await h.send('chat-1', 'Do something else');
  await new Promise((resolve) => setTimeout(resolve, 10));
  const next = harness({ deps: { sql } });
  assert.equal(next.socket.texts().at(-1), 'notice: Madison restarted during this turn, so it stopped. Send your message again.');
});

test('a question answered or stopped while its run still saves HOME', async () => {
  for (const end of ['answer', 'stop'] as const) {
    const heard: string[] = [];
    const h = harness({ deps: { homeCopyMs: 30 } });
    h.container.programs = [asks([BUDGET], []), says(heard)];
    h.backups.hangBackup = true;
    await h.send('chat-1', 'go');
    for (let i = 0; i < 50 && h.socket.of('request.opened').length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    const cardId = String((h.socket.of('request.opened')[0]!.payload as { requestId: string }).requestId);
    const answers = { [BUDGET.question]: 'Low' };
    if (end === 'stop') h.workspace.interruptChat('chat-1');
    else h.workspace.answerQuestion({ chatId: 'chat-1', cardId, answers, userId: 'u-1', userEmail: 'staff@example.com' });
    await h.settle();
    assert.equal(heard.length, end === 'answer' ? 1 : 0);
    assert.equal(h.socket.turns().at(-1), end === 'answer' ? 'done' : 'interrupted');
  }
});

test('a report whose run is stopped while it is saved still shows, and a deleted chat gets none', async () => {
  const said: ToolAnswer[] = [];
  const table = reportTable();
  let deleted = false;
  const h = harness({
    deps: {
      saveReport: async (...args) => {
        if (deleted) return null;
        h.workspace.interruptChat('chat-1');
        return table.saveReport!(...args);
      },
    },
  });
  h.container.programs = [calls([toolCall('publish_report', REPORT)], said)];
  await h.send('chat-1', 'go');
  await h.settle();
  assert.equal(h.socket.of('session.report').length, 1);
  deleted = true;
  await h.send('chat-2', 'go');
  await h.settle();
  assert.equal(text(said.at(-1)), 'This chat was deleted.');
  assert.equal(h.socket.of('session.report').length, 1);
});

test('an Allow that no call used is not valid any more after Stop', async () => {
  const h = harness();
  const CALL = { toolName: 'mcp__zernio__posts_create', input: { text: 'Hi' } };
  let free: boolean | null = null;
  const token = (ctx: Parameters<Program>[0]) => /\/t\/([0-9a-f]{64})/.exec(JSON.stringify(ctx.exec.argv))![1]!;
  h.container.programs = [
    async (ctx) => {
      await h.workspace.hold(token(ctx), { ...CALL, message: 'Allow?' });
      return ctx.killed;
    },
    // The turn goes on after the Allow, and is stopped before it makes the call.
    async (ctx) => {
      h.workspace.interruptChat('chat-1');
      return ctx.killed;
    },
    async (ctx) => {
      free = await h.workspace.useApproval(token(ctx), CALL.toolName, CALL.input);
      for (const line of claudeLines('s-1', 'ok')) ctx.out(line);
      return 0;
    },
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  const cardId = String((h.socket.of('request.opened')[0]!.payload as { requestId: string }).requestId);
  assert.equal(h.workspace.answerCard({ chatId: 'chat-1', cardId, allow: true, userId: 'u-1', userEmail: 'staff@example.com' }).ok, true);
  await h.settle();
  assert.equal(await h.send('chat-1', 'Something else'), null);
  await h.settle();
  assert.equal(free, false);
});

test('a question that nobody answers in time closes, and the chat says so', async () => {
  const h = harness();
  h.container.programs = [asks([BUDGET], [])];
  await h.send('chat-1', 'go');
  await h.settle();
  h.clock.now += CARD_MS + 1;
  await h.workspace.alarm();
  assert.deepEqual((h.socket.of('request.resolved')[0]!.payload as { resolution: unknown }).resolution, {
    cancelled: true,
    reason: 'expired',
  });
  assert.match(h.socket.texts().at(-1)!, /^notice: Nobody answered Madison's question in time/);
  assert.equal(h.socket.turns().at(-1), 'error');
  const heard: string[] = [];
  h.container.programs = [says(heard)];
  await h.send('chat-1', 'Hello again');
  await h.settle();
  assert.match(heard[0]!, /^\[Madison: nobody answered your last card.*\]\n\nHello again$/);
});

test('a job is offered none of them, and each call is refused before the object is asked', async () => {
  const job: Scope = { kind: 'job', jobId: 'j-1', turnId: 't-1' };
  let asked = 0;
  const showTool = async () => {
    asked += 1;
    return { ok: true as const };
  };
  assert.deepEqual((await serve(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), job, { showTool })).result!.tools, []);
  for (const name of CHAT_TOOLS) {
    const refused = await serve(toolCall(name, CHART), job, { showTool });
    assert.equal(refused.result!.isError, true);
    assert.equal(text(refused), `A job has no ${name}: only a chat has it.`);
  }
  assert.equal(asked, 0);
});

test('an object that fails or does not answer in time is a plain error with an id, and the reason is only in the log', async () => {
  const lines: string[] = [];
  const log = (line: string) => void lines.push(line);
  const failing = await serve(toolCall('render_chart', CHART), CHAT, {
    log,
    showTool: async () => {
      throw new Error('SQLITE_FULL at row 7');
    },
  });
  const silent = await serve(toolCall('propose_rule', RULE), CHAT, { log, showMs: 5, showTool: () => new Promise(() => {}) });
  for (const answer of [failing, silent]) {
    assert.equal(answer.result!.isError, true);
    assert.match(text(answer), /^Madison does not know whether the chat shows this\. .* \(Error ID: \w+\)$/);
  }
  assert.match(lines[0]!, /tools ws-test-1: render_chart.*SQLITE_FULL/);
  assert.match(lines[1]!, /did not answer in time/);
});

test('while a call waits to open its Allow card, a call that has its Allow does not start: the card would cut it off', async () => {
  const ALLOWED = { toolName: 'mcp__zernio__posts_create', input: { text: 'Hi' } };
  const OTHER = { toolName: 'mcp__zernio__posts_delete', input: { postId: 'p1' } };
  const h = harness({ deps: { textFirstMs: 20 } });
  const token = (ctx: Parameters<Program>[0]) => /\/t\/([0-9a-f]{64})/.exec(JSON.stringify(ctx.exec.argv))![1]!;
  const used: (boolean | null)[] = [];
  h.container.programs = [
    async (ctx) => {
      await h.workspace.hold(token(ctx), { ...ALLOWED, message: 'Allow?' });
      return ctx.killed;
    },
    async (ctx) => {
      const other = h.workspace.hold(token(ctx), { ...OTHER, message: 'Allow?' });
      used.push(await h.workspace.useApproval(token(ctx), ALLOWED.toolName, ALLOWED.input));
      assert.equal((await other).held, true);
      return ctx.killed;
    },
    async (ctx) => {
      used.push(await h.workspace.useApproval(token(ctx), ALLOWED.toolName, ALLOWED.input));
      return 0;
    },
  ];
  const answer = (at: number, allow: boolean) => {
    const cardId = String((h.socket.of('request.opened')[at]!.payload as { requestId: string }).requestId);
    h.workspace.answerCard({ chatId: 'chat-1', cardId, allow, userId: 'u-1', userEmail: 'staff@example.com' });
  };
  await h.send('chat-1', 'go');
  await h.settle();
  answer(0, true);
  await h.settle();
  answer(1, false);
  await h.settle();
  // The Allow was not lost: it counts in the next run.
  assert.deepEqual(used, [false, true]);
});
