// Google is busy with the model that a run gets when nobody chose one: the run goes on with a second model, once, and only before anything was
// done or said.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Harness, harness, type Program, toolCall } from './fakes.ts';

const FIRST = 'gemini-3.8-flash';
const SECOND = 'gemini-3.5-flash-lite';
const NOTICE = `notice: Google is busy with Gemini 3.8 Flash. Gemini 3.5 Flash-Lite answers this message.`;
const BUSY = /^notice: Google is busy with this model\. Try again in a minute, or the owner can choose another model in Settings\./;

const line = (event: Record<string, unknown>) => JSON.stringify(event);
const busy = () =>
  Response.json(
    { error: { code: 503, message: 'The model is overloaded. Please try again later.', status: 'UNAVAILABLE' } },
    { status: 503 },
  );
const good = () => Response.json({ candidates: [], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5, totalTokenCount: 10 } });

/** The CLI: it asks for `model` until an answer comes, 3 times at most, then says the answer or the error. `calls`: how many answers it needs. */
const cli =
  ({ model = FIRST, calls = 1 }: { model?: string; calls?: number } = {}): Program =>
  async ({ exec, out, request }) => {
    out(line({ type: 'init', session_id: 'g-1', model }));
    const url = `${exec.options.env!.GOOGLE_GEMINI_BASE_URL}/v1beta/models/${model}:streamGenerateContent?alt=sse`;
    for (let call = 0; call < calls; call++) {
      let last = 0;
      for (let attempt = 0; attempt < 3; attempt++) {
        const res = await request(url, { method: 'POST', body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Hi' }] }] }) });
        await res.text();
        last = res.status;
        if (last === 200) break;
      }
      if (last !== 200) {
        const message = `[API Error: {"error":{"code":${last},"message":"The model is overloaded.","status":"UNAVAILABLE"}}]`;
        out(line({ type: 'result', status: 'error', error: { type: 'ApiError', message } }));
        return 1;
      }
    }
    out(line({ type: 'message', role: 'assistant', content: 'Your ads do well.', delta: true }));
    out(line({ type: 'result', status: 'success' }));
    return 0;
  };

/** The models that Google was asked for, in order. */
const asked = (h: Harness): string[] => h.upstream.got.flatMap(({ url }) => /\/models\/([^/:]+):/.exec(url)?.[1] ?? []);
const gemini = (model: string | null = null) => harness({ deps: { modelChoice: async () => ({ provider: 'gemini', model }) } });

/** One message, with Google's answers in order; the last one goes on. */
const send = async (h: Harness, answers: Array<() => Response>, program = cli()) => {
  let at = 0;
  h.upstream.answer = () => answers[Math.min(at++, answers.length - 1)]!();
  h.container.programs = [program];
  assert.equal(await h.send('chat-1', 'How are my ads doing?'), null);
  await h.settle();
};

test('at the second busy answer the message goes on with the second model, with the same key, and the chat says it above the answer', async () => {
  const h = gemini();
  await send(h, [busy, busy, good], cli({ calls: 3 }));
  // Each later call of the run stays on it.
  assert.deepEqual(asked(h), [FIRST, FIRST, SECOND, SECOND, SECOND]);
  assert.deepEqual(new Set(h.upstream.got.map(({ headers }) => headers['x-goog-api-key'])), new Set(['model-key-of-test']));
  assert.deepEqual(h.socket.texts(), ['user: How are my ads doing?', NOTICE, 'assistant: Your ads do well.']);
  assert.equal(h.socket.turns().at(-1), 'done');
  // The next message begins with the first model again.
  h.upstream.got.length = 0;
  await send(h, [good]);
  assert.deepEqual(asked(h), [FIRST]);
});

test('one busy answer changes nothing', async () => {
  const h = gemini();
  await send(h, [busy, good]);
  assert.deepEqual(asked(h), [FIRST, FIRST]);
  assert.deepEqual(h.socket.texts(), ['user: How are my ads doing?', 'assistant: Your ads do well.']);
});

test('when the second model is busy too there is no third one, and the person reads what to do', async () => {
  const h = gemini();
  await send(h, [busy]);
  assert.deepEqual(asked(h), [FIRST, FIRST, SECOND, SECOND]);
  assert.match(h.socket.texts().at(-1)!, BUSY);
  assert.ok(!h.socket.texts().includes(NOTICE));
});

test('a chosen model never changes', async () => {
  for (const model of ['gemini-3.1-pro-preview', FIRST]) {
    const h = gemini(model);
    await send(h, [busy], cli({ model }));
    assert.deepEqual(asked(h), [model, model, model]);
    assert.match(h.socket.texts().at(-1)!, BUSY);
  }
});

test('once the model answered in a run, a busy one stays: something can be done or said already', async () => {
  const h = gemini();
  await send(h, [good, busy], cli({ calls: 2 }));
  assert.deepEqual(asked(h), Array(4).fill(FIRST));
});

test('only a busy model changes it: no quota, no wrong key, no other error of Google or of the gateway', async () => {
  const says = (status: number, body: object) => () => Response.json(body, { status });
  for (const answer of [
    says(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } }),
    says(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You have exhausted your daily quota on this model.' } }),
    says(400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' } }),
    says(500, { error: { code: 500, status: 'INTERNAL', message: 'An internal error has occurred' } }),
    says(504, { error: { code: 504, status: 'DEADLINE_EXCEEDED', message: 'The request timed out' } }),
    () => new Response('<h1>503</h1>', { status: 503, headers: { 'content-type': 'text/html; charset=UTF-8' } }),
  ]) {
    const h = gemini();
    await send(h, [answer]);
    assert.deepEqual(asked(h), Array(3).fill(FIRST));
  }
});

test('the chat says which model answers also when that model begins with a call', async () => {
  const h = gemini();
  const calls: Program = async (io) => {
    const code = await cli()({ ...io, out: () => {} });
    io.out(line({ type: 'tool_use', tool_name: 'run_shell_command', tool_id: 't1', parameters: { command: 'ls' } }));
    io.out(line({ type: 'tool_result', tool_id: 't1', status: 'success', output: 'a' }));
    io.out(line({ type: 'message', role: 'assistant', content: 'Done.', delta: true }));
    io.out(line({ type: 'result', status: 'success' }));
    return code;
  };
  await send(h, [busy, busy, good], calls);
  assert.deepEqual(asked(h), [FIRST, FIRST, SECOND]);
  // The line, then the call, then the words.
  const shown = h.socket.sent
    .map(({ type }) => type)
    .filter((type) => ['error', 'assistant.message', 'tool.result'].includes(String(type)));
  assert.deepEqual(shown, ['error', 'assistant.message', 'tool.result', 'assistant.message']);
  assert.equal(h.socket.texts().filter((text) => text === NOTICE).length, 1);
});

test('a message that goes on from a card keeps its model', async () => {
  const runAction = async () => ({ ok: true as const, result: {} });
  const h = harness({ deps: { runAction, modelChoice: async () => ({ provider: 'gemini', model: null }) } });
  const parks: Program = async ({ exec, request, killed }) => {
    const run = /\/t\/[0-9a-f]{64}/.exec(JSON.stringify([exec.argv, exec.options.env]))![0];
    await request(`http://tools.madison.internal${run}/mcp`, {
      method: 'POST',
      body: toolCall('delete_chat', { sessionId: '65f000000000000000000001' }),
    });
    return killed;
  };
  await send(h, [busy], parks);
  h.container.programs = [cli()];
  assert.equal(h.answer(h.socket.cards()[0]!.id, false, undefined, 'user-1'), null);
  await h.settle();
  assert.deepEqual(asked(h), Array(3).fill(FIRST));
});

test('a job keeps its model: it can run later', async () => {
  const h = gemini();
  h.upstream.answer = busy;
  h.container.programs = [cli()];
  const { status } = await h.workspace.runJob('job-1', 'Check', { type: 'object', properties: {} });
  assert.equal(status, 'failed');
  assert.deepEqual(asked(h), Array(3).fill(FIRST));
});
