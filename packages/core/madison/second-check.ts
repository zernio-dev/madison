import { accountClock } from './schedule';

// The second try of a daily check that read nothing. The first check notes it in its own row, and the hourly cron sends it: so it waits in no
// queue, and a new version of the scheduler in between changes nothing.

/** What a daily check notes when it read nothing for a reason that can pass. */
export interface SecondCheck {
  /** The start of the UTC hour that the second try goes in. A cron that missed this hour sends it in the next one. */
  hour: string;
  /** The hour of the first check: the second one is of the same day. */
  of: string;
  /** Why the first one read nothing, in Madison's words: for the log. */
  why: string;
}

const HOUR_MS = 3_600_000;
/** How many hours later it goes: the first of these that is still on the day of the check. */
const HOURS_LATER = [3, 2];

/** The day that a planned daily check is of: the day of the last moment of its hour, in the zone of the ad account. */
export const dayOfCheck = (hour: Date, timeZone: string): string =>
  accountClock({ now: new Date(hour.getTime() + HOUR_MS - 1), timeZone }).date;

/** The note of a check of the hour `of` that ran at `now`; null when the day is over too soon. */
export function planSecondCheck({ now, of, timeZone, why }: { now: Date; of: Date; timeZone: string; why: string }): SecondCheck | null {
  const day = dayOfCheck(of, timeZone);
  const thisHour = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  const hour = HOURS_LATER.map((hours) => new Date(thisHour + hours * HOUR_MS)).find(
    (later) => accountClock({ now: later, timeZone }).date === day,
  );
  return hour ? { hour: hour.toISOString(), of: of.toISOString(), why } : null;
}

/** True until the day of the check is over: the next day has a daily check of its own. */
export const secondCheckStands = ({ of }: Pick<SecondCheck, 'of'>, { now, timeZone }: { now: Date; timeZone: string }): boolean =>
  accountClock({ now, timeZone }).date === dayOfCheck(new Date(of), timeZone);
