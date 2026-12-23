import { answerBlocks, turnErrorText } from './event-errors';

/** The last words of a chat that ended: an error of the run, in Madison's words, or what Madison said last. */
export interface RunEnd {
  text: string;
  error: boolean;
}

/** Room for the reason, not for a whole answer: the chat has that. */
const MAX_CHARS = 400;

const cut = (text: string): string => (text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS).trimEnd()}…` : text);

/** Null when the chat has said nothing yet. For the set-up's Brain step, which shows why a build ended with no file. */
export function runEndOf(events: ReadonlyArray<{ type: string; payload: unknown }>): RunEnd | null {
  let end: RunEnd | null = null;
  for (const { type, payload } of events) {
    const { code, message, content, info } = (payload ?? {}) as { code?: unknown; message?: unknown; content?: unknown; info?: unknown };
    // An `info` line says nothing about how the run ended.
    if (type === 'error' && info !== true)
      end = { text: cut(turnErrorText({ code, message: typeof message === 'string' ? message : '' })), error: true };
    if (type !== 'assistant.message' || !Array.isArray(content)) continue;
    const said = answerBlocks(content)
      .flatMap((block) => {
        const { type: kind, text } = (block ?? {}) as { type?: unknown; text?: unknown };
        return kind === 'text' && typeof text === 'string' ? [text.trim()] : [];
      })
      .filter(Boolean)
      .join(' ');
    if (said) end = { text: cut(said), error: false };
  }
  return end;
}
