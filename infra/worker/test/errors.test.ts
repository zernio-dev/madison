// What a person reads when a turn or a job of the cloud fails: Madison's own words with an error id, and nothing of the provider's answer,
// the sandbox or the storage. The raw error is in the Worker's log, under the same id, with its keys and emails masked.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FAKE_SECRETS, fakeProviderError, fakeSecretsIn, leaksIn } from '../../../packages/errors/src/leaks.ts';
import { parseLine } from '../src/cli.ts';
import { modelErrorKind } from '@madison/errors';
import { SEARCHES_USED } from '../src/web-search.ts';
import { claudeLines, harness, type Program, runAddresses, toolCall } from './fakes.ts';

const SCHEMA = { type: 'object', properties: { said: { type: 'string' } }, required: ['said'], additionalProperties: false };
const ERROR_ID = /\(Error ID: ([2-9A-Z]{8})\)$/;

/** Claude Code's two lines for a refused model call, as the CLI writes them: its "answer" holds the provider's whole body. */
const refusedLines = (status: number, type: string): string[] => {
  const text = `API Error: ${status} ${fakeProviderError(type)}`;
  return [
    claudeLines('sess-1', '')[0]!,
    JSON.stringify({ type: 'system', subtype: 'model_fallback', content: text }),
    JSON.stringify({
      type: 'assistant',
      is_api_error_message: true,
      api_error_status: status,
      api_error_type: type,
      error: type,
      message: { model: '<synthetic>', content: [{ type: 'text', text }] },
    }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: true, api_error_status: status, session_id: 'sess-1', result: text }),
  ];
};
const refuses =
  (status: number, type: string): Program =>
  async ({ out }) => {
    for (const line of refusedLines(status, type)) out(line);
    return 1;
  };

type Harness = ReturnType<typeof harness>;

/** Everything that the browser got, live and as the stored history, holds nothing private; the last notice is the text. */
function lastNotice(h: Harness): string {
  const sent = JSON.stringify(h.socket.sent);
  assert.deepEqual(fakeSecretsIn(sent), []);
  assert.doesNotMatch(sent, /API Error|request_id|req_fake/);
  const text = String((h.socket.of('error').at(-1)!.payload as { message: unknown }).message);
  assert.deepEqual(leaksIn(text), [], text);
  return text;
}

/** What the Brain step reads of the same chat: the text of its last error, and how its turn ended (packages/core/madison/chat/run-end.ts). */
async function lastOfBuild(h: Harness): Promise<unknown[]> {
  const run = await h.workspace.brainRun('chat-1');
  const [error, end] = run.ok ? run.last.slice(-2) : [];
  assert.deepEqual([error?.type, end?.type], ['error', 'turn.completed']);
  return [error?.payload.message, end?.payload.status];
}

/** The log has one line with the id of the text, and it holds no key, token, login or email. */
function logged(h: Harness, text: string): string {
  const id = ERROR_ID.exec(text)?.[1];
  assert.ok(id, `an error id in: ${text}`);
  const line = h.logs.find((l) => l.includes(`error ${id} `));
  assert.ok(line, 'the log has the id');
  for (const name of ['providerKey', 'zernioKey', 'bearer', 'email', 'database'] as const)
    assert.ok(!line.includes(FAKE_SECRETS[name]), name);
  return line;
}

for (const [status, type, says, logs] of [
  // A refused key can be in the provider's text: the log gets one word in its place.
  [401, 'authentication_error', /^Anthropic refused the key that Madison uses/, /\(claude\): the key was refused: invalid$/],
  [400, 'invalid_request_error', /^This answer is not finished, and Madison does not know why\. Try again\./, /400/],
  [429, 'rate_limit_error', /^Anthropic got too many calls from your key/, /429/],
  [529, 'overloaded_error', /^Anthropic is busy now\. This is not a problem with your key or with Madison: try again/, /529/],
] as const)
  test(`a provider's ${status} full of private values reaches the chat as a plain text with an id`, async () => {
    const h = harness();
    h.container.programs = [refuses(status, type)];
    await h.send('chat-1', 'Hi');
    await h.settle();
    const text = lastNotice(h);
    assert.match(text, says);
    assert.match(logged(h, text), logs);
    assert.equal(h.socket.of('assistant.message').length, 0, "the provider's answer is not Madison's");
    assert.equal(h.socket.of('error').length, 1);
    // Beside the words: what the page can offer an owner to change.
    const { kind, provider } = h.socket.of('error')[0]!.payload as { kind?: string; provider?: string };
    assert.deepEqual([kind, provider], status === 400 ? [undefined, undefined] : [modelErrorKind({ status, type }), 'claude']);
    assert.equal(h.socket.turns().at(-1), 'error');
    assert.deepEqual(await lastOfBuild(h), [text, 'error']);
  });

test("the log gets the start of a provider's error, masked before the cut", async () => {
  for (let before = 280; before < 300; before += 3) {
    const h = harness();
    const text = `API Error: 400 ${'x '.repeat(150)}`.slice(0, before) + ' someone.else@other-company.example and the rest of the prompt';
    h.container.programs = [
      async ({ out }) => {
        out(claudeLines('sess-1', '')[0]!);
        out(
          JSON.stringify({ type: 'result', subtype: 'success', is_error: true, api_error_status: 400, session_id: 'sess-1', result: text }),
        );
        return 1;
      },
    ];
    await h.send('chat-1', 'Hi');
    await h.settle();
    const line = logged(h, lastNotice(h));
    assert.match(line, /API Error: 400 x x/);
    assert.doesNotMatch(line, /someone|rest of the prompt/, `the address at character ${before}`);
  }
});

test('a job that the provider refuses ends with a plain text, kept for the page of the runs', async () => {
  const h = harness();
  h.container.programs = [refuses(401, 'authentication_error')];
  const answer = await h.workspace.runJob('job-1', 'Check', SCHEMA);
  assert.equal(answer.status, 'failed');
  const text = answer.status === 'failed' ? answer.error : '';
  assert.deepEqual([...leaksIn(text), ...fakeSecretsIn(text)], []);
  assert.match(text, /^Anthropic refused the key .* Later checks run as planned\./);
  assert.match(logged(h, text), /: the key was refused: invalid$/);
});

test("the errors of Codex and the Gemini CLI are signals for the log, never a chat's text", () => {
  const raw = `unexpected status 401 Unauthorized: ${fakeProviderError()}, url: http://ai.madison.internal/t/abc/openai/v1/responses`;
  for (const event of [
    parseLine('codex', JSON.stringify({ type: 'turn.failed', error: { message: raw } })),
    parseLine('codex', JSON.stringify({ type: 'error', message: raw })),
    parseLine('gemini', JSON.stringify({ type: 'result', status: 'error', error: { type: 'ApiError', message: raw } })),
  ]) {
    assert.equal(event?.text, undefined);
    assert.equal(event?.error?.text, raw);
  }
});

test('a workspace that cannot start says so in plain words; the reason is in the log', async () => {
  const h = harness();
  h.mounts.fail = true;
  await h.send('chat-1', 'Hi');
  await h.settle();
  const text = lastNotice(h);
  assert.match(text, /^Madison could not start this answer\. Send your message again in a minute\./);
  assert.match(logged(h, text), /the mount failed/);
  const job = await h.workspace.runJob('job-1', 'Check', SCHEMA);
  assert.equal(job.status, 'not-started');
  assert.match(job.status === 'not-started' ? job.error : '', /^Madison could not run the job\. \(Error ID: /);
});

/** A CLI that asks the model through the hook and ends as Claude Code does on a refusal. */
const asksModel: Program = async ({ exec, out, request }) => {
  const res = await request(`${runAddresses(exec).ai}/v1/messages`, {
    method: 'POST',
    body: JSON.stringify({ model: 'claude-x', max_tokens: 10, messages: [] }),
    headers: { 'content-type': 'application/json' },
  });
  const text = `API Error: ${res.status} ${await res.text()}`;
  out(
    JSON.stringify({
      type: 'assistant',
      is_api_error_message: true,
      api_error_status: res.status,
      message: { content: [{ type: 'text', text }] },
    }),
  );
  out(JSON.stringify({ type: 'result', is_error: true, api_error_status: res.status, session_id: 's', result: text }));
  return 1;
};

test("Madison's own limit is told as the limit, not as a refused key", async () => {
  const message =
    'Madison is paused for this workspace because of unusually high use. Our team was told. It starts again at 2026-12-22 00:00 UTC. Write to zernio.com/support.';
  const h = harness({ limiter: { allow: async () => ({ ok: true }), canCallModel: async () => ({ ok: false, message }) } });
  h.container.programs = [asksModel];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.ok(lastNotice(h).startsWith(`${message} (Error ID: `), lastNotice(h));
  assert.deepEqual(await lastOfBuild(h), [lastNotice(h), 'error']);
});

test('a key that is gone in the middle of a run is told as a missing key', async () => {
  const h = harness({ secrets: { modelKey: async () => null, zernioToken: async () => 'zernio-token-of-test' } });
  h.container.programs = [asksModel];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.match(lastNotice(h), /^Madison has no Anthropic API key yet\. The owner can add it in Settings\./);
  assert.equal((h.socket.of('error').at(-1)!.payload as { kind?: string }).kind, 'no-key', 'the page has its button from it');
});

test("a key that Madison cannot read now is Madison's own problem, not the provider's", async () => {
  const modelKey = async (): Promise<string | null> => {
    throw new Error(`secret store down ${FAKE_SECRETS.host}`);
  };
  const h = harness({ secrets: { modelKey, zernioToken: async () => 'zernio-token-of-test' } });
  h.container.programs = [asksModel];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.match(lastNotice(h), /^Madison could not read this workspace's key\. Try again in a minute\. \(Error ID: /);
});

test('a run that the CLI ends well is done, whatever error it told on the way', async () => {
  const h = harness();
  h.container.programs = [
    async ({ out }) => {
      out(refusedLines(529, 'overloaded_error')[2]!);
      for (const line of claudeLines('sess-1', 'Spend is flat.')) out(line);
      return 0;
    },
  ];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.equal(h.socket.of('error').length, 0);
  assert.equal(h.socket.of('assistant.message').length, 1);
});

test('Codex: a lost connection that comes back is no error, and a turn that fails is', async () => {
  const lines = (end: object) => [
    { type: 'thread.started', thread_id: 't-1' },
    { type: 'error', message: 'Reconnecting... 1/5 (stream disconnected before completion)' },
    { type: 'item.completed', item: { type: 'agent_message', text: 'Spend is flat.' } },
    end,
  ];
  const errorsOf = async (end: object, code: number) => {
    const h = harness({ deps: { modelChoice: async () => ({ provider: 'codex', model: null }) } });
    h.container.programs = [
      async ({ out }) => {
        for (const line of lines(end)) out(JSON.stringify(line));
        return code;
      },
    ];
    await h.send('chat-1', 'Hi');
    await h.settle();
    return h.socket.of('error').length;
  };
  assert.equal(await errorsOf({ type: 'turn.completed', usage: {} }, 0), 0);
  assert.equal(await errorsOf({ type: 'turn.failed', error: { message: 'stream disconnected' } }, 1), 1);
});

test('a limits check that does not work is told as that, not as a silent provider', async () => {
  const unchecked = 'Madison could not check this workspace. Try again in a moment.';
  for (const canCallModel of [
    async () => {
      throw new Error('store down');
    },
    async () => ({ ok: false as const, message: unchecked, unchecked: true as const }),
  ]) {
    const h = harness({ limiter: { allow: async () => ({ ok: true }), canCallModel } });
    h.container.programs = [asksModel];
    await h.send('chat-1', 'Hi');
    await h.settle();
    assert.match(lastNotice(h), /^Madison could not check this workspace\. Try again in a minute\. \(Error ID: /);
  }
});

test('a call that waits for other model calls of the workspace is told as that', async () => {
  const canCallModel = async () => ({
    ok: false as const,
    message: 'Try again in a moment.',
    unchecked: true as const,
    wait: true as const,
  });
  const h = harness({ limiter: { allow: async () => ({ ok: true }), canCallModel } });
  h.container.programs = [asksModel];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.match(lastNotice(h), /^Madison still works on other answers of this workspace\. Try again in a minute\. \(Error ID: /);
});

test("a job whose limits check does not work says when Madison tries again: nobody sends a job's message", async () => {
  const canCallModel = async () => ({ ok: false as const, message: 'Try again in a moment.', unchecked: true as const });
  const h = harness({ limiter: { allow: async () => ({ ok: true }), canCallModel } });
  h.container.programs = [asksModel];
  const answer = await h.workspace.runJob('job-1', 'Check', SCHEMA);
  const text = answer.status === 'failed' ? answer.error : answer.status;
  assert.match(text, /^Madison could not check this workspace\. Later checks run as planned\. \(Error ID: /);
});

/** AI Gateway's own refusal of Madison's token, as gateway.ai.cloudflare.com gives it. */
const gatewayRefusal = (status = 401, message = 'Unauthorized') =>
  JSON.stringify({
    success: false,
    result: [],
    messages: [],
    error: [{ code: 2009, message }],
    name: 'AiGatewayError',
    httpCode: status,
    internalCode: 2009,
    message,
    description: message,
  });

test("the gateway's refusal of Madison's own token is not told as a refused key of the user, and staff get one line", async () => {
  const answer = (body: string, status = 401) => new Response(body, { status, headers: { 'content-type': 'application/json' } });
  const told = async (upstream: () => Response) => {
    const h = harness();
    h.upstream.answer = upstream;
    h.container.programs = [asksModel];
    await h.send('chat-1', 'Hi');
    await h.settle();
    return { text: lastNotice(h), alerts: h.logs.filter((line) => line.startsWith('ALERT ')) };
  };
  const ours = await told(() => answer(gatewayRefusal()));
  assert.match(
    ours.text,
    /^Madison cannot reach Anthropic now\. The problem is on Madison's side, not with your key\. Madison's team must repair it\. \(Error ID: /,
  );
  assert.equal(ours.alerts.length, 1);
  assert.match(ours.alerts[0]!, /AI Gateway itself refused the call: 401, code 2009/);
  // The provider's own refusal, and the gateway's word for a provider's key that was refused: the user's key.
  for (const theirs of [
    fakeProviderError(),
    gatewayRefusal(401, 'Credential error: your credential is invalid or was rejected by the provider'),
  ]) {
    const { text, alerts } = await told(() => answer(theirs));
    assert.doesNotMatch(text, /cannot reach the model/);
    assert.deepEqual(alerts, []);
  }
  // Busy: told the same, and no line for staff.
  const busy = await told(() => answer(gatewayRefusal(429), 429));
  assert.match(busy.text, /^Madison cannot reach Anthropic now\. .+: try again in a few minutes\./);
  assert.deepEqual(busy.alerts, []);
});

test("a job stopped by a limit gives the limit's own words as they are", async () => {
  const message = 'Limit reached (30 job runs per day), try again tomorrow.';
  const h = harness({ limiter: { allow: async () => ({ ok: false, message }) } });
  assert.deepEqual(await h.workspace.runJob('job-1', 'Check', SCHEMA), { status: 'not-started', error: message, plain: true });
});

test('only a result that says success ends an earlier error', () => {
  const end = (subtype: string) => parseLine('claude', JSON.stringify({ type: 'result', subtype, is_error: false, session_id: 's' }));
  assert.equal(end('success')?.succeeded, true);
  assert.equal(end('error_during_execution')?.succeeded, undefined);
});

/** What the workspace answers when the page wants to send the chat's last message once more. */
const onceMore = async (h: Harness) => {
  const { messageId } = h.socket.of('user.message').at(-1)!.payload as { messageId: string };
  const answer = await h.workspace.rewindChat({ chatId: 'chat-1', messageId, ifNothingDone: true });
  return answer.ok ? 'goes back' : answer.status;
};

test('the end of a failed turn says that nothing was done only when no call began, and only then the message can go out again', async () => {
  const say = (content: unknown[]) => JSON.stringify({ type: 'assistant', message: { content } });
  const failed = refusedLines(529, 'overloaded_error').slice(1);
  const toZernio =
    (call: string) =>
    async ({ exec, request }: Parameters<Program>[0]) =>
      void (await request(runAddresses(exec).zernio, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: call,
      }));
  const readsFile = [
    say([{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'notes.md' } }]),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a' }] } }),
  ];
  for (const [name, didNothing, program] of [
    ['only words', true, async ({ out }) => out(say([{ type: 'text', text: 'I look.' }]))],
    ['a call with no result', undefined, async ({ out }) => out(say([{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }]))],
    ['a tool that read a file', undefined, async ({ out }) => readsFile.forEach(out)],
    ['a call that the program did not say', undefined, toZernio(toolCall('ad_campaigns_list_ad_campaigns', {}))],
    [
      "a call of Madison's own tools that the program did not say",
      undefined,
      async ({ exec, request }) =>
        void (await request(runAddresses(exec).madison!, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: toolCall('list_routines', {}),
        })),
    ],
  ] as [string, true | undefined, (io: Parameters<Program>[0]) => Promise<void>][]) {
    const h = harness();
    h.container.programs = [
      async (io) => {
        io.out(claudeLines('sess-1', '')[0]!);
        await program(io);
        for (const line of failed) io.out(line);
        return 1;
      },
    ];
    await h.send('chat-1', 'Pause it');
    await h.settle();
    const end = h.socket.of('turn.completed').at(-1)!.payload as { status: string; didNothing?: true };
    assert.deepEqual([end.status, end.didNothing], ['error', didNothing], name);
    assert.equal(await onceMore(h), didNothing ? 'goes back' : 409, name);
    // Only once: the message is gone from the chat then. After a call it stays, and a person can still edit it.
    if (didNothing) assert.equal(await onceMore(h), 404, name);
    else {
      assert.equal(h.socket.of('session.rewound').length, 0, name);
      const { messageId } = h.socket.of('user.message')[0]!.payload as { messageId: string };
      assert.equal((await h.workspace.rewindChat({ chatId: 'chat-1', messageId })).ok, true, name);
    }
  }
  // Gemini can leave out the id of a call: the chat has no step for it, and it counts too.
  const gemini = harness({ deps: { modelChoice: async () => ({ provider: 'gemini', model: null }) } });
  gemini.container.programs = [
    async ({ out }) => {
      out(JSON.stringify({ type: 'init', session_id: 'g1' }));
      out(JSON.stringify({ type: 'tool_use', tool_name: 'run_shell_command', parameters: {} }));
      out(JSON.stringify({ type: 'result', status: 'error', error: { type: 'Error', message: 'x' } }));
      return 1;
    },
  ];
  await gemini.send('chat-1', 'Pause it');
  await gemini.settle();
  const ended = gemini.socket.of('turn.completed').at(-1)!.payload as { status: string; didNothing?: true };
  assert.deepEqual([ended.status, ended.didNothing], ['error', undefined]);
  // Codex names a call when it begins; an item that has no step in the chat counts too.
  const codex = (type: string, item: string) => parseLine('codex', JSON.stringify({ type, item: { id: 'i1', type: item } }));
  assert.equal(codex('item.started', 'mcp_tool_call')?.acts, true);
  assert.equal(codex('item.completed', 'web_search')?.acts, true);
  assert.equal(codex('item.started', 'agent_message')?.acts, undefined);
});

test('an error that Codex tells as an item is no work when the turn has no other item', async () => {
  const text = 'You exceeded your current quota, please check your plan and billing details.';
  const item = (type: string, more: object) => JSON.stringify({ type: 'item.completed', item: { id: `i-${type}`, type, ...more } });
  const error = item('error', { message: text });
  const answer = item('agent_message', { text: 'I look at the spend.' });
  const call = item('mcp_tool_call', {
    server: 'zernio',
    tool: 'accounts_list',
    arguments: {},
    result: { content: [] },
    status: 'completed',
  });
  for (const [name, didNothing, items] of [
    ['only the error', true, [error]],
    ['the error two times', true, [error, error]],
    ['a part of an answer, then the error', undefined, [answer, error]],
    ['the error, then a part of an answer', undefined, [error, answer]],
    ['a thought, then the error', undefined, [item('reasoning', { text: 'First the spend.' }), error]],
    ['a tool step, then the error', undefined, [call, error]],
    ['an item that Madison does not know, then the error', undefined, [item('new_kind', {}), error]],
  ] as [string, true | undefined, string[]][]) {
    const h = harness({ deps: { modelChoice: async () => ({ provider: 'codex', model: null }) } });
    h.container.programs = [
      async ({ out }) => {
        out(JSON.stringify({ type: 'thread.started', thread_id: 'c1' }));
        out(JSON.stringify({ type: 'turn.started' }));
        for (const line of items) out(line);
        out(JSON.stringify({ type: 'turn.failed', error: { message: text } }));
        return 1;
      },
    ];
    await h.send('chat-1', 'Pause it');
    await h.settle();
    const end = h.socket.of('turn.completed').at(-1)!.payload as { status: string; didNothing?: true };
    assert.deepEqual([end.status, end.didNothing], ['error', didNothing], name);
    assert.equal(await onceMore(h), didNothing ? 'goes back' : 409, name);
    // The message left the chat with the first answer: a second press finds nothing to send.
    if (didNothing) assert.equal(await onceMore(h), 404, name);
  }
});

test('a chat that holds an answered card never says that a failed turn did nothing', async () => {
  for (const [name, asks] of [
    ['with an answered card', true],
    ['with none', false],
  ] as const) {
    const h = harness();
    const start = (io: Parameters<Program>[0]) => io.out(claudeLines('sess-1', '')[0]!);
    h.container.programs = [
      async (io) => {
        start(io);
        if (!asks) return 0;
        const body = toolCall('account_groups_create_account_group', { name: 'T' });
        await io.request(runAddresses(io.exec).zernio, { method: 'POST', body });
        return io.killed;
      },
      async (io) => {
        start(io);
        for (const line of refusedLines(529, 'overloaded_error').slice(1)) io.out(line);
        return 1;
      },
    ];
    await h.send('chat-1', 'Make it');
    await h.settle();
    if (asks) assert.equal(h.answer(h.socket.cards()[0]!.id, true, undefined, 'user-1'), null);
    else await h.send('chat-1', 'Again');
    await h.settle();
    const last = () => h.socket.of('turn.completed').at(-1)!.payload as { status: string; didNothing?: true };
    assert.deepEqual([last().status, last().didNothing], ['error', asks ? undefined : true], name);
    // The answered card is a change at Zernio: sent once more, the message would do it twice.
    assert.equal(await onceMore(h), asks ? 409 : 'goes back', name);
  }
});

/** Two messages, and no call for either of them. `again`: what the workspace answers when the first one wants to go out again. */
const twoFailed = async () => {
  const h = harness();
  const fails: Program = async ({ out }) => {
    out(claudeLines('sess-1', '')[0]!);
    for (const line of refusedLines(529, 'overloaded_error').slice(1)) out(line);
    return 1;
  };
  h.container.programs = [fails, fails];
  for (const text of ['How are my ads?', 'And on Google?']) {
    await h.send('chat-1', text);
    await h.settle();
  }
  const [first, second] = h.socket.of('user.message').map(({ payload }) => (payload as { messageId: string }).messageId);
  const again = async () => {
    const answer = await h.workspace.rewindChat({ chatId: 'chat-1', messageId: first!, ifNothingDone: true });
    return answer.ok ? 'goes back' : `${answer.status} ${answer.message}`;
  };
  return { h, second: second!, again };
};
const WORKED = '409 Madison may have worked on this message already. Read the chat, then write what is still missing.';

test('a message goes out again only while it is the last one, also when an edit took the newer one away', async () => {
  const { h, second, again } = await twoFailed();
  assert.equal(await again(), '409 This chat has a newer message. Read it first.');
  assert.equal((await h.workspace.rewindChat({ chatId: 'chat-1', messageId: second })).ok, true);
  assert.equal(await again(), 'goes back');
});

test('a message goes out again only when each turn for it says that nothing was done', async () => {
  for (const [name, change, answer] of [
    ['two ends', '', 'goes back'],
    ['no end', "DELETE FROM events WHERE type = 'turn.completed'", WORKED],
    [
      'a call in the first turn',
      `UPDATE events SET payload = '{"status":"error"}' WHERE seq = (SELECT min(seq) FROM events WHERE type = 'turn.completed')`,
      WORKED,
    ],
  ] as const) {
    const { h, again } = await twoFailed();
    // Both turns are for the first message then.
    h.sql.exec("DELETE FROM events WHERE seq = (SELECT max(seq) FROM events WHERE type = 'user.message')");
    if (change) h.sql.exec(change);
    assert.equal(await again(), answer, name);
  }
});

/** As the Brain step reads it. By a name in a variable: the file is of a package with other type settings. */
const runEnd = '../../../packages/core/madison/chat/run-end.ts';
const { runEndOf } = (await import(runEnd)) as { runEndOf: (events: unknown[]) => { text: string; failed: boolean } | null };

test('the end of a build has the step that wrote its files, also with many steps after it', async () => {
  const h = harness();
  const step = (id: string, name: string) =>
    [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: { content: 'a long text' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } },
    ].map((line) => JSON.stringify(line));
  h.container.programs = [
    async (io) => {
      for (const line of refusedLines(529, 'overloaded_error')) io.out(line);
      return 1;
    },
    async ({ out }) => {
      const [start, ...end] = claudeLines('sess-1', 'Done.');
      out(start!);
      for (const line of [...step('w', 'Write'), ...Array.from({ length: 20 }, (_, i) => step(`r${i}`, 'Read')).flat(), ...end]) out(line);
      return 0;
    },
  ];
  await h.send('chat-1', '/company-brain https://example.com');
  await h.settle();
  const read = async () => {
    const run = await h.workspace.brainRun('chat-1');
    assert.ok(run.ok);
    return run.last;
  };
  assert.equal(runEndOf(await read())?.failed, true);
  await h.send('chat-1', 'Go on.');
  await h.settle();
  const last = await read();
  assert.deepEqual([runEndOf(last)?.text, runEndOf(last)?.failed], ['Done.', false]);
  assert.doesNotMatch(JSON.stringify(last), /a long text/);
});

test('a build that failed stays failed after many questions in the same chat, and keeps its reason', async () => {
  const h = harness();
  h.container.programs = [
    async (io) => {
      for (const line of refusedLines(529, 'overloaded_error')) io.out(line);
      return 1;
    },
    ...Array.from({ length: 24 }, (): Program => async ({ out }) => {
      for (const line of claudeLines('sess-1', 'An answer.')) out(line);
      return 0;
    }),
  ];
  await h.send('chat-1', '/company-brain https://example.com');
  await h.settle();
  const read = async () => {
    const run = await h.workspace.brainRun('chat-1');
    assert.ok(run.ok);
    return runEndOf(run.last);
  };
  const first = await read();
  assert.deepEqual([first?.failed, /busy/.test(first?.text ?? '')], [true, true]);
  for (let i = 0; i < 24; i += 1) {
    await h.send('chat-1', `Question ${i}`);
    await h.settle();
  }
  assert.deepEqual(await read(), first);
});

test('a used up budget of web searches is no failed step, and a failed command gives the log its exit code only', async () => {
  const step = (id: string, name: string, content: string) => [
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } }),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content }] } }),
  ];
  const h = harness();
  h.container.programs = [
    async ({ out }) => {
      const [start, ...end] = claudeLines('sess-1', 'Done.');
      for (const line of [
        start!,
        ...step('t1', 'WebSearch', `API Error: 429 ${SEARCHES_USED}`),
        ...step('t2', 'Bash', 'Exit code 2\nls: /made-up/secret-file: no such file'),
        ...end,
      ])
        out(line);
      return 0;
    },
  ];
  await h.send('chat-1', 'Hi');
  await h.settle();
  const [search, command] = h.socket.of('tool.result').map(({ payload }) => payload as { content: string; isError: boolean });
  assert.deepEqual([search!.isError, search!.content], [false, 'Madison used all the web searches that one answer has.']);
  assert.equal(command!.isError, true);
  const line = h.logs.find((l) => l.includes('Bash: '))!;
  assert.match(line, /exit code 2, its output is not in the log/);
  assert.doesNotMatch(h.logs.join(' '), /secret-file/);
});
