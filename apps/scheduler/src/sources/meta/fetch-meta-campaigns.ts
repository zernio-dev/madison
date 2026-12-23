import { z } from 'zod';
import type { CampaignObjects, CampaignSnapshot } from '@madison/core/madison/types';
import type { Source, SourceContext } from '../types';

const budgetFields = {
  dailyBudget: z.coerce.number().nullable().optional(),
  lifetimeBudget: z.coerce.number().nullable().optional(),
  bidStrategy: z.string().nullable().optional(),
};

const campaignsSchema = z.object({
  campaigns: z.array(
    z.object({
      platformCampaignId: z.coerce.string(),
      campaignName: z.string().nullable().optional(),
      platformCampaignStatus: z.string().nullable().optional(),
      configuredStatus: z.string().nullable().optional(),
      ...budgetFields,
    }),
  ),
});

const adSetsSchema = z.object({
  adSets: z.array(
    z.object({
      platformAdSetId: z.coerce.string(),
      platformCampaignId: z.coerce.string(),
      platformAdSetStatus: z.string().nullable().optional(),
      configuredStatus: z.string().nullable().optional(),
      ...budgetFields,
    }),
  ),
});
export type MetaAdSet = z.infer<typeof adSetsSchema>['adSets'][number];

/** Meta's configured status in Google's words, so spend-pace and zero-delivery read an `ENABLED` campaign the same way. */
const STATUS: Record<string, string> = { ACTIVE: 'ENABLED', PAUSED: 'PAUSED', DELETED: 'REMOVED', ARCHIVED: 'REMOVED' };

const micros = (amount: number | null | undefined) => (amount === null || amount === undefined ? null : Math.round(amount * 1_000_000));
const isActive = (status: string | null | undefined) => status === 'ACTIVE';

/** The Meta ad account's ad sets, with their campaign: where an ABO campaign keeps its budget. */
export async function fetchMetaAdSets(context: SourceContext): Promise<MetaAdSet[]> {
  const { config } = context;
  const result = await context.client.get(
    '/api/v1/ads/accounts/live',
    { accountId: config.socialAccountId, adAccountId: config.customerId, level: 'adSet' },
    adSetsSchema,
  );
  return result.adSets;
}

/**
 * Every campaign of the Meta ad account as a snapshot: `status` is the configured one (ACTIVE reads ENABLED), `primaryStatus` Meta's
 * effective status (WITH_ISSUES, DISAPPROVED, ...), the budget the daily one in micros. A campaign with its budget on the ad sets (ABO)
 * gets the sum of its active ad sets' daily budgets, read only when there is such a campaign.
 */
export const fetchMetaCampaigns: Source<'campaigns'> = {
  key: 'campaigns',
  async fetch(context): Promise<CampaignObjects> {
    const { config } = context;
    const { campaigns } = await context.client.get(
      '/api/v1/ads/accounts/live',
      { accountId: config.socialAccountId, adAccountId: config.customerId, level: 'campaign' },
      campaignsSchema,
    );
    const abo = campaigns.some(
      (campaign) => isActive(campaign.configuredStatus) && campaign.dailyBudget == null && campaign.lifetimeBudget == null,
    );
    const adSets = abo ? await fetchMetaAdSets(context) : [];
    const adSetBudget = (campaignId: string) => {
      const budgets = adSets.filter(
        (adSet) => adSet.platformCampaignId === campaignId && isActive(adSet.configuredStatus) && adSet.dailyBudget != null,
      );
      return budgets.length ? budgets.reduce((total, adSet) => total + (adSet.dailyBudget ?? 0), 0) : null;
    };
    const snapshots: CampaignSnapshot[] = campaigns.map((campaign) => ({
      id: campaign.platformCampaignId,
      name: campaign.campaignName ?? '',
      status: STATUS[campaign.configuredStatus ?? ''] ?? campaign.configuredStatus ?? 'UNKNOWN',
      servingStatus: null,
      primaryStatus: campaign.platformCampaignStatus ?? null,
      primaryStatusReasons: [],
      budgetMicros: micros(campaign.dailyBudget ?? (campaign.lifetimeBudget == null ? adSetBudget(campaign.platformCampaignId) : null)),
      budgetId: null,
      biddingStrategyType: campaign.bidStrategy ?? null,
      channelType: null,
    }));
    return { campaigns: snapshots, timeZone: null };
  },
};
