import { describe, expect, it } from 'vitest';
import { dayOfCheck, planSecondCheck, secondCheckStands } from '../second-check';

const at = (iso: string) => new Date(iso);
const plan = (now: string, of: string, timeZone = 'UTC') => planSecondCheck({ now: at(now), of: at(of), timeZone, why: 'answer 503' });

describe('the second try of a daily check', () => {
  it('goes three hours later, in a whole hour', () => {
    expect(plan('2026-12-24T06:36:15Z', '2026-12-24T06:00:00Z')).toEqual({
      hour: '2026-12-24T09:00:00.000Z',
      of: '2026-12-24T06:00:00.000Z',
      why: 'answer 503',
    });
  });

  it('goes two hours later when three pass midnight of the ad account, and else not at all', () => {
    expect(plan('2026-12-24T21:40:00Z', '2026-12-24T21:00:00Z')?.hour).toBe('2026-12-24T23:00:00.000Z');
    expect(plan('2026-12-24T22:10:00Z', '2026-12-24T22:00:00Z')).toBeNull();
    // 21:40 in Madrid.
    expect(plan('2026-12-24T20:40:00Z', '2026-12-24T20:00:00Z', 'Europe/Madrid')?.hour).toBe('2026-12-24T22:00:00.000Z');
    expect(plan('2026-12-24T20:40:00Z', '2026-12-24T20:00:00Z', 'Asia/Kolkata')?.hour).toBe('2026-12-24T23:00:00.000Z');
  });

  it('is of the day of the first check, also when that one waited past midnight', () => {
    expect(plan('2026-12-25T00:10:00Z', '2026-12-24T20:00:00Z')).toBeNull();
    // 00:20 in Kolkata is in an hour of UTC that begins on the day before there.
    expect(dayOfCheck(at('2026-12-24T18:00:00Z'), 'Asia/Kolkata')).toBe('2026-12-25');
  });

  it('stands until the day is over', () => {
    const note = { of: '2026-12-24T06:00:00.000Z' };
    const stands = (now: string, timeZone = 'UTC') => secondCheckStands(note, { now: at(now), timeZone });
    expect([stands('2026-12-24T23:59:00Z'), stands('2026-12-25T00:00:00Z')]).toEqual([true, false]);
    expect([stands('2026-12-24T22:59:00Z', 'Europe/Madrid'), stands('2026-12-24T23:00:00Z', 'Europe/Madrid')]).toEqual([true, false]);
  });
});
