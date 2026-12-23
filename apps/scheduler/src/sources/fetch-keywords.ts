import { z } from 'zod';
import { searchTermWindow } from '@madison/core/madison/schedule';
import type { KeywordRow } from '@madison/core/madison/types';
import { fetchGaqlRows, idSchema, numberSchema } from './gaql';
import type { Source } from './types';

const rowSchema = z.object({
  campaign: z.object({ id: idSchema, name: z.string().nullable().optional() }),
  adGroup: z.object({ id: idSchema, name: z.string().nullable().optional() }),
  adGroupCriterion: z.object({
    criterionId: idSchema,
    status: z.string().nullable().optional(),
    keyword: z.object({ text: z.string(), matchType: z.string().nullable().optional() }),
    qualityInfo: z.object({ qualityScore: numberSchema.nullable().optional() }).nullable().optional(),
  }),
  metrics: z
    .object({
      impressions: numberSchema.default(0),
      clicks: numberSchema.default(0),
      costMicros: numberSchema.default(0),
      conversions: numberSchema.default(0),
    })
    .optional(),
});

/** The keywords of the live ad groups with their metrics over the search-term window; `metrics.*` is not selectable on `ad_group_criterion`, so `keyword_view` it is. */
export const fetchKeywords: Source<'keywords'> = {
  key: 'keywords',
  async fetch(context): Promise<KeywordRow[]> {
    const { config, clock } = context;
    const { fromDate, toDate } = searchTermWindow({
      today: clock.date,
      lagDays: config.conversionLagDays,
      days: config.checks['search-term-waste'].days,
    });
    const query = `SELECT campaign.id, campaign.name, ad_group.id, ad_group.name, ad_group_criterion.criterion_id, ad_group_criterion.status, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.quality_info.quality_score, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions FROM keyword_view WHERE segments.date BETWEEN '${fromDate}' AND '${toDate}' AND campaign.status = 'ENABLED' AND ad_group.status = 'ENABLED' AND ad_group_criterion.status = 'ENABLED' AND ad_group_criterion.negative = FALSE`;
    const rows = await fetchGaqlRows({ context, query, rowSchema });
    return rows.map(({ campaign, adGroup, adGroupCriterion, metrics }) => ({
      criterionId: adGroupCriterion.criterionId,
      text: adGroupCriterion.keyword.text,
      matchType: adGroupCriterion.keyword.matchType ?? null,
      status: adGroupCriterion.status ?? null,
      qualityScore: adGroupCriterion.qualityInfo?.qualityScore ?? null,
      campaignId: campaign.id,
      campaignName: campaign.name ?? null,
      adGroupId: adGroup.id,
      adGroupName: adGroup.name ?? null,
      impressions: metrics?.impressions ?? 0,
      clicks: metrics?.clicks ?? 0,
      costMicros: metrics?.costMicros ?? 0,
      conversions: metrics?.conversions ?? 0,
    }));
  },
};
