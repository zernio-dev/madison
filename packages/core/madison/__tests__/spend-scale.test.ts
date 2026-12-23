import { describe, expect, it } from 'vitest';
import { spendLimitsFor } from '../spend-scale';

const DEFAULTS = {
  currency: 'USD',
  floors: { impressions: 500, clicks: 20, spend: 10 },
  checks: {
    'spend-pace': { open: { high: 1.6 }, minExpectedSpend: 10, minExpectedBudgetShare: 0.05 },
    'term-cpc-outlier': { minSpend: 20, minCpc: 40, ratioToCampaignCpc: 5, criticalSpend: 200 },
    frequency: { max: 3, channelTypes: ['VIDEO'] },
  },
  keywordAudit: { minTermSpend: 5, maxTerms: 400 },
};

describe('spendLimitsFor', () => {
  it('scales only the amounts of spend, never a price, a ratio, a share or a count', () => {
    expect(spendLimitsFor({ defaults: DEFAULTS, defaultDailySpend: 100, dailySpend: 250 })).toEqual({
      floors: { spend: 25 },
      checks: { 'spend-pace': { minExpectedSpend: 25 }, 'term-cpc-outlier': { minSpend: 50, criticalSpend: 500 } },
      keywordAudit: { minTermSpend: 12.5 },
    });
  });

  it('stops shrinking under a daily spend of 10, and rounds to cents', () => {
    const tiny = spendLimitsFor({ defaults: DEFAULTS, defaultDailySpend: 100, dailySpend: 0.5 });
    expect(tiny.floors).toEqual({ spend: 1 });
    expect(spendLimitsFor({ defaults: DEFAULTS, defaultDailySpend: 100, dailySpend: 33.333 }).keywordAudit).toEqual({ minTermSpend: 1.67 });
  });
});
