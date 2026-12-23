import { describe, expect, it } from 'vitest';
import { buildReport } from '../build-report';
import { madisonConfig } from '../config';

describe('buildReport', () => {
  it('names the last day of the final week a daily report covers: the lag days back from today', () => {
    expect(buildReport({ kind: 'daily', today: '2026-10-14', config: madisonConfig() })).toEqual({ kind: 'daily', date: '2026-10-12' });
  });

  it('names the week ending of a weekly report the same way', () => {
    expect(buildReport({ kind: 'weekly', today: '2026-10-19', config: madisonConfig() })).toEqual({
      kind: 'weekly',
      weekEnding: '2026-10-17',
    });
  });
});
