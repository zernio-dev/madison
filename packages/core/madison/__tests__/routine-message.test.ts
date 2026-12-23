import { sitesOfRun } from '@madison/chat-tools';
import { describe, expect, it } from 'vitest';
import { buildRoutineMessage, isScheduledCheck, nextRunAt, resolveRoutineDates } from '../chat/routine-message';

const MADRID = 'Europe/Madrid';
const range = (preset: Parameters<typeof resolveRoutineDates>[0], now: string, timeZone = MADRID) => {
  const { from, to } = resolveRoutineDates(preset, { now: new Date(now), timeZone });
  return [from, to];
};

describe('resolveRoutineDates', () => {
  // Thursday 29 Oct 2026, 10:00 in Madrid.
  const NOW = '2026-10-29T09:00:00Z';
  it('resolves every preset against the day in the routine zone', () => {
    expect(range({ preset: 'yesterday' }, NOW)).toEqual(['2026-10-28', '2026-10-28']);
    expect(range({ preset: 'last_7_days' }, NOW)).toEqual(['2026-10-22', '2026-10-28']);
    expect(range({ preset: 'last_14_days' }, NOW)).toEqual(['2026-10-15', '2026-10-28']);
    expect(range({ preset: 'last_30_days' }, NOW)).toEqual(['2026-09-29', '2026-10-28']);
    expect(range({ preset: 'last_week' }, NOW)).toEqual(['2026-10-19', '2026-10-25']);
    expect(range({ preset: 'month_to_date' }, NOW)).toEqual(['2026-10-01', '2026-10-28']);
    expect(range({ preset: 'last_month' }, NOW)).toEqual(['2026-09-01', '2026-09-30']);
  });
  it('reads month to date on the 1st as the whole of the month before, and last week from a Monday as the week just gone', () => {
    expect(range({ preset: 'month_to_date' }, '2026-11-01T10:00:00Z')).toEqual(['2026-10-01', '2026-10-31']);
    expect(range({ preset: 'last_week' }, '2026-11-02T10:00:00Z')).toEqual(['2026-10-26', '2026-11-01']);
    expect(range({ preset: 'last_month' }, '2026-01-15T10:00:00Z')).toEqual(['2025-12-01', '2025-12-31']);
  });
  it('takes yesterday in the routine zone, not in UTC', () => {
    // 23:30 UTC on 29 Oct is already 30 Oct in Madrid.
    expect(range({ preset: 'yesterday' }, '2026-10-29T23:30:00Z')).toEqual(['2026-10-29', '2026-10-29']);
    expect(range({ preset: 'yesterday' }, '2026-10-29T23:30:00Z', 'UTC')).toEqual(['2026-10-28', '2026-10-28']);
  });
  it('keeps a fixed range as it is and labels a preset with what it resolved to', () => {
    expect(resolveRoutineDates({ from: '2026-10-01', to: '2026-10-15' }, { now: new Date(NOW), timeZone: MADRID }).label).toBe(
      '2026-10-01 → 2026-10-15',
    );
    expect(resolveRoutineDates({ preset: 'last_7_days' }, { now: new Date(NOW), timeZone: MADRID }).label).toBe(
      'last 7 days = 2026-10-22 → 2026-10-28 (Europe/Madrid)',
    );
  });
});

describe('nextRunAt', () => {
  const daily = { every: 'day' as const, hour: 8, timeZone: MADRID };
  it('runs a daily routine later today, or tomorrow once the hour has passed', () => {
    expect(nextRunAt(daily, new Date('2026-10-29T05:00:00Z'))?.toISOString()).toBe('2026-10-29T07:00:00.000Z');
    expect(nextRunAt(daily, new Date('2026-10-29T07:00:00Z'))?.toISOString()).toBe('2026-10-30T07:00:00.000Z');
  });
  it('skips the weekend for a weekday routine', () => {
    // Friday 30 Oct after 08:00 Madrid: next is Monday 2 Nov, an hour later in UTC once winter time starts.
    expect(nextRunAt({ ...daily, every: 'weekday' }, new Date('2026-10-30T09:00:00Z'))?.toISOString()).toBe('2026-11-02T07:00:00.000Z');
  });
  it('runs at its minute, on each of its days', () => {
    const twice = { every: 'week' as const, weekdays: [1, 2], hour: 9, minute: 30, timeZone: MADRID };
    // Thursday 29 Oct: next is Monday 2 Nov at 09:30 Madrid, winter time.
    expect(nextRunAt(twice, new Date('2026-10-29T09:00:00Z'))?.toISOString()).toBe('2026-11-02T08:30:00.000Z');
    expect(nextRunAt(twice, new Date('2026-11-02T08:30:00Z'))?.toISOString()).toBe('2026-11-03T08:30:00.000Z');
    expect(nextRunAt(twice, new Date('2026-11-03T08:30:00Z'))?.toISOString()).toBe('2026-11-09T08:30:00.000Z');
  });
  it('runs a weekly routine on the one weekday it was saved with', () => {
    expect(nextRunAt({ every: 'week', weekday: 1, hour: 9, timeZone: MADRID }, new Date('2026-10-29T09:00:00Z'))?.toISOString()).toBe(
      '2026-11-02T08:00:00.000Z',
    );
  });
  it('keeps the local hour across the end of summer time in Madrid', () => {
    // Summer time ends on Sunday 25 Oct 2026: 08:00 is 06:00 UTC before and 07:00 UTC after.
    expect(nextRunAt(daily, new Date('2026-10-24T07:00:00Z'))?.toISOString()).toBe('2026-10-25T07:00:00.000Z');
    expect(nextRunAt(daily, new Date('2026-10-24T05:00:00Z'))?.toISOString()).toBe('2026-10-24T06:00:00.000Z');
  });
  it('runs a one-off once, at its instant', () => {
    const once = { at: '2026-11-03T08:00:00.000Z', timeZone: MADRID };
    expect(nextRunAt(once, new Date('2026-11-01T00:00:00Z'))?.toISOString()).toBe('2026-11-03T08:00:00.000Z');
    expect(nextRunAt(once, new Date('2026-11-03T08:00:00Z'))).toBeNull();
  });
});

describe('buildRoutineMessage', () => {
  const NOW = new Date('2026-10-30T07:07:00Z');
  const routine = { prompt: 'Report CPA by campaign', scope: null, schedule: null, kind: 'routine' as const };
  it('sends the prompt as it is when there is no scope and staff are watching', () => {
    expect(buildRoutineMessage({ routine, now: NOW, unattended: false })).toBe('Report CPA by campaign');
  });
  it('puts the scope above the prompt with the dates resolved, and asks an unattended run not to ask', () => {
    const scoped = {
      ...routine,
      scope: {
        accounts: ['1234567890', 'act_1234567890'],
        campaigns: [{ customerId: 'act_1234567890', campaignId: '1202', name: 'Leads FR' }],
        dates: { preset: 'last_7_days' as const },
      },
      schedule: { every: 'day' as const, hour: 8, timeZone: MADRID },
    };
    expect(buildRoutineMessage({ routine: scoped, now: NOW, unattended: true })).toBe(
      [
        'Routine scope',
        '- Accounts: Google 1234567890; Meta act_1234567890',
        '- Campaigns: "Leads FR" (Meta 1202)',
        '- Dates: last 7 days = 2026-10-23 → 2026-10-29 (Europe/Madrid)',
        '',
        'Report CPA by campaign',
        '',
        'Nobody is watching this run: do not ask questions, state any assumption you make, and finish with a short summary.',
        'Sites whose pages this run may open: none. If you need a page of another site, leave it out, and say in the summary which one. Staff add a site with its whole address (https://…) in the text of the routine.',
      ].join('\n'),
    );
  });
  it('names the sites that an unattended run may open: those of the prompt and the company website, not those of a campaign name', () => {
    const scope = { campaigns: [{ customerId: 'act_1234567890', campaignId: '1', name: 'Shoes https://other.example' }] };
    const read = { ...routine, prompt: 'Compare with acme.example', scope };
    const text = buildRoutineMessage({ routine: read, now: NOW, unattended: true, website: 'https://www.example.com/' });
    expect(sitesOfRun(text)).toEqual(['example.com', 'acme.example']);
    // A run that a person starts is watched: it has no list, and opens any public page.
    expect(sitesOfRun(buildRoutineMessage({ routine: read, now: NOW, unattended: false }))).toBeNull();
  });
  it('numbers a check posted into its thread and asks for a comparison with the earlier ones', () => {
    const text = buildRoutineMessage({ routine, now: NOW, unattended: true, check: 3 });
    expect(text.split('\n')[0]).toBe('⏱ Scheduled check 3, Fri 30 Oct');
    expect(text).toContain('Compare with your earlier checks in this conversation and say what changed since the last one.');
    expect(isScheduledCheck(text)).toBe(true);
    expect(isScheduledCheck(buildRoutineMessage({ routine: { ...routine, kind: 'followup' }, now: NOW, unattended: true, check: 1 }))).toBe(
      true,
    );
    expect(isScheduledCheck('Report CPA by campaign')).toBe(false);
    expect(isScheduledCheck('Follow-up, did the bid change land?')).toBe(false);
    expect(isScheduledCheck('Scheduled check 2, Fri 30 Oct')).toBe(false);
  });
  it('runs with other dates for one run only', () => {
    expect(buildRoutineMessage({ routine, now: NOW, unattended: false, dates: { from: '2026-09-01', to: '2026-09-30' } })).toBe(
      'Routine scope\n- Dates: 2026-09-01 → 2026-09-30\n\nReport CPA by campaign',
    );
  });
});
