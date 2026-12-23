import { medianAndMad } from './baseline';
import { groupByCampaign, previousWeeklyCpas, windowTotals, type WindowTotals } from './economics';
import { shiftDate } from './schedule';
import {
  MADISON_AD_STRENGTHS,
  type MadisonAdStrength,
  type MadisonAdStrengthCounts,
  type MadisonScorecardWindow,
} from '../db/schema/madison-campaign-scorecards';
import type {
  AdStrengthRow,
  CampaignDayEconomics,
  CampaignEconomics,
  ImpressionShareWeekRow,
  MadisonConfig,
  ScorecardInsert,
} from './types';

const WEEK_DAYS = 7;
const round2 = (value: number) => Math.round(value * 100) / 100;
const round4 = (value: number) => Math.round(value * 10000) / 10000;

const AD_STRENGTH = new Set<string>(MADISON_AD_STRENGTHS);
const isAdStrength = (value: string): value is MadisonAdStrength => AD_STRENGTH.has(value);
const noAdStrength = (): MadisonAdStrengthCounts => ({ EXCELLENT: 0, GOOD: 0, AVERAGE: 0, POOR: 0, UNSPECIFIED: 0 });

function roundedTotals(totals: WindowTotals): WindowTotals {
  return { spend: round2(totals.spend), impressions: totals.impressions, clicks: totals.clicks, conversions: round2(totals.conversions) };
}

function week(rows: CampaignDayEconomics[], to: string): MadisonScorecardWindow {
  const totals = windowTotals(rows, { from: shiftDate(to, 1 - WEEK_DAYS), to });
  return {
    ...roundedTotals(totals),
    cpa: totals.conversions > 0 ? round2(totals.spend / totals.conversions) : null,
    ctr: totals.impressions > 0 ? round4(totals.clicks / totals.impressions) : null,
  };
}

function adStrengthByCampaign(rows: AdStrengthRow[]): Map<string, MadisonAdStrengthCounts> {
  const counts = new Map<string, MadisonAdStrengthCounts>();
  for (const ad of rows) {
    const bucket: MadisonAdStrength = ad.adStrength && isAdStrength(ad.adStrength) ? ad.adStrength : 'UNSPECIFIED';
    const campaign = counts.get(ad.campaignId) ?? noAdStrength();
    campaign[bucket] += 1;
    counts.set(ad.campaignId, campaign);
  }
  return counts;
}

function impressionShareOf(row: ImpressionShareWeekRow | undefined): ScorecardInsert['impressionShare'] {
  if (!row || row.searchImpressionShare === null) return null;
  return {
    share: round4(row.searchImpressionShare),
    lostToBudget: round4(row.budgetLostShare ?? 0),
    lostToRank: round4(row.rankLostShare ?? 0),
    impressions: row.impressions,
    spend: round2(row.spend),
  };
}

const delivering = (totals: WindowTotals) => totals.spend > 0 || totals.impressions > 0;

/**
 * One scorecard per campaign that delivered in the final week ending on `scoredDate`: the day, the last three weeks, CPA against the
 * campaign's target and its previous weekly CPAs, and its share of the account's conversions against its share of the spend.
 * On Meta there is no impression share or ad strength.
 */
export function buildScorecards({
  economics,
  impressionShareWeek,
  adStrength,
  scoredDate,
  recentWindow,
  config,
}: {
  economics: CampaignEconomics;
  impressionShareWeek: ImpressionShareWeekRow[];
  adStrength: AdStrengthRow[];
  scoredDate: string;
  /** The last seven full days ending yesterday, kept on each scorecard for the Monitoring page; none is kept without it. */
  recentWindow?: { from: string; to: string };
  config: MadisonConfig;
}): ScorecardInsert[] {
  const w0From = shiftDate(scoredDate, 1 - WEEK_DAYS);
  const campaigns = [...groupByCampaign(economics.daily)]
    .map(([campaignId, rows]) => ({ campaignId, rows, w0: week(rows, scoredDate) }))
    .filter(({ w0 }) => delivering(w0));
  const account = campaigns.reduce((sum, { w0 }) => ({ spend: sum.spend + w0.spend, conversions: sum.conversions + w0.conversions }), {
    spend: 0,
    conversions: 0,
  });
  const shares = new Map(impressionShareWeek.map((row) => [row.campaignId, row]));
  const strengths = adStrengthByCampaign(adStrength);
  const google = config.platform === 'google';
  return campaigns.map(({ campaignId, rows, w0 }) => {
    const share = shares.get(campaignId);
    const stats = medianAndMad(previousWeeklyCpas({ rows, from: w0From, days: WEEK_DAYS, weeks: config.baselineWeeks }));
    const baseline = stats.n >= config.minBaselineSamples ? { median: round2(stats.median), mad: round2(stats.mad), n: stats.n } : null;
    const conversionShare = account.conversions > 0 ? round4(w0.conversions / account.conversions) : 0;
    const spendShare = account.spend > 0 ? round4(w0.spend / account.spend) : 0;
    return {
      workspaceId: config.workspaceId,
      customerId: config.customerId,
      campaignId,
      date: scoredDate,
      campaignName: rows[rows.length - 1].campaignName ?? share?.campaignName ?? null,
      channelType: share?.channelType ?? null,
      day: roundedTotals(windowTotals(rows, { from: scoredDate, to: scoredDate })),
      windows: {
        w0,
        w1: week(rows, shiftDate(scoredDate, -WEEK_DAYS)),
        w2: week(rows, shiftDate(scoredDate, -2 * WEEK_DAYS)),
        ...(recentWindow ? { recent: { ...roundedTotals(windowTotals(rows, recentWindow)), ...recentWindow } } : {}),
      },
      cpa: {
        baseline,
        vsBaseline: w0.cpa === null || !baseline || baseline.median <= 0 ? null : round2(w0.cpa / baseline.median),
      },
      efficiency: { conversionShare, spendShare, index: spendShare > 0 ? round2(conversionShare / spendShare) : null },
      impressionShare: google ? impressionShareOf(share) : null,
      adStrength: google ? (strengths.get(campaignId) ?? noAdStrength()) : null,
    };
  });
}
