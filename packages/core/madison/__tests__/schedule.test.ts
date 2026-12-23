import { describe, expect, it } from 'vitest';
import { accountClock, accountDateTime, accountInstant, economicsWindow, lastFullDays, sweepKindForCron, weekdayOf } from '../schedule';

describe('sweepKindForCron', () => {
  it('maps each configured cron to its kind and nothing else', () => {
    expect(sweepKindForCron('7 * * * *')).toBe('hourly');
    expect(sweepKindForCron('20 6 * * *')).toBe('daily');
    expect(sweepKindForCron('40 6 * * 1')).toBe('weekly');
    expect(sweepKindForCron('manual')).toBeNull();
    expect(sweepKindForCron('* * * * *')).toBeNull();
  });
});

describe('accountClock', () => {
  it('reads date, hour and GAQL weekday in the account time zone', () => {
    expect(accountClock({ now: new Date('2026-10-08T22:30:00Z'), timeZone: 'Europe/Madrid' })).toEqual({
      date: '2026-10-09',
      hour: 0,
      weekday: 'FRIDAY',
    });
    expect(accountClock({ now: new Date('2026-10-08T22:30:00Z'), timeZone: 'UTC' })).toEqual({
      date: '2026-10-08',
      hour: 22,
      weekday: 'THURSDAY',
    });
  });
});

describe('windows', () => {
  it('scores D-lag and reaches back the configured weeks', () => {
    expect(economicsWindow({ today: '2026-10-08', lagDays: 2, weeks: 8 })).toEqual({
      fromDate: '2026-08-11',
      toDate: '2026-10-06',
      scoredDate: '2026-10-06',
    });
    expect(weekdayOf('2026-10-08')).toBe('THURSDAY');
  });
});

describe('change-event cursor', () => {
  it('formats now like Google change_date_time, in the account time zone', () => {
    expect(accountDateTime({ now: new Date('2026-10-08T17:07:56.123Z'), timeZone: 'Europe/Madrid' })).toBe('2026-10-08 19:07:56');
    expect(accountDateTime({ now: new Date('2026-10-08T22:30:05Z'), timeZone: 'Europe/Madrid' })).toBe('2026-10-09 00:30:05');
  });
  it('compares to Google event times as plain strings', () => {
    const cursor = accountDateTime({ now: new Date('2026-10-08T17:07:56Z'), timeZone: 'Europe/Madrid' });
    expect('2026-10-08 19:07:56.000001' > cursor).toBe(true);
    expect('2026-10-08 19:05:03.123456' > cursor).toBe(false);
  });
  it('reads a Google event time as the instant it names in the account time zone, in summer and winter time', () => {
    expect(accountInstant({ dateTime: '2026-10-14 11:40:05.120001', timeZone: 'Europe/Madrid' }).toISOString()).toBe(
      '2026-10-14T09:40:05.120Z',
    );
    expect(accountInstant({ dateTime: '2026-12-01 09:00:00', timeZone: 'Europe/Madrid' }).toISOString()).toBe('2026-12-01T08:00:00.000Z');
    expect(accountInstant({ dateTime: '2026-10-25 03:30:00.25001', timeZone: 'Europe/Madrid' }).toISOString()).toBe(
      '2026-10-25T02:30:00.250Z',
    );
  });

  it('reads the last seven full days ending yesterday, across a month and a year end', () => {
    expect(lastFullDays({ today: '2026-12-16', days: 7 })).toEqual({ from: '2026-12-09', to: '2026-12-15' });
    expect(lastFullDays({ today: '2026-12-01', days: 7 })).toEqual({ from: '2026-11-24', to: '2026-11-30' });
    expect(lastFullDays({ today: '2027-01-03', days: 7 })).toEqual({ from: '2026-12-27', to: '2027-01-02' });
    expect(lastFullDays({ today: '2027-01-01', days: 7 })).toEqual({ from: '2026-12-25', to: '2026-12-31' });
    expect(lastFullDays({ today: '2028-03-01', days: 7 })).toEqual({ from: '2028-02-23', to: '2028-02-29' });
  });

  it('takes the day from the account clock, so a Madrid night is the next Madrid day', () => {
    const { date } = accountClock({ now: new Date('2026-12-15T23:30:00Z'), timeZone: 'Europe/Madrid' });
    expect(lastFullDays({ today: date, days: 7 })).toEqual({ from: '2026-12-09', to: '2026-12-15' });
  });
});
