// Plan mode of a cloud chat (ZERNIO-5043): the model hands its plan over with propose_plan, whatever its CLI. The chat gets the plan card
// of a self-hosted chat; before staff approve the plan, no call of the chat changes ads, routines, alerts, chats or the brain. A report may
// be published: it is an answer in the chat.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UNATTENDED_MARK } from '@madison/chat-tools';
import type { Provider } from '../src/ports.ts';
import { afterHistory, claudeLines, harness, type Program, toolCall } from './fakes.ts';

const PLAN = '## Pause two campaigns\n\n1. Pause "Summer Sale".\n2. Pause "Brand".';
const REFUSED = /This chat is in plan mode: Madison reads and plans, and makes changes only after staff approve the plan\./;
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

/** A CLI that sends each call to a host of the hook and keeps the answers' text; `plans`: it works on until its turn stops. */
const agent =
  (
    bodies: [host: 'tools' | 'zernio', body: string][],
    {
      said = [],
      heard = [],
      provider = 'claude',
      plans = false,
    }: { said?: string[]; heard?: string[]; provider?: Provider; plans?: boolean },
  ): Program =>
  async (ctx) => {
    heard.push(afterHistory(ctx.exec.stdin));
    const run = /\/t\/[0-9a-f]{64}/.exec(JSON.stringify([ctx.exec.argv, ctx.exec.options.env]))![0];
    // A CLI names its session before it calls anything.
    if (plans) ctx.out(LINES[provider][0]!);
    for (const [host, body] of bodies) {
      const res = await ctx.request(`http://${host}.madison.internal${run}/mcp`, { method: 'POST', body });
      said.push(await res.text());
    }
    if (plans) return ctx.killed;
    for (const line of LINES[provider]) ctx.out(line);
    return 0;
  };
const propose = (plan: unknown = PLAN) => ['tools', toolCall('propose_plan', { plan })] as ['tools', string];
const modeOf = (h: ReturnType<typeof harness>) =>
  h.socket.of('mode.changed').map((e) => (e.payload as { permissionMode: string }).permissionMode);
const layKinds = (h: ReturnType<typeof harness>) =>
  h.container.execs.filter((e) => e.argv.includes('/opt/madison/cloud/sandbox/agent-folder.mts')).map((e) => e.argv[6]);

for (const provider of ['claude', 'codex', 'gemini'] as const)
  test(`${provider}: a plan is a card; feedback keeps plan mode, and an approved plan is carried out`, async () => {
    const said: string[] = [];
    const heard: string[] = [];
    const h = harness({ deps: { modelChoice: async () => ({ provider, model: null }) } });
    h.container.programs = [
      agent([propose()], { said, heard, provider, plans: true }),
      agent([propose('Pause only "Brand".')], { said, heard, provider, plans: true }),
      agent([], { heard, provider }),
    ];
    // Before the first message of the chat, as the page does it.
    assert.deepEqual(h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' }), { ok: true });
    await h.send('chat-1', 'Pause what does not work');
    await h.settle();
    assert.match(heard[0]!, /this chat is in plan mode[\s\S]*Pause what does not work$/);
    assert.match(said[0]!, /Your turn stops here/);
    const [opened] = h.socket.of('request.opened').map((e) => e.payload as Record<string, unknown>);
    const id = String(opened!.requestId);
    assert.deepEqual(opened, { requestId: id, kind: 'plan', toolUseId: id, plan: PLAN });
    const blocks = h.socket.of('assistant.message').flatMap((e) => (e.payload as { content: object[] }).content);
    assert.deepEqual(blocks[0], { type: 'tool_use', id, name: 'ExitPlanMode', input: { plan: PLAN } });
    assert.equal(h.socket.turns().at(-1), 'parked');

    const person = { chatId: 'chat-1', cardId: id, userId: 'u-1', userEmail: 'staff@example.com' };
    // Not an Allow, not an answer, and not from another chat.
    assert.equal(h.workspace.answerCard({ ...person, allow: true }).ok, false);
    assert.equal(h.workspace.answerQuestion({ ...person, answers: { x: 'y' } }).ok, false);
    assert.equal(h.workspace.answerPlan({ ...person, chatId: 'chat-2', approve: true }).ok, false);
    assert.deepEqual(h.workspace.answerPlan({ ...person, approve: false, feedback: 'Keep "Summer Sale".' }), { ok: true });
    assert.equal(h.workspace.answerPlan({ ...person, approve: true }).ok, false);
    await h.settle();
    assert.match(heard[1]!, /What they want changed: Keep "Summer Sale"\.\n\nThe chat stays in plan mode\./);
    assert.deepEqual(modeOf(h), ['plan']);

    const next = String((h.socket.of('request.opened')[1]!.payload as { requestId: string }).requestId);
    assert.deepEqual(h.workspace.answerPlan({ ...person, cardId: next, approve: true }), { ok: true });
    await h.settle();
    assert.match(heard[2]!, /^Staff approved your plan\. The chat is not in plan mode any more\. Carry the plan out now\.$/);
    assert.deepEqual(modeOf(h), ['plan', 'default']);
    assert.deepEqual(
      h.socket.of('request.resolved').map((e) => (e.payload as { kind: string; resolution: object }).resolution),
      [{ decision: 'reject', feedback: 'Keep "Summer Sale".' }, { decision: 'approve' }],
    );
    assert.deepEqual(layKinds(h), ['chat-plan', 'chat-plan', 'chat-reads-only']);
    assert.equal(h.socket.turns().at(-1), 'done');
  });

test('in plan mode a chat reads, and no call changes anything or opens an Allow card, also when the mode is set while the turn runs', async () => {
  const ran: string[] = [];
  const said: string[] = [];
  const h = harness({
    deps: {
      runAction: async (_ws, action) => {
        ran.push(action.tool);
        return { ok: true, result: { items: [] } };
      },
    },
  });
  const zernio = (name: string, args: object = {}) =>
    ['zernio', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })] as ['zernio', string];
  const work = agent(
    [
      zernio('ad_campaigns_list_ad_campaigns'),
      zernio('ad_campaigns_update_ad_campaign_status', { campaign_id: '1', status: 'PAUSED', stage: true }),
      zernio('posts_create', { text: 'Hi' }),
      ['tools', toolCall('list_routines', {})],
      ['tools', toolCall('delete_chat', { sessionId: '65f0000000000000000000ab' })],
      // A read that would publish a page: it needs an Allow, so not in plan mode.
      zernio('conversion_audit_audit_conversion_tracking', { url: 'https://shop.example', public: true }),
    ],
    { said },
  );
  h.container.programs = [
    async (ctx) => {
      h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
      return work(ctx);
    },
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  assert.doesNotMatch(said[0]!, REFUSED);
  for (const i of [1, 2, 4, 5]) assert.match(said[i]!, REFUSED, `call ${i}`);
  assert.deepEqual(ran, ['list_routines']);
  assert.deepEqual(h.socket.cards(), []);
});

test('a plan is refused outside plan mode, when it is empty, and when nobody watches; a wrong mode or chat id changes nothing', async () => {
  const said: string[] = [];
  const h = harness();
  h.container.programs = [agent([propose()], { said }), agent([propose(' '), propose()], { said })];
  await h.send('chat-1', 'go');
  await h.settle();
  assert.match(said[0]!, /not in plan mode, so there is nothing to approve/);
  assert.equal(h.workspace.setChatMode({ chatId: '../x', permissionMode: 'plan' }).ok, false);
  assert.equal(h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'bypassPermissions' as 'plan' }).ok, false);
  h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
  h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
  assert.deepEqual(modeOf(h), ['plan']);
  await h.send('chat-1', `go\n\n${UNATTENDED_MARK} do not ask questions.`);
  await h.settle();
  assert.match(said[1]!, /Invalid plan, fix it and call again/);
  assert.match(said[2]!, /Nobody is watching/);
  assert.deepEqual(h.socket.cards(), []);
});

test('Stop and time close a plan card; the chat stays in plan mode, and a chat deleted for good is in no mode', async () => {
  const h = harness();
  h.container.programs = [agent([propose()], { plans: true }), agent([propose()], { plans: true }), agent([], {})];
  h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
  await h.send('chat-1', 'go');
  await h.settle();
  h.workspace.interruptChat('chat-1');
  await h.send('chat-1', 'again');
  await h.settle();
  h.clock.now += 40 * 24 * 60 * 60 * 1000;
  await h.workspace.alarm();
  await h.settle();
  assert.deepEqual(
    h.socket.of('request.resolved').map((e) => (e.payload as { resolution: object }).resolution),
    [
      { cancelled: true, reason: 'interrupted' },
      { cancelled: true, reason: 'expired' },
    ],
  );
  assert.match(h.socket.texts().at(-1)!, /Nobody answered Madison's plan in time/);
  assert.deepEqual(modeOf(h), ['plan']);
  assert.deepEqual(await h.workspace.purgeChat('chat-1'), { ok: true });
  await h.send('chat-1', 'new');
  await h.settle();
  assert.equal(layKinds(h).at(-1), 'chat-reads-only');
});

test('a plan that staff send back is planned again, also when plan mode was turned off; an Allow given in plan mode runs nothing', async () => {
  const heard: string[] = [];
  const h = harness();
  const stops: Program = async (ctx) => {
    heard.push(afterHistory(ctx.exec.stdin));
    const token = /\/t\/([0-9a-f]{64})/.exec(JSON.stringify([ctx.exec.argv, ctx.exec.options.env]))![1]!;
    await h.workspace.hold(token, { toolName: 'mcp__zernio__posts_create', input: { text: 'Hi' }, message: 'Allow?' });
    return ctx.killed;
  };
  h.container.programs = [agent([propose()], { plans: true, heard }), agent([], { heard }), stops, agent([], { heard })];
  h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
  await h.send('chat-1', 'go');
  await h.settle();
  h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'default' });
  const by = { chatId: 'chat-1', userId: 'u1', userEmail: 'staff@example.com' };
  const card = (h.socket.of('request.opened')[0]!.payload as { requestId: string }).requestId;
  assert.equal(h.workspace.answerPlan({ ...by, cardId: card, approve: false, feedback: 'Only one.' }).ok, true);
  await h.settle();
  assert.deepEqual(modeOf(h), ['plan', 'default', 'plan']);
  assert.match(heard[1]!, /What they want changed: Only one\.\n\nThe chat stays in plan mode/);

  h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'default' });
  await h.send('chat-1', 'post it');
  await h.settle();
  h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
  const post = (h.socket.of('request.opened')[1]!.payload as { requestId: string }).requestId;
  assert.equal(h.workspace.answerCard({ ...by, cardId: post, allow: true }).ok, true);
  await h.settle();
  assert.match(heard[3]!, /the chat is in plan mode now, so it does not run: put it in the plan/);
  assert.doesNotMatch(heard[3]!, /again now with exactly/);
});

test('plan mode that is set while a call waits to open its Allow card: no card opens', async () => {
  const h = harness({ deps: { textFirstMs: 20 } });
  let held: { held: boolean; reason?: string } | null = null;
  h.container.programs = [
    async ({ exec }) => {
      const token = /\/t\/([0-9a-f]{64})/.exec(JSON.stringify(exec.argv))![1]!;
      const call = h.workspace.hold(token, { toolName: 'mcp__zernio__posts_create', input: {}, message: 'Allow?' });
      assert.equal(h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' }).ok, true);
      held = await call;
      return 0;
    },
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  assert.equal(held!.held, false);
  assert.match(held!.reason!, REFUSED);
  assert.deepEqual(h.socket.of('request.opened'), []);
});
