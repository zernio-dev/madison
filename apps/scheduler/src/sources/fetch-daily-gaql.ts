import { z } from 'zod';
import { economicsWindow, shiftDate } from '@madison/core/madison/schedule';
import type { AdStrengthRow } from '@madison/core/madison/types';
import { fetchGaqlRows, idSchema } from './gaql';
import type { Source, SourceContext } from './types';

/** The last seven final days, ending on the scored date. */
export function finalWeek(context: SourceContext): { fromDate: string; toDate: string } {
  const { scoredDate } = economicsWindow({
    today: context.clock.date,
    lagDays: context.config.conversionLagDays,
    weeks: context.config.baselineWeeks,
  });
  return { fromDate: shiftDate(scoredDate, -6), toDate: scoredDate };
}

const adStrengthRowSchema = z.object({
  adGroupAd: z.object({
    ad: z.object({ id: idSchema }),
    adStrength: z.string().optional(),
    policySummary: z.object({ approvalStatus: z.string().optional() }).optional(),
  }),
  adGroup: z.object({ id: idSchema, name: z.string().optional() }),
  campaign: z.object({ id: idSchema, name: z.string().optional() }),
});

export const fetchAdStrength: Source<'ad-strength'> = {
  key: 'ad-strength',
  async fetch(context): Promise<AdStrengthRow[]> {
    const query =
      "SELECT ad_group_ad.ad.id, ad_group_ad.ad_strength, ad_group_ad.policy_summary.approval_status, ad_group.id, ad_group.name, campaign.id, campaign.name FROM ad_group_ad WHERE ad_group_ad.status = 'ENABLED' AND campaign.status = 'ENABLED'";
    const rows = await fetchGaqlRows({ context, query, rowSchema: adStrengthRowSchema });
    return rows.map((row) => ({
      adId: row.adGroupAd.ad.id,
      adGroupId: row.adGroup.id,
      adGroupName: row.adGroup.name ?? null,
      campaignId: row.campaign.id,
      campaignName: row.campaign.name ?? null,
      adStrength: row.adGroupAd.adStrength ?? null,
      approvalStatus: row.adGroupAd.policySummary?.approvalStatus ?? null,
    }));
  },
};
