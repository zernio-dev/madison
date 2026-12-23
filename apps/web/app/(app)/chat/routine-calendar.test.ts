import { describe, expect, it } from 'vitest';
import type { ChatRoutine } from '@madison/core/madison';
import { todayIn, weekOfRuns, weekStart } from './routine-calendar';

const MADRID = 'Europe/Madrid';
const MONDAY = '2026-11-09';

const routine = (id: string, overrides: Partial<ChatRoutine>): ChatRoutine => ({
  id,
  name: id,
  prompt: 'p',
  userEmail: 'a@example.com',
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  kind: 'routine',
  scope: null,
  schedule: null,
  thread: 'new',
  threadSessionId: null,
  enabled: true,
  nextRunAt: null,
  lastRunAt: null,
  lastSessionId: null,
  lastError: null,
  ...overrides,
});

const runsByDay = (routines: ChatRoutine[], timeZone = MADRID) =>
  weekOfRuns({ routines, monday: MONDAY, timeZone }).map((day) => [day.date, day.runs.map((run) => `${run.time} ${run.routine.name}`)]);

describe('weekStart and todayIn', () => {
  it('starts the week on Monday, and reads today in the given zone', () => {
    expect(weekStart('2026-11-12')).toBe(MONDAY);
    expect(weekStart(MONDAY)).toBe(MONDAY);
    expect(weekStart('2026-11-15')).toBe(MONDAY);
    expect(todayIn({ now: new Date('2026-11-09T23:30:00Z'), timeZone: MADRID })).toBe('2026-11-10');
  });
});

describe('weekOfRuns', () => {
  it('lists every run of the week on its day, earliest first across routines', () => {
    const daily = routine('Daily brief', { schedule: { every: 'day', hour: 9, timeZone: MADRID } });
    const weekdays = routine('Pacing', { schedule: { every: 'weekday', hour: 8, minute: 30, timeZone: MADRID } });
    const twiceAWeek = routine('Weekly CPA', { schedule: { every: 'week', weekdays: [1, 3], hour: 10, timeZone: MADRID } });
    expect(runsByDay([daily, weekdays, twiceAWeek])).toEqual([
      ['2026-11-09', ['08:30 Pacing', '09:00 Daily brief', '10:00 Weekly CPA']],
      ['2026-11-10', ['08:30 Pacing', '09:00 Daily brief']],
      ['2026-11-11', ['08:30 Pacing', '09:00 Daily brief', '10:00 Weekly CPA']],
      ['2026-11-12', ['08:30 Pacing', '09:00 Daily brief']],
      ['2026-11-13', ['08:30 Pacing', '09:00 Daily brief']],
      ['2026-11-14', ['09:00 Daily brief']],
      ['2026-11-15', ['09:00 Daily brief']],
    ]);
  });

  it("shows the time and the day in the viewer's zone", () => {
    const late = routine('Late check', { schedule: { every: 'week', weekdays: [1], hour: 2, timeZone: MADRID } });
    expect(runsByDay([late], 'America/New_York').filter(([, runs]) => runs.length > 0)).toEqual([['2026-11-15', ['20:00 Late check']]]);
  });

  it('places a one-off on its day, and leaves out paused, unscheduled and out-of-week routines', () => {
    const followUp = routine('Follow-up', { kind: 'followup', schedule: { at: '2026-11-12T15:00:00.000Z', timeZone: MADRID } });
    const nextWeek = routine('Later', { kind: 'followup', schedule: { at: '2026-11-17T15:00:00.000Z', timeZone: MADRID } });
    const paused = routine('Paused', { enabled: false, schedule: { every: 'day', hour: 9, timeZone: MADRID } });
    const manual = routine('Manual', {});
    expect(runsByDay([followUp, nextWeek, paused, manual]).filter(([, runs]) => runs.length > 0)).toEqual([
      ['2026-11-12', ['16:00 Follow-up']],
    ]);
  });
});
