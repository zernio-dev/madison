import { describe, expect, it } from 'vitest';
import { costPerClick, costPerConversion, sumFigures, sumKpis } from '../report-figures';
import type { ScorecardRow } from '../types';

const row = (w0: Record<string, number | undefined>): ScorecardRow =>
  ({ windows: { w0: { spend: 0, clicks: 0, conversions: 0, impressions: 0, cpa: null, ctr: null, ...w0 } } }) as unknown as ScorecardRow;

describe('report figures', () => {
  it('divides spend by clicks and conversions, and has nothing to say without the denominator', () => {
    expect(costPerClick({ spend: 100, clicks: 40 })).toBe(2.5);
    expect(costPerClick({ spend: 100, clicks: 0 })).toBeNull();
    expect(costPerConversion({ spend: 100, conversions: 4 })).toBe(25);
    expect(costPerConversion({ spend: 100, conversions: 0 })).toBeNull();
  });

  it('sums the final-week window of every campaign scored that day', () => {
    const figures = sumFigures({
      rows: [
        row({ spend: 600, impressions: 5000, clicks: 300, conversions: 6 }),
        row({ spend: 400, impressions: 1200, clicks: 100, conversions: 4 }),
      ],
      to: '2026-10-12',
    });

    expect(figures).toEqual({
      from: '2026-10-06',
      to: '2026-10-12',
      spend: 1000,
      impressions: 6200,
      clicks: 400,
      conversions: 10,
      cpc: 2.5,
      cpa: 100,
    });
  });

  it('has no figures without scorecards', () => {
    expect(sumFigures({ rows: [], to: '2026-10-12' })).toBeNull();
  });

  it('sums the last seven full days of every campaign for the same six figures on any platform, under their own dates', () => {
    const recent = (spend: number, impressions: number, clicks: number, conversions: number) =>
      ({
        windows: { recent: { from: '2026-10-06', to: '2026-10-12', spend, impressions, clicks, conversions } },
      }) as unknown as ScorecardRow;
    expect(sumKpis({ rows: [recent(600, 9000, 300, 6), recent(400, 1000, 100, 4)] })).toEqual({
      from: '2026-10-06',
      to: '2026-10-12',
      spend: 1000,
      impressions: 10000,
      clicks: 400,
      cpc: 2.5,
      conversions: 10,
      cpa: 100,
    });
    expect(sumKpis({ rows: [recent(0, 0, 0, 0)] })).toMatchObject({ cpc: null, cpa: null });
    expect(sumKpis({ rows: [] })).toBeNull();
  });

  it('reads a scorecard built before the last seven days were kept as its settled week, labelled with that week', () => {
    const old = {
      date: '2026-10-12',
      windows: { w0: { spend: 100, impressions: 2000, clicks: 50, conversions: 2, cpa: 50, ctr: 0.025 } },
    } as unknown as ScorecardRow;
    expect(sumKpis({ rows: [old] })).toEqual({
      from: '2026-10-06',
      to: '2026-10-12',
      spend: 100,
      impressions: 2000,
      clicks: 50,
      cpc: 2,
      conversions: 2,
      cpa: 50,
    });
  });
});
