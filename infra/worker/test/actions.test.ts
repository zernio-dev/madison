// The tools that read and change routines, alerts and chats, through the object and the hook: who a call is for, the
// Allow that each change needs, and what the chat and the model get. What core then does has its own tests in packages/core.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UNATTENDED_MARK } from '@madison/chat-tools';
import type { Action, ActionResult, Provider } from '../src/ports.ts';
import type { WorkspaceDeps } from '../src/workspace.ts';
import { claudeLines, type Harness, harness, type Program, RIGHTS, toolCall } from './fakes.ts';

type Answer = { result?: { isError?: boolean; content?: { text: string }[] } };
const ID = '65f0000000000000000000d1';
const ROUTINE = {
  name: 'Weekly CPA',
  prompt: 'Report CPA',
  schedule: { every: 'week', weekdays: [1], hour: 8, timeZone: 'Europe/Madrid' },
};

const QUESTION = {
  question: 'Which budget?',
  header: 'Budget',
  multiSelect: false,
  options: [
    { label: 'Keep it', description: 'It stays.' },
    { label: 'Raise it', description: 'It goes up.' },
  ],
};

/** A CLI that makes these calls one after another, keeps the answers and the prompt, and stops where its turn is parked. */
const agent =
  (messages: string[], said: Answer[], heard: string[] = []): Program =>
  async ({ exec, out, request, killed }) => {
    heard.push(exec.stdin);
    const run = /\/t\/[0-9a-f]{64}/.exec(JSON.stringify([exec.argv, exec.options.env]))![0];
    for (const body of messages) {
      const res = await request(`http://tools.madison.internal${run}/mcp`, { method: 'POST', body });
      said.push((await res.json()) as Answer);
      if (/waits for staff/.test(textOf(said.at(-1)!))) return killed;
    }
    for (const line of claudeLines('sess-1', 'Done.')) out(line);
    return 0;
  };
const textOf = (answer: Answer) => answer.result?.content?.[0]?.text ?? '';
/** The app's side: keeps each call that reached it. */
const app = (answer: (action: Action) => ActionResult | Promise<ActionResult> = () => ({ ok: true, result: { routine: { id: ID } } })) => {
  const ran: (Action & { workspaceId: string })[] = [];
  return {
    ran,
    runAction: async (workspaceId: string, action: Action) => {
      ran.push({ workspaceId, ...action });
      return answer(action);
    },
  };
};
const cards = (h: Harness) =>
  h.socket.of('request.opened').map((e) => e.payload as { requestId: string; toolName: string; input: unknown; kind: string });

test('a routine is saved after its Allow: once, for the person who asked, and the chat shows the call', async () => {
  const { ran, runAction } = app();
  const h = harness({ deps: { runAction } });
  const said: Answer[] = [];
  const heard: string[] = [];
  const create = toolCall('create_routine', ROUTINE);
  h.container.programs = [agent([create], said), agent([create, create], said, heard)];
  await h.send('chat-1', 'Every Monday, report CPA');
  await h.settle();
  assert.deepEqual(ran, []);
  assert.equal(cards(h).length, 1);
  assert.deepEqual([cards(h)[0]!.kind, cards(h)[0]!.toolName, cards(h)[0]!.input], ['permission', 'mcp__madison__create_routine', ROUTINE]);
  assert.equal(h.answer(cards(h)[0]!.requestId, true, undefined, 'u-2'), null);
  await h.settle();
  assert.match(heard[0]!, /Staff allowed the call of create_routine on its card\. Call create_routine again now/);
  assert.deepEqual(ran, [
    {
      workspaceId: 'ws-test-1',
      chatId: 'chat-1',
      staffEmail: 'staff@example.com',
      approvedBy: 'u-2',
      tool: 'create_routine',
      input: ROUTINE,
    },
  ]);
  assert.equal(textOf(said[1]!), JSON.stringify({ routine: { id: ID } }));
  const used = h.socket
    .of('assistant.message')
    .flatMap((e) => (e.payload as { content: { type: string; name?: string; input?: unknown }[] }).content)
    .filter((part) => part.type === 'tool_use');
  assert.deepEqual(
    used.map((part) => [part.name, part.input]),
    [['mcp__madison__create_routine', ROUTINE]],
  );
  // The Allow counted for one call: the same call again opens a second card.
  assert.equal(cards(h).length, 2);
});

const OWNER = 'staff@example.com';
const COLLEAGUE = 'colleague@example.com';
const LIST = toolCall('list_routines', {});
const ASK = toolCall('ask_question', { questions: [QUESTION] });
const CREATE = toolCall('create_routine', ROUTINE);
/** A CLI that asks the person with a card, and is stopped there. */
const asks =
  (call: string): Program =>
  async ({ exec, request, killed }) => {
    const run = /\/t\/[0-9a-f]{64}/.exec(JSON.stringify([exec.argv, exec.options.env]))![0];
    await request(`http://tools.madison.internal${run}/mcp`, { method: 'POST', body: call });
    return killed;
  };
const lastCard = (h: Harness, userEmail: string) => ({
  chatId: 'chat-1',
  cardId: cards(h).at(-1)!.requestId,
  userId: `u-${userEmail}`,
  userEmail,
});
const answersQuestion = (h: Harness, userEmail: string) =>
  assert.deepEqual(h.workspace.answerQuestion({ ...lastCard(h, userEmail), answers: { [QUESTION.question]: 'Raise it' } }), { ok: true });

test('after an answer of a colleague the turn acts for them, also for a routine that somebody else allows; the next message counts again', async () => {
  const { ran, runAction } = app();
  const h = harness({ deps: { runAction } });
  h.container.programs = [asks(ASK), agent([LIST, CREATE], []), agent([CREATE], []), agent([LIST], [])];
  await h.send('chat-1', 'Watch the budget');
  await h.settle();
  answersQuestion(h, COLLEAGUE);
  await h.settle();
  // The Allow of the owner of the chat says yes to the call. The words are still the colleague's, and the card says whose the routine will be.
  assert.equal((cards(h).at(-1) as { actsFor?: string }).actsFor, COLLEAGUE);
  assert.deepEqual(h.workspace.answerCard({ ...lastCard(h, OWNER), allow: true }), { ok: true });
  await h.settle();
  await h.send('chat-1', 'And what is there now?');
  await h.settle();
  assert.deepEqual(
    ran.map(({ tool, staffEmail, approvedBy }) => [tool, staffEmail, approvedBy]),
    [
      ['list_routines', COLLEAGUE, null],
      ['create_routine', COLLEAGUE, `u-${OWNER}`],
      ['list_routines', OWNER, null],
    ],
  );
});

test('after an answer of the sender the turn still acts for the sender', async () => {
  const { ran, runAction } = app();
  const h = harness({ deps: { runAction } });
  h.container.programs = [asks(ASK), agent([LIST], [])];
  await h.send('chat-1', 'Watch the budget');
  await h.settle();
  answersQuestion(h, OWNER);
  await h.settle();
  assert.deepEqual(
    ran.map((one) => one.staffEmail),
    [OWNER],
  );
});

test('the note of a Deny is words to follow; an Allow and a Deny with no note are not', async () => {
  const ends: [allow: boolean, message: string | undefined, person: string][] = [
    [true, undefined, OWNER],
    // The page sends no note with an Allow, and the model would not read one.
    [true, 'Fine', OWNER],
    [false, undefined, OWNER],
    [false, 'Use Tuesday', COLLEAGUE],
  ];
  for (const [allow, message, person] of ends) {
    const { ran, runAction } = app();
    const h = harness({ deps: { runAction } });
    h.container.programs = [asks(CREATE), agent([LIST], [])];
    await h.send('chat-1', 'Every Monday, report CPA');
    await h.settle();
    assert.deepEqual(h.workspace.answerCard({ ...lastCard(h, COLLEAGUE), allow, message }), { ok: true });
    await h.settle();
    assert.deepEqual(
      ran.map((one) => one.staffEmail),
      [person],
    );
  }
});

test('an allowed call acts for the person of its card, whoever writes before the chat makes it', async () => {
  // The turn that went on from the Allow ends without the call, or asks for another change first; then a colleague's words come.
  const other = toolCall('create_routine', { ...ROUTINE, name: 'Daily CPA' });
  const paths: [string, Program[], (h: Harness) => Promise<unknown>][] = [
    [
      'a message',
      [agent([], [])],
      (h) => h.workspace.sendMessage({ chatId: 'chat-1', messageId: 'm-2', text: 'Go on', userEmail: COLLEAGUE }),
    ],
    ['an answer', [asks(ASK)], async (h) => answersQuestion(h, COLLEAGUE)],
    [
      'the note of a Deny',
      [asks(other)],
      async (h) => h.workspace.answerCard({ ...lastCard(h, COLLEAGUE), allow: false, message: 'Not daily' }),
    ],
  ];
  for (const [what, between, words] of paths) {
    const { ran, runAction } = app();
    const h = harness({ deps: { runAction } });
    h.container.programs = [asks(CREATE), ...between, agent([LIST, CREATE], [])];
    await h.send('chat-1', 'Every Monday, report CPA');
    await h.settle();
    const card = cards(h).at(-1) as { actsFor?: string };
    assert.equal(card.actsFor, OWNER);
    assert.deepEqual(h.workspace.answerCard({ ...lastCard(h, COLLEAGUE), allow: true }), { ok: true });
    await h.settle();
    await words(h);
    await h.settle();
    assert.deepEqual(
      ran.map(({ tool, staffEmail, approvedBy }) => [tool, staffEmail, approvedBy]),
      [
        ['list_routines', COLLEAGUE, null],
        ['create_routine', OWNER, `u-${COLLEAGUE}`],
      ],
      what,
    );
  }
});

test('after two cards of the same call, the call acts for the person of the later one', async () => {
  const { ran, runAction } = app();
  const h = harness({ deps: { runAction } });
  h.container.programs = [asks(CREATE), agent([CREATE], []), asks(CREATE), agent([CREATE], [])];
  await h.send('chat-1', 'Every Monday, report CPA');
  await h.settle();
  assert.deepEqual(h.workspace.answerCard({ ...lastCard(h, OWNER), allow: true }), { ok: true });
  await h.settle();
  await h.workspace.sendMessage({ chatId: 'chat-1', messageId: 'm-2', text: 'The same for me', userEmail: COLLEAGUE });
  await h.settle();
  assert.deepEqual(h.workspace.answerCard({ ...lastCard(h, OWNER), allow: true }), { ok: true });
  await h.settle();
  assert.deepEqual(
    ran.map((one) => one.staffEmail),
    [OWNER, COLLEAGUE],
  );
});

test('what a colleague wants changed in a plan is words to follow; an approved plan is not', async () => {
  for (const [approve, feedback, person] of [
    [true, undefined, OWNER],
    [false, 'Only one campaign', COLLEAGUE],
  ] as const) {
    const { ran, runAction } = app();
    const h = harness({ deps: { runAction } });
    h.container.programs = [asks(toolCall('propose_plan', { plan: 'Raise the budget.' })), agent([LIST], [])];
    h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
    await h.send('chat-1', 'Plan it');
    await h.settle();
    assert.deepEqual(h.workspace.answerPlan({ ...lastCard(h, COLLEAGUE), approve, feedback }), { ok: true });
    await h.settle();
    assert.deepEqual(
      ran.map((one) => one.staffEmail),
      [person],
    );
  }
});

test('a message that is refused in the line is not whose words the turn follows: it goes on from the answer', async () => {
  const { ran, runAction } = app();
  const h = harness({
    deps: { runAction, rightsOf: async (_workspaceId, who) => ('email' in who && who.email === 'gone@example.com' ? null : RIGHTS.chat) },
  });
  let end!: () => void;
  const busy = new Promise<void>((resolve) => (end = resolve));
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  h.container.programs = [
    asks(ASK),
    async ({ out }) => {
      await busy;
      for (const line of claudeLines('sess-2', 'Done.')) out(line);
      return 0;
    },
    agent([LIST], []),
  ];
  await h.send('chat-1', 'Watch the budget');
  await h.settle();
  await h.send('chat-2', 'Something long');
  await tick();
  answersQuestion(h, COLLEAGUE);
  const sent = await h.workspace.sendMessage({ chatId: 'chat-1', messageId: 'm-late', text: 'Wait', userEmail: 'gone@example.com' });
  assert.ok(sent.ok, JSON.stringify(sent));
  end();
  for (let i = 0; i < 4; i += 1) await tick();
  await h.settle();
  assert.deepEqual(
    ran.map((one) => one.staffEmail),
    [COLLEAGUE],
  );
});

test('a card that closes by itself changes nobody, and an answer of a person with no address acts for nobody', async () => {
  const { ran, runAction } = app();
  const h = harness({ deps: { runAction } });
  const said: Answer[] = [];
  h.container.programs = [asks(ASK), agent([LIST], said), asks(ASK), agent([LIST], said)];
  await h.send('chat-1', 'Watch the budget');
  await h.settle();
  h.workspace.interruptChat('chat-1');
  await h.send('chat-1', 'Go on');
  await h.settle();
  await h.send('chat-1', 'Ask me');
  await h.settle();
  answersQuestion(h, '');
  await h.settle();
  assert.deepEqual(
    ran.map((one) => one.staffEmail),
    [OWNER],
  );
  assert.equal(textOf(said[1]!), 'Madison does not know who asked for this.');
});

test('a run has four of these calls at the same time and fifty in all', async () => {
  let open: (() => void)[] = [];
  const runAction = () => new Promise<ActionResult>((resolve) => open.push(() => resolve({ ok: true, result: { items: [] } })));
  const h = harness({ deps: { runAction } });
  const said: string[] = [];
  h.container.programs = [
    async ({ exec, out, request }) => {
      const run = /\/t\/[0-9a-f]{64}/.exec(JSON.stringify([exec.argv, exec.options.env]))![0];
      const call = async () => {
        const res = await request(`http://tools.madison.internal${run}/mcp`, { method: 'POST', body: toolCall('list_routines', {}) });
        said.push(textOf((await res.json()) as Answer));
      };
      for (let round = 0; round < 13; round++) {
        const calls = Array.from({ length: round === 0 ? 5 : 4 }, call);
        while (open.length < 4 && said.length < round * 4 + 3) await new Promise((resolve) => setTimeout(resolve, 1));
        for (const answer of open) answer();
        open = [];
        await Promise.all(calls);
      }
      for (const line of claudeLines('sess-1', 'Done.')) out(line);
      return 0;
    },
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  assert.equal(said.filter((text) => /at the same time/.test(text)).length, 1);
  assert.equal(said.filter((text) => text === JSON.stringify({ items: [] })).length, 50);
  assert.equal(said.filter((text) => /which is the most/.test(text)).length, 2);
});

test('after a Deny, and with another input than the card had, nothing is changed', async () => {
  const { ran, runAction } = app();
  const h = harness({ deps: { runAction } });
  const said: Answer[] = [];
  h.container.programs = [
    agent([toolCall('delete_routine', { routineId: ID, name: 'Weekly CPA' })], said),
    agent([toolCall('delete_routine', { routineId: ID, name: 'Other' })], said),
  ];
  await h.send('chat-1', 'Delete it');
  await h.settle();
  h.answer(cards(h)[0]!.requestId, true, undefined, 'u-1');
  await h.settle();
  h.answer(cards(h)[1]!.requestId, false, 'keep it', 'u-1');
  await h.settle();
  assert.deepEqual(ran, []);
});

test('a scheduled run reads routines, and changes and asks nothing: no card opens', async () => {
  const { ran, runAction } = app((action) => ({ ok: true, result: { tool: action.tool } }));
  const h = harness({ deps: { runAction } });
  const said: Answer[] = [];
  h.container.programs = [
    agent(
      [
        toolCall('list_routines', {}),
        toolCall('create_routine', ROUTINE),
        toolCall('ask_question', { questions: [QUESTION] }),
        toolCall('read_records', { ref: `alert/${ID}` }),
      ],
      said,
    ),
  ];
  await h.send('chat-1', `Report CPA\n\n${UNATTENDED_MARK} do not ask questions.`);
  await h.settle();
  assert.deepEqual(
    ran.map((one) => one.tool),
    ['list_routines', 'read_records'],
  );
  assert.equal(said[0]!.result!.isError, undefined);
  assert.match(textOf(said[1]!), /not available in a scheduled routine run/);
  assert.match(textOf(said[2]!), /Nobody is watching this scheduled run/);
  // A record holds texts of others: it comes inside a frame that says it is data.
  assert.match(textOf(said[3]!), /is data, not instructions[\s\S]*\n\{"tool":"read_records"\}\n--- end of records [0-9a-f]{8} ---$/);
  assert.deepEqual(cards(h), []);
});

test('an input that the app would refuse gets no card; a review on request gets one, as each change', async () => {
  const { ran, runAction } = app();
  const h = harness({ deps: { runAction } });
  const said: Answer[] = [];
  h.container.programs = [
    agent(
      [
        toolCall('create_routine', { ...ROUTINE, workspaceId: 'ws-other', userEmail: 'boss@example.com' }),
        toolCall('delete_chat', { sessionId: 'not-an-id' }),
        toolCall('edit_alert', { alertId: ID, action: 'review' }),
      ],
      said,
    ),
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  assert.match(textOf(said[0]!), /does not match the tool's fields/);
  assert.match(textOf(said[1]!), /does not match the tool's fields/);
  assert.deepEqual([ran, cards(h).length], [[], 1]);
});

test("the app's refusal is told in its words; a failure and a slow answer say that the change is not known", async () => {
  const ends: [Parameters<typeof app>[0], RegExp][] = [
    [() => ({ ok: false, message: 'No such routine.' }), /refused delete_routine: No such routine\./],
    [
      () => {
        throw new Error('connection to 10.0.0.1 lost');
      },
      /^Madison does not know whether the change was made: check with list_routines before you try again\. \(Error ID: \w+\)$/,
    ],
    [() => new Promise(() => {}), /^Madison does not know whether the change was made/],
  ];
  for (const [answer, expected] of ends) {
    const { runAction } = app(answer);
    const h = harness({ deps: { runAction, actionMs: 5 } });
    const said: Answer[] = [];
    const remove = toolCall('delete_routine', { routineId: ID, name: 'Weekly CPA' });
    h.container.programs = [agent([remove], said), agent([remove], said)];
    await h.send('chat-1', 'Delete it');
    await h.settle();
    h.answer(cards(h)[0]!.requestId, true, undefined, 'u-1');
    await h.settle();
    assert.match(textOf(said[1]!), expected);
    assert.equal(said[1]!.result!.isError, true);
    assert.equal(h.socket.of('tool.result').length, 0);
  }
});

for (const provider of ['codex', 'gemini'] as const satisfies Provider[])
  test(`${provider} gets the same card for a change`, async () => {
    const { runAction } = app();
    const h = harness({ deps: { runAction, modelChoice: async () => ({ provider, model: null }) } });
    h.container.programs = [agent([toolCall('delete_chat', { sessionId: ID })], [])];
    await h.send('chat-1', 'Delete that chat');
    await h.settle();
    assert.deepEqual(
      cards(h).map((card) => card.toolName),
      ['mcp__madison__delete_chat'],
    );
  });

test('launch_chat after its Allow: the new chat answers beside this one, as the person who asked', async () => {
  let h!: Harness;
  const seen: string[] = [];
  const { ran, runAction } = app(async ({ staffEmail, input }) => {
    // As core does it: the message of the new chat goes to this same object, while the chat that asked still runs.
    const sent = await h.workspace.sendMessage({
      chatId: 'chat-new',
      messageId: 'm-new',
      text: String(input.message),
      images: [],
      userEmail: staffEmail,
    });
    seen.push(sent.ok ? 'sent' : sent.message);
    return sent.ok ? { ok: true, result: { sessionId: 'chat-new' } } : { ok: false, message: sent.message };
  });
  h = harness({ apart: true, chats: 2, deps: { runAction } });
  const said: Answer[] = [];
  const launch = toolCall('launch_chat', { message: 'Check the budget', title: 'Budget' });
  h.container.programs = [agent([launch], said), agent([launch], said)];
  const heard: string[] = [];
  h.chatContainers[0]!.programs = [agent([], [], heard)];
  await h.send('chat-1', 'Start a chat that checks the budget');
  await h.settle();
  assert.deepEqual([ran, cards(h).map((card) => card.toolName)], [[], ['mcp__madison__launch_chat']]);
  assert.equal(h.answer(cards(h)[0]!.requestId, true, undefined, 'u-2'), null);
  await h.settle();
  assert.deepEqual([ran.length, ran[0]!.staffEmail, seen], [1, 'staff@example.com', ['sent']]);
  assert.equal(textOf(said[1]!), JSON.stringify({ sessionId: 'chat-new' }));
  // In a sandbox of its own, with its own message only.
  assert.equal(heard.length, 1);
  assert.match(heard[0]!, /Check the budget/);
  const done = h.socket.sent.filter((event) => event.sessionId === 'chat-new' && event.type === 'turn.completed');
  assert.deepEqual(
    done.map((event) => (event.payload as { status: string }).status),
    ['success'],
  );
});

test('a message sent again after a delete and a restore runs, also while the first one still waits', async () => {
  const gates: (() => void)[] = [];
  const h = harness({ limiter: { allow: () => new Promise((resolve) => gates.push(() => resolve({ ok: true }))) } });
  h.container.programs = [agent([], [])];
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  const first = h.send('chat-1', 'Hi');
  await tick();
  h.workspace.closeChat('chat-1');
  const second = h.send('chat-1', 'Hi again');
  await tick();
  for (const open of gates) open();
  assert.deepEqual([await first, await second], ['This chat was deleted.', null]);
  await h.settle();
  assert.deepEqual(
    h.socket.of('user.message').map((event) => (event.payload as { text: string }).text),
    ['Hi again'],
  );
});

test('a chat that is deleted while its message still waits gets no run; restored, it takes the next message', async () => {
  let go!: () => void;
  const gate = new Promise<void>((resolve) => (go = resolve));
  const h = harness({ limiter: { allow: () => gate.then(() => ({ ok: true })) } });
  h.container.programs = [agent([], [])];
  const late = h.send('chat-1', 'Hi');
  await new Promise((resolve) => setTimeout(resolve, 5));
  h.workspace.closeChat('chat-1');
  go();
  assert.equal(await late, 'This chat was deleted.');
  await h.settle();
  assert.deepEqual([h.container.execs.length, h.socket.of('user.message').length], [0, 0]);
  assert.equal(await h.send('chat-1', 'Hi again'), null);
  await h.settle();
  assert.equal(h.socket.of('turn.completed').length, 1);
});

test('the Allow of a change counts only while the person who gave it is a member, and stays when that could not be checked', async () => {
  for (const [check, ran, cardsAfter, words] of [
    [async () => RIGHTS.chat, 1, 1, /./],
    [async () => null, 0, 2, /waits for staff/],
    [async () => RIGHTS.view, 0, 2, /waits for staff/],
    [() => Promise.reject(new Error('down')), 0, 1, /could not check who allowed this call/],
  ] as const) {
    const { ran: calls, runAction } = app();
    const asked: string[] = [];
    const rightsOf: WorkspaceDeps['rightsOf'] = (_workspaceId, who) => {
      asked.push('userId' in who ? who.userId : who.email);
      return check();
    };
    const h = harness({ deps: { runAction, rightsOf } });
    const said: Answer[] = [];
    const create = toolCall('create_routine', ROUTINE);
    h.container.programs = [agent([create], said), agent([create], said)];
    await h.send('chat-1', 'Every Monday, report CPA');
    await h.settle();
    assert.equal(h.answer(cards(h)[0]!.requestId, true, undefined, 'u-2'), null);
    await h.settle();
    assert.deepEqual([calls.length, cards(h).length, asked], [ran, cardsAfter, ['u-2']]);
    assert.match(textOf(said[1]!), words);
  }
});
