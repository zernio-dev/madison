// The key has used up a Gemini model for today: the card of the chat offers the other one, but never one that is used up too.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Harness, harness, type Program } from './fakes.ts';

const FIRST = 'gemini-3.8-flash';
const SECOND = 'gemini-3.5-flash-lite';
const OFFERS_FIRST = { model: FIRST, name: 'Gemini 3.8 Flash', isDefault: true };
const OFFERS_SECOND = { model: SECOND, name: 'Gemini 3.5 Flash-Lite' };
const USED_UP = 'You have exhausted your daily quota on this model.';
const HOUR = 3_600_000;

const line = (event: Record<string, unknown>) => JSON.stringify(event);
/** The CLI: it ends with this error, or with an answer. `call`: after a call of a tool. */
const cli =
  (error: string | null, { call = false } = {}): Program =>
  async ({ out }) => {
    out(line({ type: 'init', session_id: 'g-1', model: 'gemini' }));
    if (call) {
      out(line({ type: 'tool_use', tool_name: 'run_shell_command', tool_id: 't1', parameters: { command: 'ls' } }));
      out(line({ type: 'tool_result', tool_id: 't1', status: 'success', output: 'a' }));
    }
    if (error === null) out(line({ type: 'message', role: 'assistant', content: 'Your ads do well.', delta: true }));
    out(
      line({
        type: 'result',
        ...(error === null ? { status: 'success' } : { status: 'error', error: { type: 'ApiError', message: error } }),
      }),
    );
    return error === null ? 0 : 1;
  };

/** A workspace whose model can change between two messages, as the page changes it. */
const workspace = (model: string | null = null) => {
  const choice = { provider: 'gemini' as const, model };
  return { choice, h: harness({ deps: { modelChoice: async () => ({ ...choice }) } }) };
};
/** One message, and what the chat stored of its end. */
const send = async (h: Harness, program: Program) => {
  const before = h.socket.sent.length;
  h.container.programs = [program];
  assert.equal(await h.send('chat-1', 'How are my ads doing?'), null);
  await h.settle();
  const events = h.socket.sent.slice(before) as { type: string; payload: Record<string, unknown> }[];
  const last = (type: string) => events.findLast((event) => event.type === type)?.payload;
  return { otherModel: last('error')?.otherModel, kind: last('error')?.kind, didNothing: last('turn.completed')?.didNothing };
};

test('the card offers the second model when the first is used up, and the first when a person chose the second', async () => {
  for (const [model, offer] of [
    [null, OFFERS_SECOND],
    [FIRST, OFFERS_SECOND],
    [SECOND, OFFERS_FIRST],
  ] as const)
    assert.deepEqual(await send(workspace(model).h, cli(USED_UP)), { otherModel: offer, kind: 'day', didNothing: true });
});

test('after the change the second failure offers nothing: both are used up, and there is no way back and forth', async () => {
  const { choice, h } = workspace();
  assert.deepEqual((await send(h, cli(USED_UP))).otherModel, OFFERS_SECOND);
  choice.model = SECOND;
  assert.deepEqual(await send(h, cli(USED_UP)), { otherModel: undefined, kind: 'day', didNothing: true });
  // The same for a run on the first one again.
  choice.model = null;
  assert.equal((await send(h, cli(USED_UP))).otherModel, undefined);
});

test('a used-up model is offered again on the next day of Google, or once it answers', async () => {
  const { choice, h } = workspace();
  await send(h, cli(USED_UP));
  choice.model = SECOND;
  h.clock.now += 20 * HOUR;
  assert.equal((await send(h, cli(USED_UP))).otherModel, undefined);
  h.clock.now += 5 * HOUR;
  assert.deepEqual((await send(h, cli(USED_UP))).otherModel, OFFERS_FIRST);
  // Used up on this day too, and then the workspace has another key.
  choice.model = null;
  assert.equal((await send(h, cli(USED_UP))).otherModel, undefined);
  await send(h, cli(null));
  choice.model = SECOND;
  assert.deepEqual((await send(h, cli(USED_UP))).otherModel, OFFERS_FIRST);
});

test('a run that Madison took to the second model marks that one as used up, and offers nothing', async () => {
  const busyFirst: Program = async (io) => {
    const url = `${io.exec.options.env!.GOOGLE_GEMINI_BASE_URL}/v1beta/models/${FIRST}:streamGenerateContent?alt=sse`;
    for (let call = 0; call < 3; call++) {
      const res = await io.request(url, {
        method: 'POST',
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Hi' }] }] }),
      });
      await res.text();
    }
    return cli(USED_UP)(io);
  };
  const run = async (next: string | null) => {
    const { choice, h } = workspace();
    h.upstream.answer = (url) =>
      url.includes(FIRST)
        ? Response.json({ error: { code: 503, status: 'UNAVAILABLE', message: 'The model is overloaded.' } }, { status: 503 })
        : Response.json({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: USED_UP } }, { status: 429 });
    assert.deepEqual(await send(h, busyFirst), { otherModel: undefined, kind: 'day', didNothing: true });
    assert.ok(h.upstream.got.some(({ url }) => url.includes(SECOND)));
    choice.model = next;
    return (await send(h, cli(USED_UP))).otherModel;
  };
  // The first one is free, the second one is not.
  assert.deepEqual(await run(SECOND), OFFERS_FIRST);
  assert.equal(await run(null), undefined);
});

test('nothing is offered for another error or for another model, also not for a Pro one', async () => {
  for (const [model, error] of [
    [null, 'The model is overloaded.'],
    [null, 'API key not valid. Please pass a valid API key.'],
    ['gemini-3.1-pro-preview', USED_UP],
  ] as const)
    assert.equal((await send(workspace(model).h, cli(error))).otherModel, undefined);
});

test('after a call the card still offers the other model, and the end of the turn says that something was done', async () => {
  const { otherModel, didNothing } = await send(workspace().h, cli(USED_UP, { call: true }));
  assert.deepEqual([otherModel, didNothing], [OFFERS_SECOND, undefined]);
});
