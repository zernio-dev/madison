// The tokens of model answers (src/model-usage.ts), in each provider's format, whole or streamed in any chunk sizes;
// and the estimate from the sizes when no final usage is read (fail-closed).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { meterBody, reserveFor, UsageMeter } from '../src/model-usage.ts';

const meterOf = (...values: unknown[]) => {
  const meter = new UsageMeter();
  for (const value of values) meter.add(value);
  return meter;
};
const tokensOf = (...values: unknown[]) => meterOf(...values).tokens;

/** The body of `text` in chunks of `size` bytes, read through the meter; the text read back and the tokens counted. */
async function through(text: string, stream: boolean, size = 7, inputTokens = 0): Promise<{ text: string; tokens: number[] }> {
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
      controller.close();
    },
  });
  const tokens: number[] = [];
  const out = await new Response(meterBody(body, { stream, inputTokens }, (n) => tokens.push(n))).text();
  return { text: out, tokens };
}
const bytes = (text: string) => new TextEncoder().encode(text).length;
/** The estimate with no usage read: the request's input and the answer's bytes. */
const estimate = (text: string, inputTokens = 0) => inputTokens + Math.ceil(bytes(text) / 4);
/** The estimate with some usage read: that usage and the answer's bytes (not the request's: its input was read). */
const after = (read: number, text: string) => read + Math.ceil(bytes(text) / 4);

const sse = (...events: unknown[]) => events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('');

test('each provider, and cached input at a tenth: Anthropic, OpenAI Responses and Chat Completions, Gemini', () => {
  assert.equal(
    tokensOf({ usage: { input_tokens: 10, cache_creation_input_tokens: 3, cache_read_input_tokens: 20, output_tokens: 5 } }),
    20,
  );
  assert.equal(
    tokensOf({
      type: 'response.completed',
      response: { usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 900 }, output_tokens: 4, total_tokens: 1004 } },
    }),
    194,
  );
  assert.equal(
    tokensOf({ choices: [], usage: { prompt_tokens: 80, prompt_tokens_details: { cached_tokens: 50 }, total_tokens: 100 } }),
    55,
  );
  assert.equal(tokensOf({ usageMetadata: { promptTokenCount: 6, candidatesTokenCount: 4, totalTokenCount: 11 } }), 11);
  assert.equal(tokensOf({ usageMetadata: { totalTokenCount: 110, cachedContentTokenCount: 100 } }), 20);
  assert.equal(tokensOf({ usageMetadata: { promptTokenCount: 6, candidatesTokenCount: 4, thoughtsTokenCount: 3 } }), 13);
  assert.equal(tokensOf({ content: [] }, null, 'x', [1, 2], { usage: { output_tokens: -5, input_tokens: 'many' } }), 0);
  // A cached count above the total takes off no more than the total.
  assert.equal(tokensOf({ usage: { total_tokens: 10, input_tokens_details: { cached_tokens: 1e9 } } }), 1);
});

test('final usage: an Anthropic message_delta or answer, an OpenAI total, a Gemini chunk with its finishReason', () => {
  assert.equal(meterOf({ type: 'message_start', message: { usage: { input_tokens: 9, output_tokens: 1 } } }).final, false);
  assert.equal(meterOf({ type: 'message_delta', usage: { output_tokens: 9 } }).final, true);
  assert.equal(meterOf({ response: { usage: { total_tokens: 3 } } }).final, true);
  assert.equal(meterOf({ usageMetadata: { totalTokenCount: 5 }, candidates: [{}] }).final, false);
  assert.equal(meterOf({ usageMetadata: { totalTokenCount: 5 }, candidates: [{ finishReason: 'STOP' }] }).final, true);
  assert.equal(meterOf({ usageMetadata: {}, candidates: [{ finishReason: 'STOP' }] }).final, false, 'no count is not final');
});

test('an Anthropic stream: the input at its start, the output count that grows', async () => {
  const body = sse(
    { type: 'message_start', message: { usage: { input_tokens: 100, cache_read_input_tokens: 500, output_tokens: 1 } } },
    { type: 'content_block_delta', delta: { text: 'hi' } },
    { type: 'message_delta', usage: { output_tokens: 12 } },
    { type: 'message_delta', usage: { output_tokens: 40 } },
  );
  for (const size of [1, 5, 64, 100_000]) {
    const { text, tokens } = await through(body, true, size, 100_000);
    assert.equal(text, body, 'the bytes pass unchanged');
    assert.deepEqual(tokens, [190], `chunks of ${size}: the final usage, not the estimate`);
  }
});

test('OpenAI streams (Responses, and Chat Completions with its usage chunk); a Gemini stream to its finishReason', async () => {
  const responses = sse(
    { type: 'response.output_text.delta', delta: 'a' },
    { type: 'response.completed', response: { usage: { total_tokens: 321 } } },
    '[DONE]',
  );
  assert.deepEqual((await through(responses, true)).tokens, [321]);
  const chat = sse(
    { choices: [{ delta: { content: 'a' } }] },
    { choices: [], usage: { prompt_tokens: 20, completion_tokens: 2, total_tokens: 22 } },
    '[DONE]',
  );
  assert.deepEqual((await through(chat, true)).tokens, [22]);
  const gemini = sse(
    { usageMetadata: { totalTokenCount: 30 }, candidates: [{}] },
    { usageMetadata: { totalTokenCount: 75 }, candidates: [{ finishReason: 'STOP' }] },
  );
  assert.deepEqual((await through(gemini, true)).tokens, [75]);
  // Lines end with \r\n, and the last line has no end.
  const crlf = 'data: {"usage":{"total_tokens":5}}\r\n\r\ndata: {"usage":{"total_tokens":6}}';
  assert.deepEqual((await through(crlf, true, 3)).tokens, [6]);
});

test("a JSON answer, and Gemini's JSON array of chunks", async () => {
  assert.deepEqual((await through(JSON.stringify({ usage: { input_tokens: 3, output_tokens: 4 } }), false)).tokens, [7]);
  const chunks = JSON.stringify([
    { usageMetadata: { totalTokenCount: 10 }, candidates: [{}] },
    { usageMetadata: { totalTokenCount: 25 }, candidates: [{ finishReason: 'STOP' }] },
  ]);
  assert.deepEqual((await through(chunks, false)).tokens, [25]);
});

test('no final usage counts the estimate: a stream cut before its usage, no usage, not JSON, a cut JSON array', async () => {
  // A Chat Completions stream without its usage chunk, a Responses stream with no `response.completed`.
  const chat = sse({ choices: [{ delta: { content: 'a'.repeat(400) } }] }, '[DONE]');
  assert.deepEqual((await through(chat, true, 64, 1000)).tokens, [estimate(chat, 1000)]);
  const cut = sse({ type: 'response.output_text.delta', delta: 'b'.repeat(400) });
  assert.deepEqual((await through(cut, true)).tokens, [estimate(cut)]);
  assert.deepEqual((await through('not json', false, 7, 40)).tokens, [estimate('not json', 40)]);
  // A cut JSON array does not parse: no usage read.
  const array = JSON.stringify([{ usageMetadata: { totalTokenCount: 10 }, candidates: [{}] }]).slice(0, -1);
  assert.deepEqual((await through(array, false, 7, 400)).tokens, [estimate(array, 400)]);
  // A cut stream whose input was read (an Anthropic stream's start): that input, cached at a tenth, and the answer's
  // bytes; not the request's bytes, which would count its cached context in full.
  const start = sse({ type: 'message_start', message: { usage: { input_tokens: 50, cache_read_input_tokens: 50_000, output_tokens: 1 } } });
  assert.deepEqual((await through(start, true, 7, 200_000)).tokens, [after(5051, start)]);
  // Gemini: a stream cut before its finishReason.
  const gemini = sse({ usageMetadata: { totalTokenCount: 30 }, candidates: [{}] });
  assert.deepEqual((await through(gemini, true, 7, 999)).tokens, [after(30, gemini)]);
});

test('an overlong line is skipped: a final usage after it counts, else the estimate', async () => {
  const long = `data: ${'x'.repeat(1024 * 1024 + 10)}\n\n`;
  assert.deepEqual((await through(`${long}${sse({ usage: { total_tokens: 9 } })}`, true, 64 * 1024)).tokens, [9]);
  const usageLong = `data: {"response":{"usage":{"total_tokens":3}},"pad":"${'y'.repeat(1024 * 1024 + 10)}"}\n\n`;
  assert.deepEqual((await through(usageLong, true, 64 * 1024)).tokens, [estimate(usageLong)]);
  // A JSON answer above 2 MB is not parsed: its size counts.
  const big = JSON.stringify({ usage: { total_tokens: 1 }, pad: 'z'.repeat(2 * 1024 * 1024) });
  assert.deepEqual((await through(big, false, 256 * 1024)).tokens, [estimate(big)]);
});

test('a body the CLI stops reading counts once; a count that throws breaks nothing', async () => {
  const start = sse({ type: 'message_start', message: { usage: { input_tokens: 500, output_tokens: 1 } } });
  let push!: (s: string) => void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      push = (s) => controller.enqueue(new TextEncoder().encode(s));
    },
  });
  const tokens: number[] = [];
  const reader = meterBody(body, { stream: true, inputTokens: 0 }, (n) => tokens.push(n)).getReader();
  push(start);
  await reader.read();
  await reader.cancel('the CLI stopped');
  await reader.cancel('again').catch(() => {});
  assert.deepEqual(tokens, [after(501, start)]);

  const text = JSON.stringify({ usage: { total_tokens: 4 } });
  const throwing = meterBody(new Response(text).body!, { stream: false, inputTokens: 0 }, () => {
    throw new Error('waitUntil failed');
  });
  assert.equal(await new Response(throwing).text(), text);
});

test('with no usage read, the most that the input can be counts', async () => {
  assert.deepEqual((await through('xxxx', false, 7, 1_000_000)).tokens, [1_000_001]);
});

test('an empty answer settles 0, so the reservation goes back', async () => {
  assert.deepEqual((await through('', true)).tokens, [0]);
});

test("a call's reservation: its request at 4 bytes a token (at most 1,000,000) and its largest output", () => {
  assert.deepEqual(reserveFor('anthropic', { max_tokens: 32_000 }, 4000), {
    tokens: 33_000,
    input: 1000,
    output: 32_000,
    mostOutput: 32_000,
  });
  assert.equal(reserveFor('openai', { max_output_tokens: 100 }, 40).tokens, 110);
  assert.equal(reserveFor('openai', { max_completion_tokens: 200 }, 0).tokens, 200);
  assert.equal(reserveFor('openai', { max_tokens: 300 }, 0).tokens, 300);
  assert.equal(reserveFor('google-ai-studio', { generationConfig: { maxOutputTokens: 400 } }, 0).tokens, 400);
  // Gemini's snake_case spelling counts too, and the larger of the two.
  assert.equal(reserveFor('google-ai-studio', { generation_config: { max_output_tokens: 65_536 } }, 0).tokens, 65_536);
  assert.equal(
    reserveFor('google-ai-studio', { generationConfig: { maxOutputTokens: 10 }, generation_config: { max_output_tokens: 20 } }, 0).tokens,
    20,
  );
  // None named, or a value that is not a count: a default; a huge one: the most for one call.
  assert.equal(reserveFor('anthropic', {}, 0).tokens, 8192);
  assert.equal(reserveFor('anthropic', { max_tokens: 'all' }, 0).tokens, 8192);
  assert.equal(reserveFor('anthropic', { max_tokens: 1e12 }, 0).tokens, 128_000);
  assert.equal(reserveFor('openai', null, 4).tokens, 8193);
  // A request of 10 MB counts at most the largest context.
  assert.deepEqual(reserveFor('anthropic', { max_tokens: 1000 }, 10_000_000), {
    tokens: 1_001_000,
    input: 1_000_000,
    output: 1000,
    mostOutput: 1000,
  });
  // With no maximum in the request, the usual output is held, and the model can still write its most.
  assert.deepEqual(reserveFor('openai', {}, 0), { tokens: 8192, input: 0, output: 8192, mostOutput: 128_000 });
});

test('an image counts at a fixed most, whatever its bytes; text in its place counts by its bytes', () => {
  const image = `iVBORw0KGgo${'A'.repeat(4_000_000)}`;
  const requests: [provider: string, body: (data: string) => object][] = [
    ['anthropic', (data) => ({ messages: [{ content: [{ type: 'image', source: { type: 'base64', data } }] }] })],
    [
      'anthropic',
      (data) => ({ messages: [{ content: [{ type: 'tool_result', content: [{ type: 'image', source: { type: 'base64', data } }] }] }] }),
    ],
    ['openai', (data) => ({ input: [{ content: [{ type: 'input_image', image_url: `data:image/png;base64,${data}` }] }] })],
    ['openai', (data) => ({ messages: [{ content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${data}` } }] }] })],
    ['google-ai-studio', (data) => ({ contents: [{ parts: [{ inlineData: { data } }] }] })],
    ['google-ai-studio', (data) => ({ contents: [{ parts: [{ functionResponse: { parts: [{ inline_data: { data } }] } }] }] })],
  ];
  for (const [provider, body] of requests) {
    const input = (data: string) => reserveFor(provider, body(data), JSON.stringify(body(data)).length).input;
    const most = provider === 'openai' ? 50_000 : 10_000;
    assert.ok(input(image) >= most && input(image) < most + 100, `${provider}: ${input(image)}`);
    assert.ok(input('B'.repeat(400_000)) > 100_000, provider);
    assert.ok(input('iVBORw0KGgo') < 100, `${provider}: a small image counts by its bytes`);
  }
  // Gemini takes text and sound in the same place: the first characters alone do not make an image.
  for (const [kind, least] of [
    ['text/plain', 500_000],
    ['audio/wav', 500_000],
    ['image/png', 10_000],
  ] as const) {
    const part = { inlineData: { mimeType: kind, data: `R0lGOD${'A'.repeat(4_000_000)}` } };
    const { input } = reserveFor('google-ai-studio', { contents: [{ parts: [part] }] }, 4_000_000);
    assert.ok(input >= least && (kind !== 'image/png' || input < 11_000), `${kind}: ${input}`);
  }
  const elsewhere = { messages: [{ content: [{ type: 'tool_use', input: { type: 'image', source: { type: 'base64', data: image } } }] }] };
  assert.equal(reserveFor('anthropic', elsewhere, 4_000_000).input, 1_000_000);
});

test('done says whether the final usage was read, and the usage read', async () => {
  const seen: { final: boolean; read: number }[] = [];
  const run = async (text: string, stream: boolean) =>
    new Response(meterBody(new Response(text).body!, { stream, inputTokens: 0 }, (_n, answer) => void seen.push(answer))).text();
  await run(JSON.stringify({ usage: { input_tokens: 3, output_tokens: 4 } }), false);
  await run(sse({ type: 'message_start', message: { usage: { input_tokens: 50, output_tokens: 1 } } }), true);
  assert.deepEqual(seen, [
    { final: true, read: 7 },
    { final: false, read: 51 },
  ]);
});

test('with a compaction, the usage is the sum of the steps at the provider', () => {
  const meter = new UsageMeter();
  const iterations = [
    { type: 'compaction', input_tokens: 180_000, output_tokens: 3_500 },
    { type: 'message', input_tokens: 23_000, output_tokens: 1_000 },
  ];
  meter.add({ type: 'message_delta', usage: { input_tokens: 23_000, output_tokens: 1_000, iterations } });
  assert.deepEqual([meter.tokens, meter.final], [207_500, true]);
  // Without one, the steps say the same as the whole.
  const plain = new UsageMeter();
  plain.add({ usage: { input_tokens: 10, output_tokens: 5, iterations: [{ type: 'message', input_tokens: 10, output_tokens: 5 }] } });
  assert.equal(plain.tokens, 15);
});
