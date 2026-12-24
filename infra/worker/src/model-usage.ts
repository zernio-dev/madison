// The tokens of a model answer, read as it passes through the outbound hook (outbound.ts), for the limits' model tokens
// per day. The answer goes on to the CLI unchanged; the hook only reads the usage fields of each provider:
// - Anthropic Messages: `usage` (JSON, or a stream's `message_delta`: its final count) and `message_start`'s
//   `message.usage` (the input, at the start of a stream).
// - OpenAI Chat Completions and Responses: `usage.total_tokens`, in the answer, a stream's last chunk (the hook asks for
//   it: `stream_options.include_usage`) or `response.completed` (also `.incomplete` and `.failed`).
// - Gemini: `usageMetadata.totalTokenCount`, in the chunks of a stream (it grows). Its cached count often comes in the last chunk
//   only. The answer ends with a `finishReason`, or with the word that the prompt was blocked. The count of that chunk or of a later
//   one is final. A count before it is final only when the body then comes to its own end.
// Cached input costs about a tenth of new input, so a token read from the provider's cache counts as 0.1 token: the CLIs
// send the whole context again on each step, from the cache.
// An answer that starts with `{` or `[` is one JSON value (an object, or Gemini's array of chunks), whatever type its header names;
// any other is a stream (each `data:` line is one JSON object).
// Fail-closed: an answer whose final usage is not read (cut off, a line or a body too long to read, a format not known)
// counts at least an estimate: the usage read so far (an Anthropic stream's input, at its start) and the answer's bytes,
// 4 bytes a token; with no usage read at all, the request's bytes too.
// A summary of older turns that the provider wrote on the way (a `compaction` block) read the whole request once more. Only the final
// usage has it, in `iterations`: an answer cut before that counts the most that the request's input can be for it.
// Before the call goes, its check counts its most (`reserveFor`): the request's bytes and its largest output. The
// answer's count takes its place at the end; a call cut off before any answer keeps it.

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** A JSON answer larger than this is not parsed: the estimate from its size counts. */
const MAX_JSON_CHARS = 2 * 1024 * 1024;
/** A longer stream line is skipped: the estimate counts, unless a later line has the final usage. */
const MAX_LINE_CHARS = 1024 * 1024;
/** What a cached input token counts. */
const CACHED = 0.1;
/** Bytes per token of the estimate. */
const BYTES_PER_TOKEN = 4;

const anthropicInput = (usage: Record<string, unknown>): number =>
  count(usage.input_tokens) + count(usage.cache_creation_input_tokens) + CACHED * count(usage.cache_read_input_tokens);

/** The largest usage seen in the JSON values of one answer, and whether it was the final one. */
export class UsageMeter {
  /** The largest total, and the largest part of it from the cache: they can come in different chunks, so each is kept by itself. */
  private total = 0;
  private cached = 0;
  /** Gemini said that the answer is over. */
  private ended = false;
  private anthropicIn = 0;
  private anthropicOut = 0;
  /** The `compaction` blocks of a stream. */
  compactions = 0;
  /** The provider sent the usage of the whole answer. */
  final = false;

  add(value: unknown): void {
    if (Array.isArray(value)) {
      for (const item of value) this.add(item);
      return;
    }
    if (!isRecord(value)) return;
    const said = (reason: unknown) => typeof reason === 'string' && reason !== '';
    const blocked = isRecord(value.promptFeedback) && said(value.promptFeedback.blockReason);
    if (blocked || records(value.candidates).some((c) => said(c.finishReason))) this.ended = true;
    const gemini = value.usageMetadata;
    if (isRecord(gemini)) {
      const all =
        count(gemini.totalTokenCount) ||
        count(gemini.promptTokenCount) + count(gemini.candidatesTokenCount) + count(gemini.thoughtsTokenCount);
      this.total = Math.max(this.total, all);
      this.cached = Math.max(this.cached, count(gemini.cachedContentTokenCount));
      if (this.ended && all > 0) this.final = true;
    }
    if (value.type === 'content_block_start' && isRecord(value.content_block) && value.content_block.type === 'compaction')
      this.compactions += 1;
    const response = value.response;
    const message = value.message;
    const places: [unknown, boolean][] = [
      [value.usage, true],
      [isRecord(response) ? response.usage : null, true],
      // Anthropic's `message_start`: the input only; the output comes in `message_delta`.
      [isRecord(message) ? message.usage : null, false],
    ];
    for (const [usage, final] of places) {
      if (!isRecord(usage)) continue;
      if ('total_tokens' in usage) {
        const all = count(usage.total_tokens);
        const details = isRecord(usage.input_tokens_details)
          ? usage.input_tokens_details
          : isRecord(usage.prompt_tokens_details)
            ? usage.prompt_tokens_details
            : {};
        this.total = Math.max(this.total, all);
        this.cached = Math.max(this.cached, count(details.cached_tokens));
        if (final && all > 0) this.final = true;
        continue;
      }
      // Anthropic: no total; the input arrives first, the output count grows.
      // With `iterations`, each step at the provider has its own usage: only their sum has a compaction (a summary of older turns) in it.
      const steps = Array.isArray(usage.iterations) ? usage.iterations.filter(isRecord) : [];
      const sum = (of: (step: Record<string, unknown>) => number) =>
        Math.max(
          of(usage),
          steps.reduce((total, step) => total + of(step), 0),
        );
      this.anthropicIn = Math.max(this.anthropicIn, sum(anthropicInput));
      this.anthropicOut = Math.max(
        this.anthropicOut,
        sum((step) => count(step.output_tokens)),
      );
      if (final && 'output_tokens' in usage) this.final = true;
    }
  }

  /** The body came to its own end, not to a cut: no later count can come. */
  close(): void {
    if (this.ended && this.total > 0) this.final = true;
  }

  get tokens(): number {
    const total = this.total - (1 - CACHED) * Math.min(this.total, this.cached);
    return Math.round(Math.max(total, this.anthropicIn + this.anthropicOut));
  }
}

/**
 * The same bytes as `body`, and `done(tokens)` once when the body ends, fails or is cancelled: the final usage read, or
 * at least the estimate when there is none (also 0: the call's reservation is then given back). `final` says whether the
 * provider's own count of the whole answer was read; `read` is the usage read, final or not, with a compaction's input; `bytes` is the answer's size.
 */
export function meterBody(
  body: ReadableStream<Uint8Array>,
  /** `inputTokens`: the most that the request's input can be (`reserveFor`). */
  { inputTokens }: { inputTokens: number },
  done: (tokens: number, answer: { final: boolean; read: number; bytes: number }) => void,
): ReadableStream<Uint8Array> {
  const meter = new UsageMeter();
  let answerBytes = 0;
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let text = '';
  /** Null until the first character that is no space. */
  let stream: boolean | null = null;
  let tooLong = false;
  let finished = false;

  const parse = (json: string) => {
    try {
      meter.add(JSON.parse(json));
    } catch {
      // Not JSON (a comment, a cut-off line): it has no usage.
    }
  };
  const line = (raw: string) => {
    const trimmed = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (payload && payload !== '[DONE]') parse(payload);
  };
  const feed = (chunk: string) => {
    if (stream === null) {
      const first = chunk.trimStart()[0];
      if (first === undefined) return;
      stream = first !== '{' && first !== '[';
    }
    if (!stream) {
      if (tooLong || text.length + chunk.length > MAX_JSON_CHARS) {
        tooLong = true;
        text = '';
      } else text += chunk;
      return;
    }
    text += chunk;
    let end = text.indexOf('\n');
    while (end !== -1) {
      if (!tooLong && end <= MAX_LINE_CHARS) line(text.slice(0, end));
      tooLong = false;
      text = text.slice(end + 1);
      end = text.indexOf('\n');
    }
    if (text.length > MAX_LINE_CHARS) {
      tooLong = true;
      text = '';
    }
  };
  const finish = (whole = false) => {
    if (finished) return;
    finished = true;
    feed(decoder.decode());
    if (!tooLong && stream) line(text);
    else if (!tooLong) parse(text);
    if (whole) meter.close();
    text = '';
    const read = meter.tokens + (meter.final ? 0 : meter.compactions * inputTokens);
    const estimate = meter.final
      ? 0
      : read > 0
        ? read + Math.ceil(answerBytes / BYTES_PER_TOKEN)
        : inputTokens + Math.ceil(answerBytes / BYTES_PER_TOKEN);
    const tokens = Math.max(read, estimate);
    try {
      done(tokens, { final: meter.final, read, bytes: answerBytes });
    } catch {
      // The count is the caller's: its failure never breaks the answer.
    }
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch (error) {
        finish();
        controller.error(error);
        return;
      }
      if (chunk.done) {
        finish(true);
        controller.close();
        return;
      }
      answerBytes += chunk.value.byteLength;
      feed(decoder.decode(chunk.value, { stream: true }));
      controller.enqueue(chunk.value);
    },
    async cancel(reason) {
      finish();
      await reader.cancel(reason).catch(() => {});
    },
  });
}

/** A call's largest output when it names none, and the most counted for one call: no model writes more at once. */
const DEFAULT_MAX_OUTPUT = 8_192;
const MAX_OUTPUT = 128_000;
/** The most counted for one request's input: the largest context of a model (1M tokens). */
const MAX_INPUT = 1_000_000;

/** Gemini takes its fields in both spellings (camelCase and the proto's snake_case). */
export function geminiConfig(body: Record<string, unknown>): Record<string, unknown>[] {
  return [body.generationConfig, body.generation_config].filter(isRecord);
}

/** The most that one image counts, whatever its bytes: more than the provider counts for it. OpenAI's small models count up to 48,169. */
const IMAGE_TOKENS: Record<string, number> = { anthropic: 10_000, openai: 50_000, 'google-ai-studio': 10_000 };
/** The kinds of an image; a part that names another kind (text, sound) counts by its bytes. */
const IMAGE_KIND = /^image\/(?:png|jpeg|gif|webp)$/i;
/** The first characters of a PNG, JPEG, GIF and WebP in base64. */
const IMAGE_DATA = /^(?:iVBORw0KGgo|\/9j\/|R0lGOD|UklGR)/;

/** The base64 of each image in a request, at the places where the provider reads images: any other text counts by its bytes. */
function imagesOf(provider: string, body: Record<string, unknown>): string[] {
  const found: unknown[] = [];
  if (provider === 'anthropic') {
    for (const block of records(body.messages).flatMap((m) => records(m.content)))
      for (const part of [block, ...(block.type === 'tool_result' ? records(block.content) : [])])
        if (part.type === 'image' && isRecord(part.source) && part.source.type === 'base64') found.push(part.source.data);
  } else if (provider === 'openai') {
    const items = [...records(body.input), ...records(body.messages)];
    for (const part of items.flatMap((item) => [...records(item.content), ...records(item.output)])) {
      const url = isRecord(part.image_url) ? part.image_url.url : part.image_url;
      if (typeof url === 'string') found.push(/^data:image\/[a-z]+;base64,(.*)$/s.exec(url)?.[1]);
    }
  } else {
    for (const part of records(body.contents).flatMap((content) => records(content.parts))) {
      const answer = isRecord(part.functionResponse)
        ? part.functionResponse
        : isRecord(part.function_response)
          ? part.function_response
          : {};
      for (const { inlineData, inline_data } of [part, ...records(answer.parts)])
        for (const image of [inlineData, inline_data])
          if (isRecord(image) && [image.mimeType, image.mime_type].every((kind) => kind === undefined || IMAGE_KIND.test(String(kind))))
            found.push(image.data);
    }
  }
  return found.filter((data): data is string => typeof data === 'string' && IMAGE_DATA.test(data));
}

/**
 * The most tokens a model call can use, counted when it is checked: its request at 4 bytes a token, each image at a fixed
 * count (at most a model's context together), and its largest output. `input` and `output` are the two parts. `mostOutput`: the most that it
 * can write; without a maximum in the request that is more than the usual output that is held for it.
 */
export function reserveFor(
  provider: string,
  body: unknown,
  requestBytes: number,
): { tokens: number; input: number; output: number; mostOutput: number } {
  const b = isRecord(body) ? body : {};
  const named =
    provider === 'anthropic'
      ? [b.max_tokens]
      : provider === 'openai'
        ? [b.max_output_tokens, b.max_completion_tokens, b.max_tokens]
        : geminiConfig(b).flatMap((c) => [c.maxOutputTokens, c.max_output_tokens]);
  const largest = Math.max(0, ...named.map(count));
  const output = Math.round(largest > 0 ? Math.min(largest, MAX_OUTPUT) : DEFAULT_MAX_OUTPUT);
  const images = imagesOf(provider, b);
  const imageBytes = images.reduce((total, data) => total + data.length, 0);
  // A small image counts by its bytes, as before.
  const text = Math.max(0, requestBytes - imageBytes) / BYTES_PER_TOKEN;
  const seen = images.reduce((total, data) => total + Math.min(data.length / BYTES_PER_TOKEN, IMAGE_TOKENS[provider] ?? MAX_INPUT), 0);
  const input = Math.min(Math.ceil(text + seen), MAX_INPUT);
  return { tokens: input + output, input, output, mostOutput: largest > 0 ? output : MAX_OUTPUT };
}
