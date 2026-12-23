import { Cron } from 'croner';

import { activeCompanyConfig } from '../active-workspace';
import type { CompanyConfig } from '../company-schema';
import { cloudMode } from '../install-mode';
import { SCHEDULE_TIME_ZONE, SWEEP_CRONS } from '../schedule';
import type { NextRuns } from './contract';

const HOUR_MS = 3_600_000;

/**
 * When each sweep runs next, from the crons of these company settings: one install's madison.yaml, or one workspace's settings in
 * the cloud, where each workspace has its own (`activeCompanyConfig().schedules`, as the cloud scheduler reads them). An off kind
 * (null) has no next run.
 *
 * `hourly` dispatch (the cloud): the scheduler wakes at the start of each UTC hour and sends every sweep whose cron fires in that
 * hour (`dueKinds`, apps/scheduler/src/cloud), so a sweep runs at the start of the hour that holds its firing, and the hour that
 * has started was sent already. Without it (one install), a sweep runs at its cron's minute.
 */
export function nextRunsOf(
  schedules: Omit<CompanyConfig['schedules'], 'routines'>,
  now: Date,
  { hourly = false }: { hourly?: boolean } = {},
): NextRuns {
  const at = (cron: string | null): string | null => {
    if (cron === null) return null;
    const timer = new Cron(cron, { mode: '5-part', timezone: schedules.timeZone });
    if (!hourly) return timer.nextRun(now)?.toISOString() ?? null;
    const nextHour = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS + HOUR_MS;
    // nextRun is strictly after its start: a millisecond before the hour counts a firing at its first minute.
    const firing = timer.nextRun(new Date(nextHour - 1));
    return firing ? new Date(Math.floor(firing.getTime() / HOUR_MS) * HOUR_MS).toISOString() : null;
  };
  return { hourly: at(schedules.hourly), daily: at(schedules.daily), weekly: at(schedules.weekly), timeZone: schedules.timeZone };
}

/**
 * The next runs as the scheduler of this Madison has them, for every page that says them. In the cloud: the settings of the workspace
 * of the request. On one install: the schedules of the start, because its scheduler reads them once (a change needs a restart).
 */
export const nextRunsNow = (now: Date): NextRuns =>
  cloudMode()
    ? nextRunsOf(activeCompanyConfig().schedules, now, { hourly: true })
    : nextRunsOf({ timeZone: SCHEDULE_TIME_ZONE, ...SWEEP_CRONS }, now);
