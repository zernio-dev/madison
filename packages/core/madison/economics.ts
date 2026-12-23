import { shiftDate } from './schedule';
import type { CampaignDayEconomics } from './types';

export function groupByCampaign(rows: CampaignDayEconomics[]): Map<string, CampaignDayEconomics[]> {
  const groups = new Map<string, CampaignDayEconomics[]>();
  for (const row of rows) groups.set(row.campaignId, [...(groups.get(row.campaignId) ?? []), row]);
  return groups;
}

export interface WindowTotals {
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
}

/** Totals of the days in `from`..`to` inclusive; a day with no row counts as zero. */
export function windowTotals(rows: CampaignDayEconomics[], { from, to }: { from: string; to: string }): WindowTotals {
  const totals: WindowTotals = { spend: 0, impressions: 0, clicks: 0, conversions: 0 };
  for (const row of rows) {
    if (row.date < from || row.date > to) continue;
    totals.spend += row.spend;
    totals.impressions += row.impressions;
    totals.clicks += row.clicks;
    totals.conversions += row.conversions;
  }
  return totals;
}

/** CPA of each of the `weeks` windows of `days` before `from`, newest first; a week without conversions has none. */
export function previousWeeklyCpas({
  rows,
  from,
  days,
  weeks,
}: {
  rows: CampaignDayEconomics[];
  from: string;
  days: number;
  weeks: number;
}): number[] {
  const cpas: number[] = [];
  for (let week = 1; week <= weeks; week++) {
    const to = shiftDate(from, -(days * week - days + 1));
    const totals = windowTotals(rows, { from: shiftDate(to, -(days - 1)), to });
    if (totals.conversions > 0) cpas.push(totals.spend / totals.conversions);
  }
  return cpas;
}
