import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ findSweep: vi.fn(), listScorecardsForDate: vi.fn() }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ fake: true }) }));
vi.mock('../repositories/sweeps.repository', () => ({ findSweep: h.findSweep }));
vi.mock('../repositories/scorecards.repository', () => ({ listScorecardsForDate: h.listScorecardsForDate }));

import { readReportCampaigns } from '../feed/read-report-campaigns';

const CUSTOMER = '1234567890';
const week = (overrides: Record<string, unknown> = {}) => ({
  spend: 700,
  impressions: 7000,
  clicks: 350,
  conversions: 7,
  cpa: 100,
  ctr: 0.05,
  ...overrides,
});
const scorecard = (overrides: Record<string, unknown> = {}) => ({
  campaignId: 'c1',
  date: '2026-10-06',
  campaignName: 'Bike bags',
  channelType: 'SEARCH',
  windows: { w0: week(), w1: week({ spend: 500, conversions: 10, cpa: 50 }), w2: week() },
  cpa: { baseline: null, vsBaseline: null },
  efficiency: { conversionShare: 0.5, spendShare: 0.4, index: 1.25 },
  impressionShare: { share: 0.62, lostToBudget: 0.18, lostToRank: 0.2, impressions: 1000, spend: 100 },
  adStrength: { EXCELLENT: 0, GOOD: 1, AVERAGE: 0, POOR: 2, UNSPECIFIED: 0 },
  ...overrides,
});

beforeEach(() => {
  vi.resetAllMocks();
});

describe('readReportCampaigns', () => {
  it("reads the scorecards scored on a daily report's date, biggest spender first, with cost per click", async () => {
    h.findSweep.mockResolvedValue({ id: 's1', report: { kind: 'daily', date: '2026-10-06' } });
    h.listScorecardsForDate.mockResolvedValue([
      scorecard({
        campaignId: 'c2',
        campaignName: 'Generic',
        windows: {
          w0: week({ spend: 100, conversions: 0, cpa: null, ctr: null }),
          w1: week({ spend: 0, conversions: 0, cpa: null }),
          w2: week(),
        },
        impressionShare: null,
      }),
      scorecard(),
    ]);
    const result = await readReportCampaigns({ workspaceId: 'zernio', sweepId: 's1' });

    expect(h.findSweep).toHaveBeenCalledWith({ fake: true }, { workspaceId: 'zernio', sweepId: 's1', customerId: CUSTOMER });
    expect(h.listScorecardsForDate).toHaveBeenCalledWith(
      { fake: true },
      { workspaceId: 'zernio', customerId: CUSTOMER, date: '2026-10-06' },
    );
    expect(result?.date).toBe('2026-10-06');
    expect(result?.rows.map((row) => row.campaignId)).toEqual(['c1', 'c2']);
    expect(result?.rows[0]).toEqual({
      campaignId: 'c1',
      campaignName: 'Bike bags',
      channelType: 'SEARCH',
      spend: 700,
      clicks: 350,
      conversions: 7,
      cpc: 2,
      cpa: 100,
      impressionShare: { share: 0.62, lostToBudget: 0.18, lostToRank: 0.2 },
    });
    expect(result?.rows[1]).toMatchObject({ impressionShare: null, cpa: null });
  });

  it("uses the week ending of a weekly report, and says nothing for a report that is not the customer's or has no numbers", async () => {
    h.findSweep.mockResolvedValue({ id: 's2', report: { kind: 'weekly', weekEnding: '2026-10-03' } });
    h.listScorecardsForDate.mockResolvedValue([]);
    expect(await readReportCampaigns({ workspaceId: 'zernio', sweepId: 's2' })).toEqual({ date: '2026-10-03', rows: [] });
    expect(h.listScorecardsForDate).toHaveBeenCalledWith(
      { fake: true },
      { workspaceId: 'zernio', customerId: CUSTOMER, date: '2026-10-03' },
    );
    h.findSweep.mockResolvedValue(null);
    expect(await readReportCampaigns({ workspaceId: 'zernio', sweepId: 'other' })).toBeNull();
    h.findSweep.mockResolvedValue({ id: 's3', report: null });
    expect(await readReportCampaigns({ workspaceId: 'zernio', sweepId: 's3' })).toBeNull();
  });
});
