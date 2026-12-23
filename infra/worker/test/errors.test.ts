// What a person reads when a turn or a job of the cloud fails: Madison's own words with an error id, and nothing of the provider's answer,
// the sandbox or the storage. The raw error is in the Worker's log, under the same id, with its keys and emails masked.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FAKE_SECRETS, fakeProviderError, fakeSecretsIn, leaksIn } from '../../../packages/errors/src/leaks.ts';
import { parseLine } from '../src/cli.ts';
import { claudeLines, harness, type Program, runAddresses } from './fakes.ts';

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

for (const [status, type, says] of [
  [401, 'authentication_error', /^Anthropic did not accept Madison's key/],
  [400, 'invalid_request_error', /^Madison could not finish this answer\. Send your message again\./],
  [429, 'rate_limit_error', /^Anthropic gets too many requests/],
  [529, 'overloaded_error', /^Anthropic did not answer\. Wait a minute/],
] as const)
  test(`a provider's ${status} full of private values reaches the chat as a plain text with an id`, async () => {
    const h = harness();
    h.container.programs = [refuses(status, type)];
    await h.send('chat-1', 'Hi');
    await h.settle();
    const text = lastNotice(h);
    assert.match(text, says);
    assert.match(logged(h, text), new RegExp(`${status}`));
    assert.equal(h.socket.of('assistant.message').length, 0, "the provider's answer is not Madison's");
    assert.equal(h.socket.of('error').length, 1);
    assert.equal(h.socket.turns().at(-1), 'error');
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
  assert.match(text, /^Anthropic did not accept Madison's key .* Later checks run as planned\./);
  logged(h, text);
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
    "Madison's daily limit is reached (1,000,000 model tokens per day), try again at 2026-12-22 00:00 UTC. This is not a problem with your key.";
  const h = harness({ limiter: { allow: async () => ({ ok: true }), canCallModel: async () => ({ ok: false, message }) } });
  h.container.programs = [asksModel];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.ok(lastNotice(h).startsWith(`${message} (Error ID: `), lastNotice(h));
});

test('a key that is gone in the middle of a run is told as a missing key', async () => {
  const h = harness({ secrets: { modelKey: async () => null, zernioToken: async () => 'zernio-token-of-test' } });
  h.container.programs = [asksModel];
  await h.send('chat-1', 'Hi');
  await h.settle();
  assert.match(lastNotice(h), /^Add your Anthropic API key in Settings\./);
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
  const unchecked = 'Madison could not check the limits of this workspace. Try again in a moment.';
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
    assert.match(lastNotice(h), /^Madison could not check the limits of this workspace\. Try again in a minute\. \(Error ID: /);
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
  assert.match(lastNotice(h), /^Other model calls of this workspace are still running\. Try again in a minute\. \(Error ID: /);
});

test("a job whose limits check does not work says when Madison tries again: nobody sends a job's message", async () => {
  const canCallModel = async () => ({ ok: false as const, message: 'Try again in a moment.', unchecked: true as const });
  const h = harness({ limiter: { allow: async () => ({ ok: true }), canCallModel } });
  h.container.programs = [asksModel];
  const answer = await h.workspace.runJob('job-1', 'Check', SCHEMA);
  const text = answer.status === 'failed' ? answer.error : answer.status;
  assert.match(text, /^Madison could not check the limits of this workspace\. Later checks run as planned\. \(Error ID: /);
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
    /^Madison cannot reach the model right now\. This is not a problem with your key\. Try again later\. \(Error ID: /,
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
  assert.match(busy.text, /^Madison cannot reach the model right now/);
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
