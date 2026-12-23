import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const KB = 1024;
const MB = 1024 * KB;

/**
 * The most bytes that a route reads of the body of one request. A route that takes more than `DEFAULT` on purpose names its limit here, with
 * what it takes. The zip of a brain import is no part of this: its route counts it (api/brain/import).
 */
export const BODY_LIMITS = {
  /** Forms, settings, and the text of a routine or a follow-up (50,000 characters). */
  DEFAULT: MB,
  /** api/auth: a key, or a provider and a page to come back to. */
  SIGN_IN: 64 * KB,
  /** The pictures of one chat message (4 MB, which the route checks in its own words), its text and what a form puts around them. */
  CHAT_MESSAGE: 5 * MB,
  /** What a card of the chat showed, or what the agent gives to a tool: it can hold the text of a whole file. */
  TOOL_INPUT: 4 * MB,
  /** Up to 1,000 files of the brain, each with its path and its version. */
  BRAIN_CHANGE: 4 * MB,
  /** The list of a brain import in parts: up to 10,000 files, each with its path, its size and its hash. There is room for paths of 250 characters. */
  BRAIN_IMPORT_LIST: 4 * MB,
  /**
   * The events of the agent service. It sends one event alone when that event is large, and it sends it again until the web app takes it: a
   * limit that one event can pass would stop the record of that chat. Only for a route that checks the service's secret first.
   */
  AGENT_EVENTS: Infinity,
} as const;

/** The same words when the route counts the pictures and when the whole message is too big, which only its pictures can make it. */
export const IMAGES_TOO_LARGE = 'The images of one message can total at most 4 MB';

const tooLarge = (limit: number) =>
  new ApiError({
    code: ErrorCodes.PAYLOAD_TOO_LARGE,
    status: 413,
    message:
      limit === BODY_LIMITS.CHAT_MESSAGE
        ? IMAGES_TOO_LARGE
        : `This request is too big. The most is ${limit < MB ? `${limit / KB} KB` : `${limit / MB} MB`}`,
  });

/** The most values (items and fields) of one JSON body. As objects they take far more memory than their text. The longest list, 10,000 files of an import, has 40,000. */
export const MAX_VALUES = 100_000;

const [QUOTE, BACKSLASH, COMMA, OPEN_LIST, OPEN_OBJECT] = [...'"\\,[{'].map((sign) => sign.charCodeAt(0));

/** A 413 for a JSON text of more than `MAX_VALUES` values, before it is parsed. Text that is no JSON is for the parser to refuse. */
export function refuseManyValues(json: Uint8Array): void {
  let values = 1;
  for (let i = 0; i < json.length; i++) {
    const byte = json[i];
    if (byte === QUOTE) {
      // To the end of the string: the next quote that no backslash takes.
      for (let slashes = 1; slashes % 2 === 1;) {
        i = json.indexOf(QUOTE, i + 1);
        if (i < 0) return;
        for (slashes = 0; json[i - 1 - slashes] === BACKSLASH; slashes++);
      }
    } else if ((byte === COMMA || byte === OPEN_LIST || byte === OPEN_OBJECT) && ++values > MAX_VALUES)
      throw new ApiError({ code: ErrorCodes.PAYLOAD_TOO_LARGE, status: 413, message: 'This request is too big. It has too many entries' });
  }
}

/** The body of the request, or a 413 as soon as more than `limit` bytes of it are here. It counts them: the length that the request names can be wrong or missing. */
export async function readBytes(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      // Not waited for: a copy of the request that another part of the server holds can keep it open.
      void reader.cancel().catch(() => {});
      throw tooLarge(limit);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}
