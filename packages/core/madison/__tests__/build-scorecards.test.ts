import { describe, expect, it } from 'vitest';
import { buildScorecards } from '../build-scorecards';
import { madisonConfig, madisonAccount } from '../config';
import { shiftDate } from '../schedule';
import type { AdStrengthRow, CampaignDayEconomics } from '../types';
import { economics, impressionShareWeek } from './fixtures';

const SCORED = '2026-10-06';
const day = (date: string, overrides: Partial<CampaignDayEconomics> = {}): CampaignDayEconomics => ({
  campaignId: 'c1',
  campaignName: 'Brand',
  date,
  spend: 100,
  impressions: 1000,
  clicks: 50,
  conversions: 5,
  ...overrides,
});
/** `days` daily rows ending on `to`, oldest first. */
const dailyRows = ({ days, to, overrides = {} }: { days: number; to: string; overrides?: Partial<CampaignDayEconomics> }) =>
  Array.from({ length: days }, (_, index) => day(shiftDate(to, index - days + 1), overrides));
const ad = (overrides: Partial<AdStrengthRow>): AdStrengthRow => ({
  adId: 'a',
  adGroupId: 'g',
  adGroupName: null,
  campaignId: 'c1',
  campaignName: 'Brand',
  adStrength: 'GOOD',
  approvalStatus: null,
  ...overrides,
});

const build = (daily: CampaignDayEconomics[], extra: Partial<Parameters<typeof buildScorecards>[0]> = {}) =>
  buildScorecards({
    economics: economics(daily),
    impressionShareWeek: [],
    adStrength: [],
    scoredDate: SCORED,
    config: madisonConfig(),
    ...extra,
  });

describe('buildScorecards', () => {
  it('scores the day, the last three weeks, the CPA against the target and the previous weeks, for the account', () => {
    const history = dailyRows({ days: 56, to: shiftDate(SCORED, -7) });
    const thisWeek = dailyRows({ days: 7, to: SCORED, overrides: { spend: 140, conversions: 1 } });
    const [card] = build([...history, ...thisWeek], {
      impressionShareWeek: [
        impressionShareWeek({ searchImpressionShare: 0.4, budgetLostShare: 0.3, rankLostShare: 0.1, impressions: 7000, spend: 980 }),
      ],
      adStrength: [
        ad({}),
        ad({ adId: 'b', adStrength: 'POOR' }),
        ad({ adId: 'c', adStrength: null }),
        ad({ adId: 'd', adStrength: 'PENDING' }),
      ],
    });
    expect(card).toEqual({
      workspaceId: 'zernio',
      customerId: madisonConfig().customerId,
      campaignId: 'c1',
      date: SCORED,
      campaignName: 'Brand',
      channelType: 'SEARCH',
      day: { spend: 140, impressions: 1000, clicks: 50, conversions: 1 },
      windows: {
        w0: { spend: 980, impressions: 7000, clicks: 350, conversions: 7, cpa: 140, ctr: 0.05 },
        w1: { spend: 700, impressions: 7000, clicks: 350, conversions: 35, cpa: 20, ctr: 0.05 },
        w2: { spend: 700, impressions: 7000, clicks: 350, conversions: 35, cpa: 20, ctr: 0.05 },
      },
      cpa: { baseline: { median: 20, mad: 0, n: 8 }, vsBaseline: 7 },
      efficiency: { conversionShare: 1, spendShare: 1, index: 1 },
      impressionShare: { share: 0.4, lostToBudget: 0.3, lostToRank: 0.1, impressions: 7000, spend: 980 },
      adStrength: { EXCELLENT: 0, GOOD: 1, AVERAGE: 0, POOR: 1, UNSPECIFIED: 2 },
    });
  });

  it('shares the account between the campaigns that delivered this week and leaves out the ones that did not', () => {
    const cards = build([
      ...dailyRows({ days: 7, to: SCORED, overrides: { spend: 300, conversions: 3 } }),
      ...dailyRows({ days: 7, to: SCORED, overrides: { campaignId: 'c2', campaignName: 'Generic', spend: 100, conversions: 3 } }),
      ...dailyRows({ days: 7, to: shiftDate(SCORED, -7), overrides: { campaignId: 'c3', campaignName: 'Paused' } }),
      ...dailyRows({
        days: 7,
        to: SCORED,
        overrides: { campaignId: 'c3', campaignName: 'Paused', spend: 0, impressions: 0, clicks: 0, conversions: 0 },
      }),
    ]);
    expect(cards.map((card) => card.campaignId)).toEqual(['c1', 'c2']);
    expect(cards[0].efficiency).toEqual({ conversionShare: 0.5, spendShare: 0.75, index: 0.67 });
    expect(cards[1].efficiency).toEqual({ conversionShare: 0.5, spendShare: 0.25, index: 2 });
  });

  it('counts the spend of a week without conversions and leaves the CPA out, with no baseline from too little history', () => {
    const [card] = build(dailyRows({ days: 10, to: SCORED, overrides: { conversions: 0 } }));
    expect(card.windows.w0.cpa).toBeNull();
    expect(card.cpa).toEqual({ baseline: null, vsBaseline: null });
    expect(card.windows.w0).toMatchObject({ spend: 700, conversions: 0 });
    expect(card.efficiency).toEqual({ conversionShare: 0, spendShare: 1, index: 0 });
    expect(card.windows.w1).toEqual({ spend: 300, impressions: 3000, clicks: 150, conversions: 0, cpa: null, ctr: 0.05 });
  });

  it('keeps the impression share only where Google reported one, and names the campaign from it when economics do not', () => {
    const [named, unnamed] = build(
      [...dailyRows({ days: 7, to: SCORED }), ...dailyRows({ days: 7, to: SCORED, overrides: { campaignId: 'c2', campaignName: null } })],
      {
        impressionShareWeek: [
          impressionShareWeek({ searchImpressionShare: null }),
          impressionShareWeek({ campaignId: 'c2', campaignName: 'Video', channelType: 'VIDEO', searchImpressionShare: null }),
        ],
      },
    );
    expect(named.impressionShare).toBeNull();
    expect(unnamed).toMatchObject({
      campaignName: 'Video',
      channelType: 'VIDEO',
      impressionShare: null,
      adStrength: { GOOD: 0, UNSPECIFIED: 0 },
    });
  });
});

describe('buildScorecards on Meta', () => {
  it('keys the card by the Meta ad account, scores the CPL against the target and leaves impression share and ad strength empty', () => {
    const meta = madisonAccount('act_1234567890');
    const [card] = build(dailyRows({ days: 63, to: SCORED, overrides: { spend: 150, conversions: 5 } }), {
      config: meta,
      adStrength: [ad({})],
    });
    expect(card).toMatchObject({
      customerId: 'act_1234567890',
      channelType: null,
      impressionShare: null,
      adStrength: null,
      windows: { w0: { spend: 1050, conversions: 35, cpa: 30 } },
      cpa: { vsBaseline: 1 },
    });
  });

  it('keeps the last seven full days ending yesterday beside the settled week, and none without a window', () => {
    const settled = { spend: 10, impressions: 100, clicks: 5, conversions: 1 };
    const daily = [
      ...dailyRows({ days: 56, to: shiftDate(SCORED, -7) }),
      ...dailyRows({ days: 7, to: SCORED, overrides: settled }),
      day('2026-10-07', { ...settled, spend: 30 }),
      day('2026-10-08', { ...settled, spend: 30 }),
    ];
    const [card] = build(daily, { recentWindow: { from: '2026-10-02', to: '2026-10-08' } });
    expect(card.windows.recent).toEqual({ from: '2026-10-02', to: '2026-10-08', spend: 110, impressions: 700, clicks: 35, conversions: 7 });
    expect(card.windows.w0.spend).toBe(70);
    expect(build(daily)[0].windows).not.toHaveProperty('recent');
  });
});
