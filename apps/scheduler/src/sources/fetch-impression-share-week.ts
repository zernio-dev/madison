import { z } from 'zod';
import type { ImpressionShareWeekRow } from '@madison/core/madison/types';
import { finalWeek } from './fetch-daily-gaql';
import { fetchGaqlRows, idSchema, numberSchema } from './gaql';
import type { Source } from './types';

const rowSchema = z.object({
  campaign: z.object({ id: idSchema, name: z.string().optional(), advertisingChannelType: z.string().optional() }),
  metrics: z
    .object({
      impressions: numberSchema.default(0),
      costMicros: numberSchema.default(0),
      searchImpressionShare: numberSchema.optional(),
      searchBudgetLostImpressionShare: numberSchema.optional(),
      searchRankLostImpressionShare: numberSchema.optional(),
    })
    .default({ impressions: 0, costMicros: 0 }),
});

/** Every enabled campaign's search impression share over the last final week: one Google op for the account instead of one per campaign. */
export const fetchImpressionShareWeek: Source<'impression-share-week'> = {
  key: 'impression-share-week',
  async fetch(context): Promise<ImpressionShareWeekRow[]> {
    const { fromDate, toDate } = finalWeek(context);
    const query = `SELECT campaign.id, campaign.name, campaign.advertising_channel_type, metrics.impressions, metrics.cost_micros, metrics.search_impression_share, metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share FROM campaign WHERE segments.date BETWEEN '${fromDate}' AND '${toDate}' AND campaign.status = 'ENABLED'`;
    const rows = await fetchGaqlRows({ context, query, rowSchema });
    return rows.map((row) => ({
      campaignId: row.campaign.id,
      campaignName: row.campaign.name ?? null,
      channelType: row.campaign.advertisingChannelType ?? null,
      impressions: row.metrics.impressions,
      spend: row.metrics.costMicros / 1_000_000,
      searchImpressionShare: row.metrics.searchImpressionShare ?? null,
      budgetLostShare: row.metrics.searchBudgetLostImpressionShare ?? null,
      rankLostShare: row.metrics.searchRankLostImpressionShare ?? null,
    }));
  },
};
