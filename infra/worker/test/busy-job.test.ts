// A report that failed because the provider was busy: the object says so when nothing was done or paid, and then runs the job once more when the
// Workflow asks for it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { harness, type Harness, type Program } from './fakes.ts';

const SCHEMA = { type: 'object', properties: {} };
const MAIN = 'gemini-3.8-flash';
const HELPER = 'gemini-3.5-flash-lite';
const BUSY_TEXT = 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.';
const DEFAULT = { provider: 'gemini', model: null } as const;

const line = (event: Record<string, unknown>) => JSON.stringify(event);
const says = (status: number, body: object) => () => Response.json(body, { status });
const busy = says(503, { error: { code: 503, message: BUSY_TEXT, status: 'UNAVAILABLE' } });
const good = says(200, { candidates: [], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5, totalTokenCount: 10 } });
const limit = says(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } });
const wrongKey = says(400, {
  error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' },
});
const broken = says(500, { error: { code: 500, status: 'INTERNAL', message: 'An internal error has occurred' } });

type Call = { model?: string; answer: () => Response; silent?: true };
const calls = (count: number, answer: () => Response): Call[] => Array.from({ length: count }, () => ({ answer }));
const silent: Call = { answer: good, silent: true };

/** The CLI makes these calls, then says `end`: the error of a busy model, or the answer. */
const cli =
  (h: Harness, made: Call[], { said = [], done = false }: { said?: string[]; done?: boolean } = {}): Program =>
  async ({ exec, out, request }) => {
    out(line({ type: 'init', session_id: 'g-1', model: MAIN }));
    for (const event of said) out(event);
    for (const { model = MAIN, answer, silent: gaveUp } of made) {
      h.upstream.answer = answer;
      const url = `${exec.options.env!.GOOGLE_GEMINI_BASE_URL}/v1beta/models/${model}:streamGenerateContent?alt=sse`;
      const body = JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Hi' }] }] });
      // The CLI gave this call up before an answer came.
      const res = await request(url, { method: 'POST', body, ...(gaveUp && { signal: AbortSignal.abort() }) }).catch(() => null);
      await res?.text();
    }
    if (done) {
      out(line({ type: 'message', role: 'assistant', content: '{"said":"All is well."}', delta: true }));
      out(line({ type: 'result', status: 'success' }));
      return 0;
    }
    const message = `[API Error: {"error":{"code":503,"message":"${BUSY_TEXT}","status":"UNAVAILABLE"}}]`;
    out(line({ type: 'result', status: 'error', error: { type: 'ApiError', message } }));
    return 1;
  };

const setup = (choice: { model: string | null } = { model: null }) => {
  const h = harness({ deps: { modelChoice: async () => ({ provider: 'gemini', ...choice }) } });
  const run = async (made: Call[], options: Parameters<typeof cli>[2] = {}, again?: Parameters<typeof h.workspace.runJob>[3]) => {
    h.container.programs = [cli(h, made, options)];
    return h.workspace.runJob('job-1', 'Check', SCHEMA, again);
  };
  return { h, run };
};
const busyModelOf = (answer: object) => ('busyModel' in answer ? answer.busyModel : undefined);

test('the real case: a helper call that worked, eight busy answers and one with no answer: it may run once more', async () => {
  const { run } = setup();
  const made: Call[] = [{ model: HELPER, answer: good }, ...calls(5, busy), silent, ...calls(3, busy)];
  const answer = await run(made);
  assert.equal(answer.status, 'failed');
  assert.deepEqual(busyModelOf(answer), DEFAULT);
  assert.match((answer as { error: string }).error, /^Google is busy with this model\. Later checks run as planned\./);
});

test('a call with no answer at the end changes nothing: the last answer said busy', async () => {
  const { run } = setup();
  assert.deepEqual(busyModelOf(await run([...calls(3, busy), silent])), DEFAULT);
  const other = setup();
  assert.equal(busyModelOf(await other.run([silent, silent])), undefined);
});

test('a chosen model may run once more too, and the answer names it', async () => {
  const { run } = setup({ model: 'gemini-3.1-pro-preview' });
  const made = calls(3, busy).map((call) => ({ ...call, model: 'gemini-3.1-pro-preview' }));
  assert.deepEqual(busyModelOf(await run(made)), { provider: 'gemini', model: 'gemini-3.1-pro-preview' });
});

test('not when the model of the report gave tokens before, or the agent did or said something', async () => {
  assert.equal(busyModelOf(await setup().run([...calls(1, good), ...calls(3, busy)])), undefined);
  const last: Call = { model: HELPER, answer: busy };
  assert.equal(busyModelOf(await setup().run([...calls(1, good), last])), undefined, 'the last busy one is a helper call');
  const chosen = { model: HELPER, answer: good };
  assert.equal(
    busyModelOf(await setup({ model: HELPER }).run([chosen, ...calls(2, busy)])),
    undefined,
    'a small model that a person chose',
  );
  const call = line({ type: 'tool_use', tool_name: 'read_file', tool_id: 't1', parameters: {} });
  const text = line({ type: 'message', role: 'assistant', content: 'I look at', delta: true });
  for (const event of [call, text]) assert.equal(busyModelOf(await setup().run(calls(3, busy), { said: [event] })), undefined);
});

test('not after a limit or a refused key, also when a later answer said busy, and not when the last answer was another error', async () => {
  for (const refusal of [limit, wrongKey]) {
    assert.equal(busyModelOf(await setup().run([...calls(2, busy), ...calls(1, refusal)])), undefined);
    assert.equal(busyModelOf(await setup().run([...calls(1, refusal), ...calls(2, busy)])), undefined);
  }
  assert.equal(busyModelOf(await setup().run([...calls(2, busy), ...calls(1, broken)])), undefined);
  // Another error in the middle is no refusal.
  assert.deepEqual(busyModelOf(await setup().run([...calls(1, broken), ...calls(2, busy)])), DEFAULT);
});

test('Claude and OpenAI say "busy" in their own way', async () => {
  const cases = [
    { provider: 'claude', path: '/v1/messages', busyStatus: 529, other: 503 },
    { provider: 'codex', path: '/responses', busyStatus: 503, other: 500 },
  ] as const;
  for (const { provider, path, busyStatus, other } of cases)
    for (const status of [busyStatus, other]) {
      const h = harness({ deps: { modelChoice: async () => ({ provider, model: null }) } });
      h.upstream.answer = says(status, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
      h.container.programs = [
        async ({ exec, request }) => {
          // Codex has the address among its arguments.
          const url = exec.options.env!.ANTHROPIC_BASE_URL ?? /base_url="([^"]+)"/.exec(exec.argv.join(' '))![1];
          const body = JSON.stringify({ model: 'm', max_tokens: 9, input: 'Hi', messages: [{ role: 'user', content: 'Hi' }] });
          const res = await request(`${url}${path}`, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
          await res.text();
          assert.equal(res.status, status);
          return 1;
        },
      ];
      const answer = await h.workspace.runJob('job-1', 'Check', SCHEMA);
      assert.deepEqual(busyModelOf(answer), status === busyStatus ? { provider, model: null } : undefined, `${provider} ${status}`);
    }
});

test('the second try runs the agent once more, once: each later call gets its stored answer', async () => {
  const { h, run } = setup();
  await run(calls(3, busy));
  // The first try is over: it never runs again.
  assert.equal((await run([], { done: true })).status, 'failed');
  const done = { status: 'done', result: { said: 'All is well.' } };
  assert.deepEqual(await run(calls(1, good), { done: true }, DEFAULT), done);
  const before = h.upstream.got.length;
  assert.deepEqual(await run(calls(1, busy), {}, DEFAULT), done);
  assert.equal(h.upstream.got.length, before);
});

test('the second try does not start when another model or company is chosen meanwhile', async () => {
  const { h, run } = setup();
  await run(calls(3, busy));
  const before = h.upstream.got.length;
  for (const again of [
    { provider: 'gemini', model: 'gemini-3.1-pro-preview' },
    { provider: 'claude', model: null },
  ] as const)
    assert.deepEqual(await run(calls(1, good), { done: true }, again), { status: 'not-started', error: 'Another model is chosen now.' });
  assert.equal(h.upstream.got.length, before);
});

test('the limits of the workspace are asked again just before the second try', async () => {
  const FULL = 'Madison used all the model tokens of this workspace for today.';
  let full = false;
  const h = harness({
    deps: { modelChoice: async () => ({ provider: 'gemini', model: null }) },
    limiter: { allow: async () => (full ? { ok: false as const, message: FULL } : { ok: true as const }) },
  });
  h.container.programs = [cli(h, calls(3, busy))];
  assert.deepEqual(busyModelOf(await h.workspace.runJob('job-1', 'Check', SCHEMA)), DEFAULT);
  full = true;
  const before = h.upstream.got.length;
  h.container.programs = [cli(h, calls(1, good), { done: true })];
  assert.deepEqual(await h.workspace.runJob('job-1', 'Check', SCHEMA, DEFAULT), { status: 'not-started', error: FULL, plain: true });
  assert.equal(h.upstream.got.length, before);
});
