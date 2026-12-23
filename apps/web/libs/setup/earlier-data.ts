import type { EarlierData } from '@madison/core/madison';

/**
 * The choice about the data of an earlier Madison that `scripts/setup --web` kept. Setup waits in the terminal and asks here every
 * few seconds, with a token of this run only (MADISON_SETUP_TOKEN, which it writes in .env and removes after). The web app never
 * deletes anything: it only keeps the person's answer for setup, which deletes the data with its own code.
 * One process holds the answer: it is in memory, on globalThis, so that every route of the app reads the same one.
 */

/** Setup asks every 2 seconds. With no question for this long it does not wait any more (the terminal was closed, or Ctrl-C). */
export const SETUP_WAITS_MS = 15_000;
/** The length of the token that setup makes: 64 hex characters. Another value opens nothing. */
const TOKEN_LENGTH = 64;

type Choice = NonNullable<EarlierData['choice']>;
type State = { choice: Choice | null; askedAt: number | null };
type Settings = Record<string, string | undefined>;

const KEY = Symbol.for('madison.setup.earlierData');
const holder = globalThis as typeof globalThis & { [KEY]?: State };
const state = (): State => (holder[KEY] ??= { choice: null, askedAt: null });

/** The token of this run of setup, or null when setup kept no earlier data (or the value is not one that setup makes). */
export function setupToken(settings: Settings = process.env): string | null {
  const token = settings.MADISON_SETUP_TOKEN?.trim() ?? '';
  return token.length === TOKEN_LENGTH && /^[0-9a-f]+$/.test(token) ? token : null;
}

/** What the page shows, or null when there is nothing to choose. */
export function earlierData(now = Date.now(), settings: Settings = process.env): EarlierData | null {
  if (!setupToken(settings)) return null;
  const { choice, askedAt } = state();
  return { setupWaits: askedAt !== null && now - askedAt < SETUP_WAITS_MS, choice };
}

/**
 * The person's answer. It is given once: a second, other answer changes nothing. "fresh" counts only while setup waits, because
 * only setup deletes: else the page shows the command that does it.
 */
export function choose(
  choice: Choice,
  now = Date.now(),
  settings: Settings = process.env,
): 'taken' | 'no_question' | 'not_waiting' | 'answered' {
  const current = earlierData(now, settings);
  if (!current) return 'no_question';
  if (current.choice) return current.choice === choice ? 'taken' : 'answered';
  if (choice === 'fresh' && !current.setupWaits) return 'not_waiting';
  state().choice = choice;
  return 'taken';
}

/** Setup's question: the answer, if there is one. Each question counts as "setup waits". */
export function setupAsks(now = Date.now()): Choice | null {
  const current = state();
  current.askedAt = now;
  return current.choice;
}

/**
 * Setup stopped and deletes nothing (Ctrl-C): it does not wait any more, and a "fresh" that it did not carry out is no answer, so
 * the page shows again that the data stays and the command that deletes it. Setup sends this when it took no answer, or when it took
 * "fresh" and stopped before it deleted anything.
 */
export function setupStops(): void {
  const current = state();
  current.askedAt = null;
  if (current.choice === 'fresh') current.choice = null;
}

/** For the tests. */
export function resetEarlierData(): void {
  holder[KEY] = { choice: null, askedAt: null };
}
