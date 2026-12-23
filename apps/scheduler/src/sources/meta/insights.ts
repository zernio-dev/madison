import { z } from 'zod';
import { META_LEAD_TIERS, sumLeads } from '@madison/core/ads/meta-leads';
import type { MadisonConfig } from '@madison/core/madison/config';
import type { SourceContext } from '../types';

/** Meta answers every metric as a string: `"3.42"`. */
const metaNumber = z.coerce.number().catch(0).default(0);

const actionSchema = z.object({ action_type: z.string(), value: metaNumber });

const insightRowSchema = z.object({
  campaign_id: z.coerce.string(),
  campaign_name: z.string().nullable().optional(),
  spend: metaNumber,
  impressions: metaNumber,
  clicks: metaNumber,
  actions: z.array(actionSchema).nullable().optional(),
  date_start: z.string(),
  date_stop: z.string().optional(),
  hourly_stats_aggregated_by_advertiser_time_zone: z.string().optional(),
});
export type InsightRow = z.infer<typeof insightRowSchema>;

const pageSchema = z.object({
  data: z.array(insightRowSchema),
  paging: z.object({ after: z.string().nullable().optional() }).nullable().optional(),
});

const PAGE_SIZE = 500;
/** 28 days of hourly rows for a handful of campaigns is a few pages; past this the account has grown and the log says so. */
const MAX_PAGES = 20;
const HOURLY_BREAKDOWN = 'hourly_stats_aggregated_by_advertiser_time_zone';

/** Campaign-level insights of the Meta ad account over `fromDate`..`toDate`, every page. `partial`: there were more than one read takes. */
export async function fetchInsights({
  context,
  fields,
  fromDate,
  toDate,
  daily = false,
  hourly = false,
}: {
  context: SourceContext;
  fields: string[];
  fromDate: string;
  toDate: string;
  daily?: boolean;
  hourly?: boolean;
}): Promise<{ rows: InsightRow[]; partial: boolean }> {
  const { config } = context;
  const rows: InsightRow[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await context.client.get(
      '/api/v1/ads/insights',
      {
        accountId: config.socialAccountId,
        adAccountId: config.customerId,
        objectId: config.customerId,
        level: 'campaign',
        fields: ['campaign_id', 'campaign_name', ...fields].join(','),
        fromDate,
        toDate,
        timeIncrement: daily || hourly ? '1' : undefined,
        breakdowns: hourly ? HOURLY_BREAKDOWN : undefined,
        limit: String(PAGE_SIZE),
        after,
      },
      pageSchema,
    );
    rows.push(...result.data);
    after = result.paging?.after ?? undefined;
    if (!after) return { rows, partial: false };
  }
  context.logger.warn('Meta insights have more pages than one source reads', { pages: MAX_PAGES, read: rows.length, fromDate, toDate });
  return { rows, partial: true };
}

/** The account's conversions in a row: its `leadActions`, else Meta's standard leads, each counted once across Meta's duplicate keys. */
export function leadsOf(row: Pick<InsightRow, 'actions'>, { leadActions }: Pick<MadisonConfig, 'leadActions'>): number {
  const actions = Object.fromEntries((row.actions ?? []).map((action) => [action.action_type, action.value]));
  return sumLeads(actions, leadActions ?? META_LEAD_TIERS);
}
