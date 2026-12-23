import { describe, expect, it } from 'vitest';

import { lowTimeText, timeText } from '../agent-time';

const HOURS = 3600;

describe('the agent time in words', () => {
  it('says hours and whole minutes', () => {
    expect([0, 59, 60, 1500, 3600, 5100, 7200, -5].map(timeText)).toEqual([
      '0 minutes',
      '0 minutes',
      '1 minute',
      '25 minutes',
      '1 hour',
      '1 hour 25 minutes',
      '2 hours',
      '0 minutes',
    ]);
  });

  it('says little time from 30 minutes on, or from a quarter of a short day on', () => {
    const left = (minutes: number, hours = 2) => lowTimeText(minutes * 60, hours * HOURS);
    expect([31, 30, 28, 12, 9, 1, 0].map((minutes) => left(minutes))).toEqual([
      null,
      '30 minutes',
      '30 minutes',
      '10 minutes',
      '9 minutes',
      '1 minute',
      '1 minute',
    ]);
    expect([left(30, 1), left(15, 1), left(31, 24), left(30, 24)]).toEqual([null, '15 minutes', null, '30 minutes']);
  });
});
