// An organization of Anthropic can refuse a field that Claude Code adds to each call by itself. The first refused call of a run goes once more
// without it, and the later calls of the run go without it at once.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Harness, harness, type Program } from './fakes.ts';

const FIELD = 'context_management';
const BETA = 'effort-2025-11-24,context-management-2025-06-27';
const refusal = () => {
  const message = `The requested features are not available for HIPAA-configured organizations: ${FIELD}.`;
  return Response.json({ type: 'error', error: { type: 'invalid_request_error', message } }, { status: 400 });
};
const good = () =>
  Response.json({ type: 'message', content: [{ type: 'text', text: 'Fine.' }], usage: { input_tokens: 4, output_tokens: 2 } });
const line = (event: Record<string, unknown>) => JSON.stringify(event);

/** Claude Code: `calls` calls with the field in each, then the answer. */
const cli =
  (calls: number, seen: number[] = []): Program =>
  async ({ exec, out, request }) => {
    out(line({ type: 'system', subtype: 'init', session_id: 's-1' }));
    for (let call = 0; call < calls; call++) {
      const body = JSON.stringify({
        model: 'm',
        [FIELD]: { edits: [] },
        max_tokens: 9,
        messages: [{ role: 'user', content: `Call ${call}` }],
      });
      const headers = { 'content-type': 'application/json', 'anthropic-beta': BETA };
      const res = await request(`${exec.options.env!.ANTHROPIC_BASE_URL}/v1/messages`, { method: 'POST', body, headers });
      await res.text();
      seen.push(res.status);
    }
    out(line({ type: 'result', subtype: 'success', result: 'Fine.', session_id: 's-1' }));
    return 0;
  };
const strict = (h: Harness) => {
  h.upstream.answer = (_url, body) => (FIELD in JSON.parse(body) ? refusal() : good());
};
/** Each call to Anthropic: whether it had the field, and its betas. */
const sent = (h: Harness) => h.upstream.got.map(({ body, headers }) => [FIELD in JSON.parse(body), headers['anthropic-beta']]);
const WITH = [true, BETA];
const WITHOUT = [false, 'effort-2025-11-24'];

const say = async (h: Harness, program: Program) => {
  h.container.programs = [program];
  assert.equal(await h.send('chat-1', 'How are my ads doing?'), null);
  await h.settle();
};

test('only the first call of a run is refused: the later ones go without the field at once', async () => {
  const h = harness();
  strict(h);
  const seen: number[] = [];
  await say(h, cli(4, seen));
  assert.deepEqual(sent(h), [WITH, WITHOUT, WITHOUT, WITHOUT, WITHOUT]);
  assert.deepEqual(seen, [200, 200, 200, 200]);
  assert.equal(h.logs.filter((text) => text.includes(`${FIELD} was refused`)).length, 1);
  // The rest of the request stays as Claude Code wrote it.
  assert.deepEqual(JSON.parse(h.upstream.got.at(-1)!.body), { model: 'm', max_tokens: 9, messages: [{ role: 'user', content: 'Call 3' }] });
});

test('the next run asks again: the feature can be on by then', async () => {
  const h = harness();
  strict(h);
  await say(h, cli(2));
  h.upstream.got.length = 0;
  h.upstream.answer = good;
  await say(h, cli(2));
  assert.deepEqual(sent(h), [WITH, WITH]);
});

test('without that refusal each call keeps the field, also after another error', async () => {
  const h = harness();
  let asked = 0;
  h.upstream.answer = () =>
    ++asked === 1
      ? Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'messages: bad' } }, { status: 400 })
      : good();
  await say(h, cli(3));
  assert.deepEqual(sent(h), [WITH, WITH, WITH]);
});
