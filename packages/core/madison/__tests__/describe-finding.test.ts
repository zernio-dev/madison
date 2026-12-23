import { describe, expect, it } from 'vitest';
import { describeFinding } from '../feed/describe-finding';
import type { FeedFinding } from '../types';

const finding = (overrides: Partial<FeedFinding>): FeedFinding => ({
  id: 'f1',
  key: 'k',
  checkKey: 'spend-pace',
  lifecycle: 'condition',
  title: 'raw title',
  scope: { campaignId: 'c1', campaignName: 'Bike bags' },
  severity: 'warn',
  state: 'open',
  firstSeenAt: '',
  lastSeenAt: '',
  occurrences: 1,
  snoozedUntil: null,
  resolvedAt: null,
  ackedBy: null,
  evidence: {},
  baseline: null,
  ...overrides,
});
const describe_ = (overrides: Partial<FeedFinding>) => describeFinding({ finding: finding(overrides), currency: 'EUR' });

describe('describeFinding', () => {
  it('spend pace: says faster or slower, with euros and the usual amount', () => {
    const fast = describe_({
      evidence: { hour: 17, spentSoFar: 92.4, baselineSoFar: 50.2, ratio: 1.84, dailyBudget: 80, overBudget: false },
    });
    expect(fast.headline).toBe('Bike bags is spending much faster than usual');
    expect(fast.detail).toBe('€92.40 spent by 18:00, while it usually spends €50.20 by then (1.8x). Daily budget €80.');
    expect(describe_({ evidence: { hour: 9, spentSoFar: 2, baselineSoFar: 20, ratio: 0.1 } }).headline).toContain('much slower');
    expect(describe_({ evidence: { hour: 9, spentSoFar: 200, overBudget: true, ratio: null } }).headline).toBe(
      'Bike bags has already spent twice its daily budget',
    );
  });
  it('click price: names the hour or the day, the price against the usual and a goal change behind it', () => {
    const spike = describe_({
      checkKey: 'cpc-blowout',
      evidence: {
        date: '2026-03-10',
        hour: 9,
        spend: 820,
        clicks: 4,
        cpc: 205,
        usualCpc: 7.9,
        ratio: 25.95,
        dailyBudget: 300,
        goalChangedAt: '2026-03-10T07:30:00.000Z',
      },
      baseline: { median: 7.9, mad: 0, n: 28, label: '' },
    });
    expect(spike.headline).toBe('Bike bags paid €205 a click between 9:00 and 9:59, 26x its usual');
    expect(spike.detail).toBe(
      '€820 on 4 clicks. It usually pays €7.90 a click (last 28 days). Daily budget €300. Its conversion goals changed on Tue 10 Mar.',
    );
    expect(
      describe_({
        checkKey: 'cpc-blowout',
        evidence: { date: '2026-03-10', spend: 140, clicks: 0, cpc: 140, usualCpc: null, ratio: null, dailyBudget: 300 },
      }),
    ).toEqual({ headline: 'Bike bags spent €140 without a click in one hour on Tue 10 Mar', detail: 'Daily budget €300.' });
    expect(
      describe_({
        checkKey: 'cpc-drift',
        evidence: { date: '2026-03-10', spend: 480, clicks: 40, cpc: 12, usualCpc: 5.1, ratio: 2.35, goalChangedAt: null },
      }).headline,
    ).toBe('Bike bags paid €12 a click on Tue 10 Mar, 2.4x its usual');
  });
  it('budget limits: tells budget and ad rank apart by key', () => {
    expect(
      describe_({
        checkKey: 'budget-limited',
        key: 'budget-limited:campaign:c1:budget',
        evidence: { lostToBudget: 31, lostToRank: 5, searchImpressionShare: 52.4 },
      }).headline,
    ).toBe('Bike bags is losing impressions to its budget');
    expect(describe_({ checkKey: 'budget-limited', key: 'budget-limited:campaign:c1:rank', evidence: { lostToRank: 60 } }).headline).toBe(
      'Bike bags is losing impressions to ad rank',
    );
  });
  it('status changes, delivery, tracking, frequency and search terms read as sentences', () => {
    expect(
      describe_({
        checkKey: 'status-flip',
        severity: 'critical',
        evidence: { field: 'primaryStatus', from: 'ELIGIBLE', to: 'NOT_ELIGIBLE', reasons: 'HAS_ADS_DISAPPROVED' },
      }),
    ).toMatchObject({ headline: 'Bike bags: status changed from eligible to not eligible', detail: 'Reasons: has ads disapproved.' });
    expect(
      describe_({
        checkKey: 'status-flip',
        severity: 'critical',
        evidence: {
          field: 'primaryStatus',
          from: 'LIMITED',
          to: 'LIMITED',
          reasons: 'HAS_ADS_DISAPPROVED',
          previousReasons: 'BUDGET_CONSTRAINED',
        },
      }),
    ).toMatchObject({
      headline: 'Bike bags: still limited, with different reasons',
      detail: 'Reasons now: has ads disapproved. Before: budget constrained.',
    });
    expect(describe_({ checkKey: 'zero-delivery', evidence: { hoursWithoutImpressions: 3, expectedImpressions: 300 } }).headline).toBe(
      'Bike bags has had no impressions for 3 hours',
    );
    expect(
      describe_({ checkKey: 'zero-delivery', evidence: { window: 'last_3h', hoursWithoutImpressions: 8, expectedImpressions: 300 } }),
    ).toEqual({
      headline: 'Bike bags has had no impressions for 8 hours',
      detail: 'It usually gets about 300 impressions in the last 3 hours alone.',
    });
    expect(
      describe_({ checkKey: 'zero-delivery', evidence: { window: 'yesterday', hoursWithoutImpressions: null, expectedImpressions: 5200 } }),
    ).toEqual({
      headline: 'Bike bags had no impressions all of yesterday',
      detail: 'It usually gets about 5,200 impressions on that day of the week.',
    });
    expect(describe_({ checkKey: 'conversion-health', evidence: { clicks: 200, days: '2026-10-06, 2026-10-05' } }).detail).toBe(
      '200 clicks and no conversions on Tue 6 Oct and Mon 5 Oct.',
    );
    expect(describe_({ checkKey: 'frequency', evidence: { averageFrequency: 3.6, cap: 3, impressions: 5000 } })).toEqual({
      headline: 'Bike bags shows its ads 3.6 times per person a week',
      detail: 'More than 3 a week is too often. 5,000 impressions in the last 7 complete days.',
    });
    expect(
      describe_({
        checkKey: 'search-term-waste',
        scope: { campaignName: 'Bike bags', term: 'free tool' },
        evidence: { spend: 34.1, clicks: 41, days: 28 },
      }),
    ).toMatchObject({ headline: '"free tool" spent €34.10 with no conversions', detail: '41 clicks in the last 28 days in Bike bags.' });
  });
  it('overpriced search terms: names the priciest and what the campaign pays a click', () => {
    expect(
      describe_({
        checkKey: 'term-cpc-outlier',
        evidence: { terms: 2, spend: 160, topTerms: 'brand login (120.00/click), free sample (40.00/click)', campaignCpc: 3, days: 7 },
      }),
    ).toEqual({
      headline: '2 search terms in Bike bags cost far more per click than the campaign',
      detail: 'brand login (€120 a click), free sample (€40 a click). The campaign pays €3 a click. €160 in the last 7 days.',
    });
  });
  it('wasted spend: counts one term as one, says the days once and shows the listed amounts as money', () => {
    expect(
      describe_({
        checkKey: 'search-term-waste',
        evidence: { terms: 1, spend: 61.5, topTerms: 'free stickers (61.50)', days: 28, truncated: false },
      }),
    ).toEqual({
      headline: 'Bike bags spent €61.50 on 1 search term with no conversions in 28 days',
      detail: 'Biggest: free stickers (€61.50).',
    });
    expect(
      describe_({
        checkKey: 'keyword-waste',
        evidence: { keywords: 3, spend: 1240, topKeywords: 'road bike (800.00), bike rental (440.00)', days: 28 },
      }),
    ).toEqual({
      headline: 'Bike bags spent €1,240 on 3 keywords with no conversions in 28 days',
      detail: 'Biggest: road bike (€800), bike rental (€440).',
    });
  });
  it('blocked keywords: says which negative blocks each keyword in words', () => {
    const blocked = describe_({
      checkKey: 'negative-conflict',
      evidence: { keywords: 2, topKeywords: 'bike stand <- "stand" (broad, campaign); folding bike', conversions: 0, days: 28 },
    });
    expect(blocked.detail).toBe('"bike stand" is blocked by the campaign negative "stand" (broad); "folding bike".');
  });
  it('says the totals are a minimum when the rule matched more than it recorded', () => {
    const waste = describe_({
      checkKey: 'keyword-waste',
      evidence: { keywords: 200, spend: 9000, topKeywords: 'road bike (800.00)', days: 28, truncated: true },
    });
    expect(waste.headline).toBe('Bike bags spent at least €9,000 on 200 keywords with no conversions in 28 days');
    expect(waste.detail).toBe('Biggest: road bike (€800). The rule matched more than it recorded, so these totals are a minimum.');
    for (const checkKey of ['search-term-waste', 'negative-conflict', 'term-cpc-outlier'] as const) {
      const evidence = { terms: 200, keywords: 200, spend: 9000, topTerms: 'a (1.00)', topKeywords: 'a', days: 28, truncated: true };
      const described = describe_({ checkKey, evidence });
      expect(described.detail).toContain('these totals are a minimum');
      expect(described.headline.toLowerCase()).toContain('at least');
    }
  });
});
