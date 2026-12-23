import { z } from 'zod';
import type { NegativeKeyword } from '@madison/core/madison/types';
import {
  AD_GROUP_NEGATIVES_QUERY,
  CAMPAIGN_NEGATIVES_QUERY,
  SHARED_LIST_NEGATIVES_QUERY,
} from '@madison/core/ads/google/negative-keyword-queries';
import { fetchGaqlRows, idSchema } from './gaql';
import type { Source } from './types';

const keywordSchema = z.object({ text: z.string(), matchType: z.string().optional() });
const campaignNegativeRowSchema = z.object({
  campaign: z.object({ id: idSchema }),
  campaignCriterion: z.object({ keyword: keywordSchema }),
});
const adGroupNegativeRowSchema = z.object({
  campaign: z.object({ id: idSchema }),
  adGroup: z.object({ id: idSchema }),
  adGroupCriterion: z.object({ keyword: keywordSchema }),
});
const sharedNegativeRowSchema = z.object({ sharedCriterion: z.object({ keyword: keywordSchema }) });

/** Campaign and ad-group negative keywords plus every shared negative keyword list of the account. */
export const fetchNegatives: Source<'negatives'> = {
  key: 'negatives',
  async fetch(context): Promise<NegativeKeyword[]> {
    const campaignRows = await fetchGaqlRows({ context, query: CAMPAIGN_NEGATIVES_QUERY, rowSchema: campaignNegativeRowSchema });
    const adGroupRows = await fetchGaqlRows({ context, query: AD_GROUP_NEGATIVES_QUERY, rowSchema: adGroupNegativeRowSchema });
    const sharedRows = await fetchGaqlRows({ context, query: SHARED_LIST_NEGATIVES_QUERY, rowSchema: sharedNegativeRowSchema });
    return [
      ...campaignRows.map(({ campaign, campaignCriterion: { keyword } }) => ({
        text: keyword.text,
        matchType: keyword.matchType ?? null,
        campaignId: campaign.id,
        adGroupId: null,
      })),
      ...adGroupRows.map(({ campaign, adGroup, adGroupCriterion: { keyword } }) => ({
        text: keyword.text,
        matchType: keyword.matchType ?? null,
        campaignId: campaign.id,
        adGroupId: adGroup.id,
      })),
      ...sharedRows.map(({ sharedCriterion: { keyword } }) => ({
        text: keyword.text,
        matchType: keyword.matchType ?? null,
        campaignId: null,
        adGroupId: null,
      })),
    ];
  },
};
