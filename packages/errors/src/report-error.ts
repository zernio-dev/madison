/**
 * An error that a person sees has two halves: a plain text with a short id, and one line in the server's log with the same id and what
 * really happened. The person reads the id to whoever runs Madison, who finds the line. Nothing of the raw error is in the text.
 */
import { redactUrlSecrets } from './redact-url-secrets.ts';

/** No 0, 1, I, L, O or U: the id is read aloud and typed. */
const ID_LETTERS = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const ID_LENGTH = 8;
const ID_IN_TEXT = String.raw` \(Error ID: ([${ID_LETTERS}]{${ID_LENGTH}})\)`;
const WITH_ID = new RegExp(`${ID_IN_TEXT}$`);
const LOG_CHARS = 2_000;
const LOG_FRAMES = 4;
/** What is masked of a very long text. More than is logged: a key at the log's cut is masked whole. */
const MASKED_CHARS = 16_000;
const CONTROL_CHARS = /[\s\p{Cc}]+/gu;

/** A new id. It says nothing about the error, the person or the workspace. */
function newErrorId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(ID_LENGTH)), (byte) => ID_LETTERS[byte % ID_LETTERS.length]).join('');
}

/** True for a text that `reportError` made. A stored error with no id is one that an older Madison wrote, with raw text in it. */
export const hasErrorId = (text: string): boolean => WITH_ID.test(text);

/** The id of a text that `reportError` made. */
export const errorIdOf = (text: string): string | null => WITH_ID.exec(text)?.[1] ?? null;

/** A stored error as a page may show it: the text that `reportError` made, or `fallback` in place of an older, raw one. */
export const storedErrorText = (stored: string, fallback: string): string => (hasErrorId(stored) ? stored : fallback);

/** The text without the id, for a place where nobody asks for it. */
export const withoutErrorId = (text: string): string => text.replace(new RegExp(ID_IN_TEXT, 'g'), '');

/** An error whose message is Madison's own words for the person, with nothing of another error in it. `reportError` shows the message. */
export class PlainError extends Error {}

function chainOf(error: unknown): string[] {
  const texts: string[] = [];
  for (let at = error, depth = 0; at !== undefined && at !== null && depth < 5; depth += 1) {
    if (!(at instanceof Error)) {
      texts.push(typeof at === 'string' ? at : safeJson(at));
      break;
    }
    const code = (at as { code?: unknown }).code;
    texts.push(`${at.name}${typeof code === 'string' ? ` ${code}` : ''}: ${at.message}`);
    at = at.cause;
  }
  return texts;
}

/** Where it was thrown: the first lines of the stack, after the message (which can have lines of its own). */
function framesOf(error: unknown): string {
  const frames = error instanceof Error ? (error.stack ?? '').split('\n').filter((line) => /^\s+at .*:\d+:\d+\)?$/.test(line)) : [];
  return frames.length > 0
    ? ` [${frames
        .slice(0, LOG_FRAMES)
        .map((line) => line.trim())
        .join(', ')}]`
    : '';
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * An error in one line for the server's log, with its causes: keys and tokens masked, emails masked, and the values of a failed query
 * left out (Drizzle writes them after the SQL, and they are a person's data). `chars`: the most of each cause. `mask`: takes the keys out
 * that the caller knows, also one with no usual shape. It gets each text before any cut, because it does not find a part of a key.
 */
export function errorForLog(error: unknown, chars = LOG_CHARS, mask: (text: string) => string = asItIs): string {
  const text = chainOf(error)
    .map((one) => masked(mask(one.replace(/\nparams: [\s\S]*$/, ''))).slice(0, chars))
    .join(' <- ');
  return `${text}${masked(mask(framesOf(error)))}`.slice(0, 2 * chars);
}

const asItIs = (text: string): string => text;

/**
 * A text that was cut can end in the first part of a key: its last word is left out. In JSON with no spaces that is its last value. An
 * address with no end is left out from its `://`: a password in it can have any sign, and its mask needs the `@` after it.
 */
function withoutLastWord(cut: string): string {
  const text = cut.replace(/:\/\/[^\s@/]*$/, '');
  let end = text.length;
  while (end > 0 && !/[\s"'`,{}<>]/.test(text[end - 1]!)) end -= 1;
  return `${text.slice(0, end)}[cut]`;
}

/** In one line, with no control character: a text cannot add a line of its own to the log. */
function masked(text: string): string {
  const read = redactUrlSecrets(text.slice(0, MASKED_CHARS));
  return (text.length > MASKED_CHARS ? withoutLastWord(read) : read)
    .replace(/[\w.+-]{1,64}(?:@|%40)(?=[\w-]{1,63}\.[\w.-])/gi, '***@')
    .replace(CONTROL_CHARS, ' ');
}

export interface ReportedError {
  id: string;
  /** What the person reads: the plain text and the id. */
  text: string;
}

/**
 * Logs what happened and gives the text for the person. `text` is Madison's own words, what happened and what to do next: never a part of
 * `error`, except a `PlainError`, whose own message is more exact. `where` names the route or the step, with no key and no email. `mask`: as
 * in `errorForLog`.
 */
export function reportError({
  where,
  error,
  text,
  log = (line) => console.error(line),
  mask,
}: {
  where: string;
  error: unknown;
  text: string;
  log?: (line: string) => void;
  mask?: (text: string) => string;
}): ReportedError {
  const id = newErrorId();
  log(`error ${id} ${where}: ${errorForLog(error, LOG_CHARS, mask)}`);
  return { id, text: `${error instanceof PlainError ? error.message : text} (Error ID: ${id})` };
}
