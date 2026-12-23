import { z } from 'zod';
import { searchTermWindow } from '@madison/core/madison/schedule';
import type { SearchTermRow } from '@madison/core/madison/types';
import type { Source, SourceContext } from './types';

const pageSchema = z.object({
  data: z.array(
    z.object({
      searchTerm: z.string().nullable().optional(),
      status: z.string().nullable().optional(),
      matchType: z.string().nullable().optional(),
      matchSource: z.string().nullable().optional(),
      campaignId: z.coerce.string().nullable().optional(),
      campaignName: z.string().nullable().optional(),
      adGroupId: z.coerce.string().nullable().optional(),
      adGroupName: z.string().nullable().optional(),
      impressions: z.coerce.number().default(0),
      clicks: z.coerce.number().default(0),
      costMicros: z.coerce.number().default(0),
      conversions: z.coerce.number().default(0),
    }),
  ),
  paging: z.object({ nextPageToken: z.string().nullable().optional() }).optional(),
});

const MAX_PAGES = 20;

async function fetchSearchTermRows({
  context,
  fromDate,
  toDate,
}: {
  context: SourceContext;
  fromDate: string;
  toDate: string;
}): Promise<SearchTermRow[]> {
  const { config } = context;
  const rows: SearchTermRow[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await context.client.get(
      '/api/v1/ads/search-terms',
      {
        accountId: config.socialAccountId,
        adAccountId: config.customerId,
        fromDate,
        toDate,
        pageToken,
      },
      pageSchema,
    );
    for (const row of result.data) {
      if (!row.searchTerm) continue;
      rows.push({
        searchTerm: row.searchTerm,
        status: row.status ?? null,
        matchType: row.matchType ?? null,
        matchSource: row.matchSource ?? null,
        campaignId: row.campaignId ?? null,
        campaignName: row.campaignName ?? null,
        adGroupId: row.adGroupId ?? null,
        adGroupName: row.adGroupName ?? null,
        impressions: row.impressions,
        clicks: row.clicks,
        costMicros: row.costMicros,
        conversions: row.conversions,
      });
    }
    pageToken = result.paging?.nextPageToken ?? undefined;
    if (!pageToken) break;
  }
  return rows;
}

export const fetchSearchTerms: Source<'search-terms'> = {
  key: 'search-terms',
  fetch(context) {
    const { config, clock } = context;
    return fetchSearchTermRows({
      context,
      ...searchTermWindow({ today: clock.date, lagDays: config.conversionLagDays, days: config.checks['search-term-waste'].days }),
    });
  },
};
