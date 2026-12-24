/**
 * The moment in a limit's message, written once for every reader. A message travels as plain text (a turn's error, a job's reason,
 * the chat history, an email), so the server writes the exact moment with its zone, `2026-12-22 00:00 UTC`: right for anyone,
 * at any time. A browser knows the person's zone and turns that form, and only that form, into their own time. No import: the
 * browser loads this file.
 */

/** `2026-12-22 00:00 UTC`: how a message of the server says a moment, after "at" or "until". */
export const momentText = (at: Date): string => `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const MOMENT = /\b(at|until) (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC(?![\w+-])/g;

/** The latest moment that a text of the server names (`momentText`): a limit starts again then. Null when it names none. */
export function namedMoment(text: string): Date | null {
  const times = [...text.matchAll(MOMENT)].map(([, , day, time]) => Date.parse(`${day}T${time}:00Z`)).filter(Number.isFinite);
  return times.length > 0 ? new Date(Math.max(...times)) : null;
}

/** The calendar day of `at` in the zone, as `2026-12-22`. */
const dayOf = (at: Date, timeZone: string | undefined) => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
};

/** `at 15:00`, `tomorrow at 01:00`, or `on Fri, 1 Jan at 01:00`: with the day when it is not today. In the reader's zone unless one is named. */
export function localMoment(at: Date, now = new Date(), timeZone?: string): string {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  const today = dayOf(now, timeZone);
  if (dayOf(at, timeZone) === today) return `at ${time}`;
  // The calendar day after today's: a day of 23 or 25 hours (summer time) is still one day.
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  if (dayOf(at, timeZone) === tomorrow) return `tomorrow at ${time}`;
  const day = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short' }).format(at);
  return `on ${day} at ${time}`;
}

/** The text with each moment of the server (`momentText`) in the reader's own time. Any other text stays as it is. */
export function withLocalMoments(text: string, now = new Date(), timeZone?: string): string {
  return text.replace(MOMENT, (written, word: string, day: string, time: string) => {
    const at = new Date(`${day}T${time}:00Z`);
    if (Number.isNaN(at.getTime())) return written;
    const local = localMoment(at, now, timeZone);
    return word === 'until' ? `until ${local.replace(/^(?:at|on) /, '')}` : local;
  });
}
