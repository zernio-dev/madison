import { withoutErrorId } from '@madison/errors';

import { answerBlocks, turnErrorText } from './event-errors';

/** The last words of a chat that built the brain: an error of the build, in Madison's words, or what Madison said last. */
export interface RunEnd {
  text: string;
  error: boolean;
  /** The build ended in an error, so what it had to do is not finished. */
  failed: boolean;
  /** A person stopped the build before its end. */
  stopped?: true;
  /** The chat cannot go on: only a new one can finish the work. */
  chatOver?: true;
}

/** The events that say how a build ended. */
export const END_EVENTS = ['user.message', 'error', 'assistant.message', 'turn.completed'];

/** Room for the reason, not for a whole answer: the chat has that. */
const MAX_CHARS = 400;

const cut = (text: string): string => (text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS).trimEnd()}…` : text);

/** A sentence of its own, at the end of the reason: this chat takes no more messages. */
const NEW_CHAT = / Start a new chat(?: and ask again there)?\.$/;
/** What Madison says beside the error that ended a turn: how the next message starts, not what went wrong. */
const LOST_CONVERSATION = 'Madison could not open the saved conversation again.';

/** The words of a chat's error for a page that has "Try again" in the place of the chat's text field. */
const forButton = (text: string): string =>
  text
    .replace(NEW_CHAT, '')
    .replace(/ \(docs\/[^)]*\)/g, '')
    // Its button starts a new chat when the provider is another one.
    .replace(', for new chats.', '.')
    .replace(
      'Madison could not finish this answer. Send your message again. If it fails again, start a new chat.',
      'The model stopped before it finished. Try again.',
    )
    .replace(
      'This answer is not finished, and Madison does not know why. Try again. If it fails again, start a new chat.',
      'The build is not finished, and Madison does not know why. Try again.',
    )
    .replace('went wrong in this answer', 'went wrong')
    .replace(/^Your message did not run\. /, '')
    .replace(/^This answer was stopped/, 'The build was stopped')
    // `The turn`: how an older Madison said it, in the chats that are stored.
    .replace(/^(?:The turn|This answer) (read|took)/, 'The build $1')
    .replace('so the turn stopped', 'so the build stopped')
    .replace(' Your next message starts a new one, without what was said before.', '')
    .replace(/ (?:Ask for less in one message|Write in the chat to go on|Ask again in the chat)\.$/, ' Try again.')
    .replaceAll('Send your message again', 'Try again')
    .replaceAll('send your message again', 'try again');

type Words = Pick<RunEnd, 'text' | 'error' | 'chatOver'>;

/** What one event says, or null. `last`: what the same turn said before it. */
function wordsOf(type: string, payload: Record<string, unknown>, last: Words | null): Words | null {
  const { code, message, content, info } = payload;
  // An `info` line says nothing about how the run ended.
  if (type === 'error' && info !== true) {
    const text = withoutErrorId(turnErrorText({ code, message: typeof message === 'string' ? message : '' }));
    if (last?.error && text.startsWith(LOST_CONVERSATION)) return null;
    return { text: cut(forButton(text)), error: true, ...(NEW_CHAT.test(text) ? { chatOver: true } : {}) };
  }
  if (type !== 'assistant.message' || !Array.isArray(content)) return null;
  const said = answerBlocks(content)
    .flatMap((block) => {
      const { type: kind, text } = (block ?? {}) as { type?: unknown; text?: unknown };
      return kind === 'text' && typeof text === 'string' ? [text.trim()] : [];
    })
    .filter(Boolean)
    .join(' ');
  return said ? { text: cut(said), error: false } : null;
}

/** How a turn that built ended. `status` null: nobody stored its end, so its last error says it. */
function endOf(words: Words | null, status: unknown): RunEnd | null {
  if (status === 'interrupted') return { text: 'The build was stopped.', error: false, failed: false, stopped: true };
  // It ended in an error that no event has: what Madison said before is not the reason.
  if (status === 'error' && !words?.error)
    return { text: forButton(turnErrorText({ code: null, message: '' })), error: true, failed: true };
  return words && { ...words, failed: status === null ? words.error : status === 'error' };
}

/** The message that starts a build, or has it go on (libs/setup/brain-build.ts in the web app). */
const isBuild = (text: unknown): boolean => typeof text === 'string' && text.startsWith('/company-brain');

/** The tools that write a file: the ones of the CLIs, by the names that the chat gives them, and Madison's own for a CLI that has none. */
const WRITES = /^(?:Write|Edit|MultiEdit|NotebookEdit|Edit files|fileChange|file_change|(?:mcp__.+__)?write_knowledge_file)$/;
const writes = ({ content }: Record<string, unknown>): boolean =>
  Array.isArray(content) &&
  content.some((block: { type?: unknown; name?: unknown } | null) => block?.type === 'tool_use' && WRITES.test(String(block.name)));

/**
 * How the build of the brain in this chat ended, from its events, oldest first. Null when the chat has said nothing yet. The last turn that
 * built counts, and what was said in it. A person can write in the same chat after it: a later answer that wrote files and ended well is the
 * end of the build too. An answer to a question, or one that failed or was stopped, says nothing about it. Older events can be left out: a turn whose message is not there
 * counts as a build.
 */
export function runEndOf(events: ReadonlyArray<{ type: string; payload: unknown }>): RunEnd | null {
  let end: RunEnd | null = null;
  /** Of each message that has no turn yet, whether it builds. */
  let messages: boolean[] = [];
  let words: Words | null = null;
  let over = false;
  let builds = true;
  let wrote = false;
  for (const { type, payload } of events) {
    const event = (payload ?? {}) as Record<string, unknown>;
    if (type === 'user.message') {
      // A build starts only in a chat where nothing runs or waits.
      messages = isBuild(event.text) ? [true] : [...messages, false];
    }
    // The first event after the end of a turn that a message still waits for is of the next one.
    if (over && messages.length > 0) {
      words = null;
      over = false;
      wrote = false;
    }
    if (type !== 'turn.completed') {
      words = wordsOf(type, event, words) ?? words;
      wrote ||= type === 'assistant.message' && writes(event);
      continue;
    }
    builds = messages.shift() ?? builds;
    if (builds || (wrote && event.status === 'success')) end = endOf(words, event.status ?? null);
    over = true;
  }
  return over || messages[0] === false ? end : (endOf(words, null) ?? end);
}
