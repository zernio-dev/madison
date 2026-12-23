import type { CampaignDayEconomics, CampaignEconomics, CampaignInventoryRow } from '@madison/core/madison/types';
import { economicsRange } from '../fetch-campaign-inventory';
import type { Source, SourceContext } from '../types';
import { fetchInsights, leadsOf } from './insights';

/** Meta's daily rows per campaign: spend, clicks and the account's conversions (`leadsOf`). */
async function fetchDailyEconomics(
  context: SourceContext,
  { fromDate, toDate }: { fromDate: string; toDate: string },
): Promise<CampaignEconomics> {
  const { rows, partial } = await fetchInsights({
    context,
    fields: ['spend', 'impressions', 'clicks', 'actions'],
    fromDate,
    toDate,
    daily: true,
  });
  const daily = rows.map((row): CampaignDayEconomics => ({
    campaignId: row.campaign_id,
    campaignName: row.campaign_name ?? null,
    date: row.date_start,
    spend: row.spend,
    impressions: row.impressions,
    clicks: row.clicks,
    conversions: leadsOf(row, context.config),
  }));
  return partial ? { daily, partial } : { daily };
}

/** The daily economics over the same window as Google's, in one paged read: Meta has no per-campaign call to pace. */
export const fetchMetaCampaignEconomics: Source<'campaign-economics'> = {
  key: 'campaign-economics',
  fetch: (context): Promise<CampaignEconomics> => fetchDailyEconomics(context, economicsRange(context)),
};

/** The campaigns that delivered in the economics window, read off the economics this sweep just took. */
export const fetchMetaCampaignInventory: Source<'campaign-inventory'> = {
  key: 'campaign-inventory',
  async fetch(context, soFar): Promise<CampaignInventoryRow[]> {
    const { daily } = soFar['campaign-economics'] ?? (await fetchDailyEconomics(context, economicsRange(context)));
    const byCampaign = new Map<string, CampaignInventoryRow>();
    for (const day of daily) {
      const row = byCampaign.get(day.campaignId) ?? {
        platformCampaignId: day.campaignId,
        name: day.campaignName,
        status: 'unknown',
        channelType: null,
        spendInWindow: 0,
      };
      row.spendInWindow += day.spend;
      byCampaign.set(day.campaignId, row);
    }
    return [...byCampaign.values()].filter((row) => row.spendInWindow > 0);
  },
};
