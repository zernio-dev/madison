import { companyConfig } from './company-config';
import type { AccountClock, SweepKind } from './types';

const { timeZone: scheduleTimeZone, hourly, daily, weekly, routines } = companyConfig().schedules;

/** The zone the crons below are read in. */
export const SCHEDULE_TIME_ZONE: string = scheduleTimeZone;

/** When each kind of sweep runs, from `schedules` in the company's madison.yaml; null is `off`. */
export const SWEEP_CRONS: Record<SweepKind, string | null> = { hourly, daily, weekly };

/** Routines run at the minute staff picked, so the scheduler looks for due ones every minute by default; null is `off`. */
export const ROUTINE_CRON: string | null = routines;

export const SWEEP_KINDS: SweepKind[] = ['hourly', 'daily', 'weekly'];

export function sweepKindForCron(cron: string): SweepKind | null {
  return SWEEP_KINDS.find((kind) => SWEEP_CRONS[kind] === cron) ?? null;
}

const WEEKDAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

function accountParts({ now, timeZone }: { now: Date; timeZone: string }): (type: string) => string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(now);
  return (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
}

/** Account-local date, hour and GAQL weekday for `now`. */
export function accountClock({ now, timeZone }: { now: Date; timeZone: string }): AccountClock {
  const part = accountParts({ now, timeZone });
  const date = `${part('year')}-${part('month')}-${part('day')}`;
  return { date, hour: Number(part('hour')) % 24, weekday: weekdayOf(date) };
}

/**
 * `now` in Google's `change_event.change_date_time` shape (account-local `YYYY-MM-DD HH:MM:SS`),
 * so a change-event cursor compares to event times as plain strings.
 */
export function accountDateTime({ now, timeZone }: { now: Date; timeZone: string }): string {
  const part = accountParts({ now, timeZone });
  return `${part('year')}-${part('month')}-${part('day')} ${String(Number(part('hour')) % 24).padStart(2, '0')}:${part('minute')}:${part('second')}`;
}

/** The instant of an account-local `YYYY-MM-DD HH:MM:SS[.ffffff]`, to the millisecond. */
export function accountInstant({ dateTime, timeZone }: { dateTime: string; timeZone: string }): Date {
  const wallClock = Date.parse(`${dateTime.slice(0, 10)}T${dateTime.slice(11, 23)}Z`);
  const offsetAt = (instant: number) =>
    Date.parse(`${accountDateTime({ now: new Date(instant), timeZone }).replace(' ', 'T')}Z`) - Math.floor(instant / 1000) * 1000;
  return new Date(wallClock - offsetAt(wallClock - offsetAt(wallClock)));
}

export function weekdayOf(date: string): string {
  return WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

export function shiftDate(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** The last `days` full days ending yesterday on the account's clock (`today` is the account's date): 9 to 15 Dec for 16 Dec and 7 days. */
export function lastFullDays({ today, days }: { today: string; days: number }): { from: string; to: string } {
  const to = shiftDate(today, -1);
  return { from: shiftDate(to, 1 - days), to };
}

/** The final-data window the daily economics score: D-lag back through `weeks` weeks of same-weekday history plus the scored day. */
export function economicsWindow({ today, lagDays, weeks }: { today: string; lagDays: number; weeks: number }): {
  fromDate: string;
  toDate: string;
  scoredDate: string;
} {
  const scoredDate = shiftDate(today, -lagDays);
  return { fromDate: shiftDate(scoredDate, -weeks * 7), toDate: scoredDate, scoredDate };
}

/**
 * The final-data window the weekly sweep reads search terms and keywords over: `days` days ending on D-lag, which is also the audit's week ending.
 * @lintignore Read by apps/scheduler/, which knip does not scan.
 */
export function searchTermWindow({ today, lagDays, days }: { today: string; lagDays: number; days: number }): {
  fromDate: string;
  toDate: string;
} {
  const toDate = shiftDate(today, -lagDays);
  return { fromDate: shiftDate(toDate, -(days - 1)), toDate };
}
