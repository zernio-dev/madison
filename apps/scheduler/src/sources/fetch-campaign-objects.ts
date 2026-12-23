import { z } from 'zod';
import type { CampaignObjects, CampaignSnapshot } from '@madison/core/madison/types';
import { fetchGaqlRows, idSchema, numberSchema } from './gaql';
import type { Source } from './types';

const CAMPAIGN_QUERY =
  "SELECT campaign.id, campaign.name, campaign.status, campaign.serving_status, campaign.primary_status, campaign.primary_status_reasons, campaign.bidding_strategy_type, campaign.advertising_channel_type, campaign_budget.id, campaign_budget.amount_micros, customer.time_zone FROM campaign WHERE campaign.status != 'REMOVED'";

const rowSchema = z.object({
  campaign: z.object({
    id: idSchema,
    name: z.string().default(''),
    status: z.string().default('UNKNOWN'),
    servingStatus: z.string().optional(),
    primaryStatus: z.string().optional(),
    primaryStatusReasons: z.array(z.string()).optional(),
    biddingStrategyType: z.string().optional(),
    advertisingChannelType: z.string().optional(),
  }),
  campaignBudget: z.object({ id: idSchema.optional(), amountMicros: numberSchema.optional() }).optional(),
  customer: z.object({ timeZone: z.string().optional() }).optional(),
});

export const fetchCampaignObjects: Source<'campaigns'> = {
  key: 'campaigns',
  async fetch(context): Promise<CampaignObjects> {
    const rows = await fetchGaqlRows({ context, query: CAMPAIGN_QUERY, rowSchema });
    const campaigns: CampaignSnapshot[] = rows.map((row) => ({
      id: row.campaign.id,
      name: row.campaign.name,
      status: row.campaign.status,
      servingStatus: row.campaign.servingStatus ?? null,
      primaryStatus: row.campaign.primaryStatus ?? null,
      primaryStatusReasons: row.campaign.primaryStatusReasons ?? [],
      budgetMicros: row.campaignBudget?.amountMicros ?? null,
      budgetId: row.campaignBudget?.id ?? null,
      biddingStrategyType: row.campaign.biddingStrategyType ?? null,
      channelType: row.campaign.advertisingChannelType ?? null,
    }));
    return { campaigns, timeZone: rows.find((row) => row.customer?.timeZone)?.customer?.timeZone ?? null };
  },
};
