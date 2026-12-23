import { shiftDate } from './schedule';
import type { ReportCampaignRow, ReportFigures, ReportKpis, ScorecardRow, SweepReport } from './types';

const WEEK_DAYS = 7;
const round2 = (value: number) => Math.round(value * 100) / 100;

export const costPerClick = ({ spend, clicks }: { spend: number; clicks: number }): number | null =>
  clicks > 0 ? round2(spend / clicks) : null;

export const costPerConversion = ({ spend, conversions }: { spend: number; conversions: number }): number | null =>
  conversions > 0 ? round2(spend / conversions) : null;

/** The account's final week ending on `to`: the sum of the final-week windows of every campaign scored that day. Null when none was scored. */
export function sumFigures({ rows, to }: { rows: ScorecardRow[]; to: string }): ReportFigures | null {
  if (rows.length === 0) return null;
  const totals = { spend: 0, impressions: 0, clicks: 0, conversions: 0 };
  for (const {
    windows: { w0 },
  } of rows) {
    totals.spend += w0.spend;
    totals.impressions += w0.impressions;
    totals.clicks += w0.clicks;
    totals.conversions += w0.conversions;
  }
  const spend = round2(totals.spend);
  const conversions = round2(totals.conversions);
  return {
    from: shiftDate(to, 1 - WEEK_DAYS),
    to,
    spend,
    impressions: totals.impressions,
    clicks: totals.clicks,
    conversions,
    cpc: costPerClick({ spend, clicks: totals.clicks }),
    cpa: costPerConversion({ spend, conversions }),
  };
}

/**
 * The account's last seven full days for the Monitoring page: the sum of the `recent` windows of the campaigns scored that day.
 * A scorecard built before `recent` existed gives its settled week instead, under its own dates, so the label always names the days summed.
 */
export function sumKpis({ rows }: { rows: ScorecardRow[] }): ReportKpis | null {
  if (rows.length === 0) return null;
  const windows = rows.map((row) => row.windows.recent ?? { ...row.windows.w0, from: shiftDate(row.date, 1 - WEEK_DAYS), to: row.date });
  const [{ from, to }] = windows;
  const totals = { spend: 0, impressions: 0, clicks: 0, conversions: 0 };
  for (const window of windows) {
    totals.spend += window.spend;
    totals.impressions += window.impressions;
    totals.clicks += window.clicks;
    totals.conversions += window.conversions;
  }
  const spend = round2(totals.spend);
  const conversions = round2(totals.conversions);
  return {
    from,
    to,
    spend,
    impressions: totals.impressions,
    clicks: totals.clicks,
    cpc: costPerClick({ spend, clicks: totals.clicks }),
    conversions,
    cpa: costPerConversion({ spend, conversions }),
  };
}

export function toReportCampaignRow(row: ScorecardRow): ReportCampaignRow {
  const { spend, clicks, conversions } = row.windows.w0;
  return {
    campaignId: row.campaignId,
    campaignName: row.campaignName,
    channelType: row.channelType,
    spend,
    clicks,
    conversions,
    cpc: costPerClick({ spend, clicks }),
    cpa: costPerConversion({ spend, conversions }),
    impressionShare: row.impressionShare && {
      share: row.impressionShare.share,
      lostToBudget: row.impressionShare.lostToBudget,
      lostToRank: row.impressionShare.lostToRank,
    },
  };
}

export const reportDateOf = (report: SweepReport) => (report.kind === 'daily' ? report.date : report.weekEnding);
