import { storedErrorText } from '@madison/errors';

/**
 * The words of the errors in a chat's stored events: for the page of the chat, and for the export of a workspace. An event of an older
 * Madison holds raw text (a provider's answer, a program's output): it has no error id, and plain words take its place.
 */
const TURN_FAILED = 'Something went wrong in this answer. Send your message again.';
const PUBLISH_FAILED = 'Madison could not publish the change.';
const OWN_STEP_TEXTS: ReadonlySet<string> = new Set(['Stopped.', 'Not allowed.']);

/** The codes of an `error` event whose message is always Madison's own words. */
const OWN_WORDS: ReadonlySet<unknown> = new Set(['notice', 'cloud_notice', 'login_needed']);

/** An `error` event. With any other code the message can be raw text, and shows only with an error id. */
export const turnErrorText = ({ code, message }: { code: unknown; message: string }): string =>
  OWN_WORDS.has(code) ? message || TURN_FAILED : storedErrorText(message, TURN_FAILED);

/** The content of a `tool.result` that failed. */
export const failedStepText = (content: string): string =>
  OWN_STEP_TEXTS.has(content) ? content : storedErrorText(content, 'This step did not work.');

/** The `error` of a `session.committed`. */
export const publishErrorText = (error: string): string => storedErrorText(error, PUBLISH_FAILED);

/**
 * The `result` of a `turn.completed` is kept for a turn that ended well only: an older turn that failed, or that was stopped while it failed,
 * repeats the raw error there. The answer's own text is in its `assistant.message`.
 */
export const keepsResult = (status: unknown): boolean => status === 'success';

/** Claude Code's own message for a model call that failed: `API Error: 400 {...}`, or a few words and then the same with the status. It
 * is one line, or a body (JSON, a page of a proxy) follows the status: another long text that starts so is an answer about such an error. */
const CLI_ERROR =
  /^(?:API Error(?:: | \()[^\n]*$|[^\n{]{1,120}[.·] API Error: \d{3}\b[^\n]*$|(?:[^\n{]{1,120}[.·] )?API Error: \d{3}\s*[{<])/;

/** The blocks of an `assistant.message`: none for Claude Code's own error message, which an older Madison stored as an answer. */
export function answerBlocks(blocks: readonly unknown[]): readonly unknown[] {
  const [only] = blocks as ReadonlyArray<{ type?: unknown; text?: unknown } | null>;
  return blocks.length === 1 && only?.type === 'text' && CLI_ERROR.test(text(only.text).trimEnd()) ? [] : blocks;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A stored event's payload with no raw error in it; every other payload as it is. */
export function withCleanEvent(type: unknown, payload: Record<string, unknown>): Record<string, unknown> {
  if (type === 'error') return { ...payload, message: turnErrorText({ code: payload.code, message: text(payload.message) }) };
  if (type === 'tool.result' && payload.isError === true) return { ...payload, content: failedStepText(text(payload.content)) };
  if (type === 'session.committed' && text(payload.error)) return { ...payload, error: publishErrorText(text(payload.error)) };
  if (type === 'turn.completed' && !keepsResult(payload.status)) return { ...payload, result: null };
  if (type === 'assistant.message' && Array.isArray(payload.content)) return { ...payload, content: answerBlocks(payload.content) };
  return payload;
}
