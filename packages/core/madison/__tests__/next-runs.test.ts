import { expect, it } from 'vitest';

import { nextRunsOf } from '../setup/next-runs';

const NOW = new Date('2026-12-21T10:30:00Z');

it("reads the next runs in the settings' own time zone, and none for a kind that is off", () => {
  expect(nextRunsOf({ timeZone: 'America/New_York', hourly: '7 * * * *', daily: '20 6 * * *', weekly: null }, NOW)).toEqual({
    hourly: '2026-12-21T11:07:00.000Z',
    daily: '2026-12-21T11:20:00.000Z',
    weekly: null,
    timeZone: 'America/New_York',
  });
});

it('follows the crons of each workspace: another zone gives other times', () => {
  const madrid = nextRunsOf({ timeZone: 'Europe/Madrid', hourly: null, daily: '20 6 * * *', weekly: '0 7 * * 1' }, NOW);
  expect(madrid).toEqual({
    hourly: null,
    daily: '2026-12-22T05:20:00.000Z',
    weekly: '2026-12-28T06:00:00.000Z',
    timeZone: 'Europe/Madrid',
  });
});

it('in the cloud, gives the start of the UTC hour that holds the firing, after the hour that was sent already', () => {
  const schedules = { timeZone: 'Europe/Madrid', hourly: '7 * * * *', daily: '20 6 * * *', weekly: null };
  // 10:03 UTC: the 10:00 dispatch went out; the next hourly sweep is the one of 11:00, not 10:07.
  expect(nextRunsOf(schedules, new Date('2026-12-21T10:03:00Z'), { hourly: true })).toEqual({
    hourly: '2026-12-21T11:00:00.000Z',
    daily: '2026-12-22T05:00:00.000Z',
    weekly: null,
    timeZone: 'Europe/Madrid',
  });
  // A half-hour zone: 06:20 in Kolkata is 00:50 UTC, sent at 00:00 UTC.
  expect(nextRunsOf({ ...schedules, timeZone: 'Asia/Kolkata' }, new Date('2026-12-21T10:03:00Z'), { hourly: true }).daily).toBe(
    '2026-12-22T00:00:00.000Z',
  );
});
