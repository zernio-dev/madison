import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZodType } from 'zod';
import { madisonConfig } from '@madison/core/madison/config';
import { accountClock } from '@madison/core/madison/schedule';
import { fetchKeywords } from './fetch-keywords';
import type { SourceContext } from './types';

const NOW = new Date('2026-10-12T06:40:00Z');
const queries: string[] = [];
const rowsByResource: Record<string, unknown[]> = {};
const get = async <T>(_path: string, params: Record<string, string | undefined>, schema: ZodType<T>): Promise<T> => {
  const query = params.query ?? '';
  queries.push(query);
  return schema.parse({ data: rowsByResource[/FROM (\w+)/.exec(query)?.[1] ?? ''] ?? [], paging: {} });
};
const context: SourceContext = {
  kind: 'weekly',
  client: { get },
  config: { ...madisonConfig(), timeZone: 'UTC' },
  now: NOW,
  clock: accountClock({ now: NOW, timeZone: 'UTC' }),
  logger: { info: vi.fn(), warn: vi.fn() },
  sleep: async () => {},
  changeEventCursor: null,
  readOwnRuleIds: async () => ({}),
  unfollowedRuleIds: new Set(),
};

beforeEach(() => {
  queries.length = 0;
  for (const key of Object.keys(rowsByResource)) delete rowsByResource[key];
});

describe('fetchKeywords', () => {
  it('reads the enabled keywords of the live ad groups over the search-term window, coercing the int64 metrics', async () => {
    rowsByResource.keyword_view = [
      {
        campaign: { id: '111', name: 'Generic' },
        adGroup: { id: '222', name: 'City bikes' },
        adGroupCriterion: {
          criterionId: '333',
          status: 'ENABLED',
          keyword: { text: 'city bike', matchType: 'PHRASE' },
          qualityInfo: { qualityScore: 7 },
        },
        metrics: { impressions: '500', clicks: '40', costMicros: '120000000', conversions: 3 },
      },
      {
        campaign: { id: '111', name: 'Generic' },
        adGroup: { id: '222', name: 'City bikes' },
        adGroupCriterion: { criterionId: '444', keyword: { text: 'road bike' } },
      },
    ];
    expect(await fetchKeywords.fetch(context, {})).toEqual([
      {
        criterionId: '333',
        text: 'city bike',
        matchType: 'PHRASE',
        status: 'ENABLED',
        qualityScore: 7,
        campaignId: '111',
        campaignName: 'Generic',
        adGroupId: '222',
        adGroupName: 'City bikes',
        impressions: 500,
        clicks: 40,
        costMicros: 120_000_000,
        conversions: 3,
      },
      {
        criterionId: '444',
        text: 'road bike',
        matchType: null,
        status: null,
        qualityScore: null,
        campaignId: '111',
        campaignName: 'Generic',
        adGroupId: '222',
        adGroupName: 'City bikes',
        impressions: 0,
        clicks: 0,
        costMicros: 0,
        conversions: 0,
      },
    ]);
    expect(queries[0]).toContain("segments.date BETWEEN '2026-09-13' AND '2026-10-10'");
    expect(queries[0]).toContain("ad_group_criterion.status = 'ENABLED' AND ad_group_criterion.negative = FALSE");
  });
});
