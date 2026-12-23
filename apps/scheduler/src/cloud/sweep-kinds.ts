import { Cron } from 'croner';
import type { SweepKind } from '@madison/core/madison/types';

export type { SweepKind };

/** The kinds in the order one message runs them: the hourly sweep first, so the daily one reads its fresh state. */
export const SWEEP_KINDS_IN_ORDER = ['hourly', 'daily', 'weekly'] as const satisfies readonly SweepKind[];

const HOUR_MS = 3_600_000;

/** The start of the UTC hour `now` is in. */
export const hourStartOf = (now: Date): Date => new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS);

/** A workspace's `schedules`, as its settings hold them: five-field crons read in `timeZone`, null when off. */
export interface WorkspaceSchedules {
  timeZone: string;
  hourly: string | null;
  daily: string | null;
  weekly: string | null;
}

/**
 * The sweeps whose cron fires in the hour that starts at `hour`, read in the workspace's own time zone. The hours
 * cover time with no gap and no overlap, so each firing of a cron falls in exactly one of them, whatever the zone's
 * offset (a half hour too) and on the days the clocks change. A cron that fires more than once an hour runs once.
 */
export function dueKinds(schedules: WorkspaceSchedules, hour: Date): SweepKind[] {
  const end = hour.getTime() + HOUR_MS;
  return SWEEP_KINDS_IN_ORDER.filter((kind) => {
    const cron = schedules[kind];
    if (!cron) return false;
    // nextRun is strictly after its start, so start a millisecond before the hour to count a firing at its first minute.
    const next = new Cron(cron, { mode: '5-part', timezone: schedules.timeZone }).nextRun(new Date(hour.getTime() - 1));
    return next !== null && next.getTime() < end;
  });
}
