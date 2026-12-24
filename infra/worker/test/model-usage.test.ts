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
async function through(text: string, size = 7, inputTokens = 0): Promise<{ text: string; tokens: number[] }> {
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
      controller.close();
    },
  });
  const tokens: number[] = [];
  const out = await new Response(meterBody(body, { inputTokens }, (n) => tokens.push(n))).text();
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
    const { text, tokens } = await through(body, size, 100_000);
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
  assert.deepEqual((await through(responses)).tokens, [321]);
  const chat = sse(
    { choices: [{ delta: { content: 'a' } }] },
    { choices: [], usage: { prompt_tokens: 20, completion_tokens: 2, total_tokens: 22 } },
    '[DONE]',
  );
  assert.deepEqual((await through(chat)).tokens, [22]);
  const gemini = sse(
    { usageMetadata: { totalTokenCount: 30 }, candidates: [{}] },
    { usageMetadata: { totalTokenCount: 75 }, candidates: [{ finishReason: 'STOP' }] },
  );
  assert.deepEqual((await through(gemini)).tokens, [75]);
  // Lines end with \r\n, and the last line has no end.
  const crlf = 'data: {"usage":{"total_tokens":5}}\r\n\r\ndata: {"usage":{"total_tokens":6}}';
  assert.deepEqual((await through(crlf, 3)).tokens, [6]);
});

/** A stream as Google sends it: `data: ` with one JSON object, and \r\n\r\n after it. */
const google = (...chunks: object[]) => chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\r\n\r\n`).join('');
/** One chunk of a Gemini answer. `usage`: total, prompt, output, thoughts, and the cached part of the prompt. */
const geminiChunk = (text: string, usage: number[] | null, finishReason?: string) => {
  const [totalTokenCount, promptTokenCount, candidatesTokenCount, thoughtsTokenCount, cachedContentTokenCount] = usage ?? [];
  return {
    candidates: [{ content: { parts: [{ text }], role: 'model' }, index: 0, ...(finishReason ? { finishReason } : {}) }],
    ...(usage
      ? {
          usageMetadata: {
            promptTokenCount,
            candidatesTokenCount,
            totalTokenCount,
            ...(cachedContentTokenCount ? { cachedContentTokenCount } : {}),
            promptTokensDetails: [{ modality: 'TEXT', tokenCount: promptTokenCount }],
            thoughtsTokenCount,
          },
        }
      : {}),
    modelVersion: 'gemini-3.8-flash',
    responseId: 'answer-1',
  };
};

test("a Gemini stream's cached count comes in its last chunk, and takes its part off all the same", async () => {
  // The counts of a stream that Google's own program recorded: the first two chunks name no cached part.
  const late = google(
    geminiChunk('I open', [10_587, 10_491, 16, 80]),
    geminiChunk(' the page.', [10_623, 10_491, 52, 80]),
    geminiChunk('', [10_623, 10_491, 52, 80, 8_126], 'STOP'),
  );
  const discounted = Math.round(10_623 - 0.9 * 8_126);
  for (const size of [1, 7, 4096]) assert.deepEqual((await through(late, size, 100_000)).tokens, [discounted]);
  // The prompt can grow with the last chunk too.
  const grows = google(geminiChunk('a', [9_293, 8_968, 18, 307]), geminiChunk('', [9_936, 9_611, 18, 307, 8_038], 'STOP'));
  assert.deepEqual((await through(grows)).tokens, [Math.round(9_936 - 0.9 * 8_038)]);
  // In each chunk, only in the first one, and in none.
  const each = google(geminiChunk('a', [110, 100, 5, 5, 80]), geminiChunk('b', [120, 100, 15, 5, 80], 'STOP'));
  assert.deepEqual((await through(each)).tokens, [48]);
  const early = google(geminiChunk('a', [110, 100, 5, 5, 80]), geminiChunk('b', [120, 100, 15, 5], 'STOP'));
  assert.deepEqual((await through(early)).tokens, [48]);
  const none = google(geminiChunk('a', [110, 100, 5, 5]), geminiChunk('b', [120, 100, 15, 5], 'STOP'));
  assert.deepEqual((await through(none)).tokens, [120]);
  // OpenAI's, when a later value names the cached part.
  assert.equal(
    tokensOf({ usage: { total_tokens: 100 } }, { usage: { total_tokens: 100, input_tokens_details: { cached_tokens: 50 } } }),
    55,
  );
});

test("a Gemini stream's count and its end come in different chunks, in either order", async () => {
  const usage = [120, 100, 15, 5, 80];
  assert.deepEqual((await through(google(geminiChunk('a', usage), geminiChunk('', null, 'STOP')))).tokens, [48]);
  assert.deepEqual((await through(google(geminiChunk('a', null, 'STOP'), geminiChunk('', usage)))).tokens, [48]);
  // A prompt that Google blocks has no candidates: its count is the whole one.
  const blocked = { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: 100, totalTokenCount: 100 } };
  assert.deepEqual((await through(google(blocked), 7, 999)).tokens, [100]);
  // Cut between the end and its count: the count of before is not the whole one.
  const parts = [geminiChunk('a', [1_000, 900, 95, 5]), geminiChunk('b', null, 'STOP')].map((chunk) =>
    new TextEncoder().encode(google(chunk)),
  );
  const seen: { tokens: number; final: boolean }[] = [];
  const open = new ReadableStream<Uint8Array>({ start: (controller) => parts.forEach((part) => controller.enqueue(part)) });
  const reader = meterBody(open, { inputTokens: 0 }, (tokens, { final }) => seen.push({ tokens, final })).getReader();
  await reader.read();
  await reader.read();
  await reader.cancel('the CLI stopped');
  assert.deepEqual(seen, [{ tokens: 1_000 + Math.ceil(parts.reduce((sum, part) => sum + part.length, 0) / 4), final: false }]);
  // An end with no count at all, and a count with no end, are estimates.
  const uncounted = google(geminiChunk('a', null, 'STOP'));
  assert.deepEqual((await through(uncounted, 7, 999)).tokens, [estimate(uncounted, 999)]);
  const cut = google(geminiChunk('a', usage));
  assert.deepEqual((await through(cut, 7, 999)).tokens, [after(48, cut)]);
});

test('the first character says whether an answer is a stream or JSON', async () => {
  const usage = { usage: { total_tokens: 9 } };
  assert.deepEqual((await through(`\r\n  ${JSON.stringify(usage, null, 2)}`, 1)).tokens, [9]);
  for (const start of ['', '\n\n', ': a comment\n\n', 'event: message\n'])
    assert.deepEqual((await through(start + sse(usage), 1)).tokens, [9], start);
});

test("a JSON answer, and Gemini's JSON array of chunks", async () => {
  assert.deepEqual((await through(JSON.stringify({ usage: { input_tokens: 3, output_tokens: 4 } }))).tokens, [7]);
  const chunks = JSON.stringify([
    { usageMetadata: { totalTokenCount: 10 }, candidates: [{}] },
    { usageMetadata: { totalTokenCount: 25 }, candidates: [{ finishReason: 'STOP' }] },
  ]);
  assert.deepEqual((await through(chunks)).tokens, [25]);
});

test('no final usage counts the estimate: a stream cut before its usage, no usage, not JSON, a cut JSON array', async () => {
  // A Chat Completions stream without its usage chunk, a Responses stream with no `response.completed`.
  const chat = sse({ choices: [{ delta: { content: 'a'.repeat(400) } }] }, '[DONE]');
  assert.deepEqual((await through(chat, 64, 1000)).tokens, [estimate(chat, 1000)]);
  const cut = sse({ type: 'response.output_text.delta', delta: 'b'.repeat(400) });
  assert.deepEqual((await through(cut)).tokens, [estimate(cut)]);
  assert.deepEqual((await through('not json', 7, 40)).tokens, [estimate('not json', 40)]);
  // A cut JSON array does not parse: no usage read.
  const array = JSON.stringify([{ usageMetadata: { totalTokenCount: 10 }, candidates: [{}] }]).slice(0, -1);
  assert.deepEqual((await through(array, 7, 400)).tokens, [estimate(array, 400)]);
  // A cut stream whose input was read (an Anthropic stream's start): that input, cached at a tenth, and the answer's
  // bytes; not the request's bytes, which would count its cached context in full.
  const start = sse({ type: 'message_start', message: { usage: { input_tokens: 50, cache_read_input_tokens: 50_000, output_tokens: 1 } } });
  assert.deepEqual((await through(start, 7, 200_000)).tokens, [after(5051, start)]);
  // Gemini: a stream cut before its finishReason.
  const gemini = sse({ usageMetadata: { totalTokenCount: 30 }, candidates: [{}] });
  assert.deepEqual((await through(gemini, 7, 999)).tokens, [after(30, gemini)]);
});

test('an overlong line is skipped: a final usage after it counts, else the estimate', async () => {
  const long = `data: ${'x'.repeat(1024 * 1024 + 10)}\n\n`;
  assert.deepEqual((await through(`${long}${sse({ usage: { total_tokens: 9 } })}`, 64 * 1024)).tokens, [9]);
  const usageLong = `data: {"response":{"usage":{"total_tokens":3}},"pad":"${'y'.repeat(1024 * 1024 + 10)}"}\n\n`;
  assert.deepEqual((await through(usageLong, 64 * 1024)).tokens, [estimate(usageLong)]);
  // A JSON answer above 2 MB is not parsed: its size counts.
  const big = JSON.stringify({ usage: { total_tokens: 1 }, pad: 'z'.repeat(2 * 1024 * 1024) });
  assert.deepEqual((await through(big, 256 * 1024)).tokens, [estimate(big)]);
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
  const reader = meterBody(body, { inputTokens: 0 }, (n) => tokens.push(n)).getReader();
  push(start);
  await reader.read();
  await reader.cancel('the CLI stopped');
  await reader.cancel('again').catch(() => {});
  assert.deepEqual(tokens, [after(501, start)]);

  const text = JSON.stringify({ usage: { total_tokens: 4 } });
  const throwing = meterBody(new Response(text).body!, { inputTokens: 0 }, () => {
    throw new Error('waitUntil failed');
  });
  assert.equal(await new Response(throwing).text(), text);
});

test('with no usage read, the most that the input can be counts', async () => {
  assert.deepEqual((await through('xxxx', 7, 1_000_000)).tokens, [1_000_001]);
});

test('an empty answer settles 0, so the reservation goes back', async () => {
  assert.deepEqual((await through('')).tokens, [0]);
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
  const seen: { final: boolean; read: number; bytes: number }[] = [];
  const run = async (text: string) =>
    new Response(meterBody(new Response(text).body!, { inputTokens: 0 }, (_n, answer) => void seen.push(answer))).text();
  await run(JSON.stringify({ usage: { input_tokens: 3, output_tokens: 4 } }));
  await run(sse({ type: 'message_start', message: { usage: { input_tokens: 50, output_tokens: 1 } } }));
  assert.deepEqual(seen, [
    { final: true, read: 7, bytes: 46 },
    { final: false, read: 51, bytes: 90 },
  ]);
});

test('an answer cut after a compaction counts the input of that step too', async () => {
  const start = { type: 'message_start', message: { usage: { input_tokens: 23_000, output_tokens: 1 } } };
  const block = { type: 'content_block_start', index: 0, content_block: { type: 'compaction', content: null } };
  const cut = sse(start, block);
  assert.deepEqual((await through(cut, 7, 180_000)).tokens, [after(203_001, cut)]);
  const iterations = [
    { type: 'compaction', input_tokens: 150_000, output_tokens: 3_000 },
    { type: 'message', input_tokens: 23_000, output_tokens: 1_000 },
  ];
  const whole = sse(start, block, { type: 'message_delta', usage: { output_tokens: 1_000, iterations } });
  assert.deepEqual((await through(whole, 7, 180_000)).tokens, [177_000]);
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
