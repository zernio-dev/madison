import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatFollowupDraftSchema, chatRoutineDraftSchema } from '../chat/routine-draft';
import { ROUTINE_ISSUES } from '../chat/routine-issues';

const base = { name: 'Weekly CPA', prompt: 'Report CPA' };
const issues = (input: unknown) => {
  const parsed = chatRoutineDraftSchema.safeParse(input);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-30T10:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('chatRoutineDraftSchema', () => {
  it('saves a bare routine as before: no scope, no schedule, a new chat each run', () => {
    expect(chatRoutineDraftSchema.parse(base)).toEqual({ ...base, scope: null, schedule: null, thread: 'new', enabled: true });
  });
  it('takes campaigns only from the chosen accounts, and only accounts Madison watches', () => {
    const campaign = { customerId: 'act_1234567890', campaignId: '1', name: 'Leads FR' };
    expect(issues({ ...base, scope: { accounts: ['1234567890'], campaigns: [campaign] } })).toEqual([
      ROUTINE_ISSUES.campaignOutsideAccounts,
    ]);
    expect(issues({ ...base, scope: { campaigns: [campaign] } })).toEqual([]);
    expect(issues({ ...base, scope: { accounts: ['123'] } })).toEqual([ROUTINE_ISSUES.unknownAccount]);
  });
  it('refuses a fixed range that is backwards, ends in the future or spans over a year', () => {
    expect(issues({ ...base, scope: { dates: { from: '2026-10-10', to: '2026-10-01' } } })).toEqual([ROUTINE_ISSUES.rangeReversed]);
    expect(issues({ ...base, scope: { dates: { from: '2026-10-01', to: '2026-11-05' } } })).toEqual([ROUTINE_ISSUES.rangeInFuture]);
    expect(issues({ ...base, scope: { dates: { from: '2025-01-01', to: '2026-10-01' } } })).toEqual([ROUTINE_ISSUES.rangeTooLong]);
    expect(issues({ ...base, scope: { dates: { from: '2026-10-01', to: '2026-10-30' } } })).toEqual([]);
  });
  it('refuses days the calendar does not have', () => {
    expect(issues({ ...base, scope: { dates: { from: '2025-13-01', to: '2026-10-01' } } })).toEqual([ROUTINE_ISSUES.noSuchDay]);
    expect(issues({ ...base, scope: { dates: { from: '2026-02-30', to: '2026-10-01' } } })).toEqual([ROUTINE_ISSUES.noSuchDay]);
  });
  it('counts both ends of a range, so 365 days pass and 366 do not', () => {
    expect(issues({ ...base, scope: { dates: { from: '2025-10-01', to: '2026-09-30' } } })).toEqual([]);
    expect(issues({ ...base, scope: { dates: { from: '2025-09-30', to: '2026-09-30' } } })).toEqual([ROUTINE_ISSUES.rangeTooLong]);
  });
  it('wants a weekday exactly when the routine runs weekly, and a zone that exists', () => {
    const schedule = { every: 'week', hour: 8, timeZone: 'Europe/Madrid' };
    expect(issues({ ...base, schedule })).toEqual([ROUTINE_ISSUES.weekdayWithoutWeek]);
    expect(issues({ ...base, schedule: { ...schedule, weekday: 1 } })).toEqual([]);
    expect(issues({ ...base, schedule: { ...schedule, weekdays: [1, 2], minute: 30 } })).toEqual([]);
    expect(issues({ ...base, schedule: { ...schedule, every: 'day', weekdays: [1] } })).toEqual([ROUTINE_ISSUES.weekdayWithoutWeek]);
    expect(issues({ ...base, schedule: { ...schedule, every: 'day', weekday: 1 } })).toEqual([ROUTINE_ISSUES.weekdayWithoutWeek]);
    expect(issues({ ...base, schedule: { every: 'day', hour: 8, timeZone: 'Mars/Olympus' } })).toEqual([ROUTINE_ISSUES.unknownTimeZone]);
  });
  it('keeps one-off schedules for follow-ups', () => {
    expect(issues({ ...base, schedule: { at: '2026-11-03T08:00:00Z', timeZone: 'Europe/Madrid' } })).not.toEqual([]);
    expect(chatFollowupDraftSchema.safeParse({ at: '2026-11-03T08:00:00Z', timeZone: 'Europe/Madrid' }).success).toBe(true);
    expect(chatFollowupDraftSchema.safeParse({ at: '2026-10-30T09:00:00Z', timeZone: 'Europe/Madrid' }).success).toBe(false);
  });
});
