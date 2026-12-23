import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZodType } from 'zod';
import { madisonConfig } from '@madison/core/madison/config';
import { accountClock } from '@madison/core/madison/schedule';
import { fetchNegatives } from './fetch-negatives';
import type { SourceContext } from './types';

const NOW = new Date('2026-10-08T17:07:56Z');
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
  config: madisonConfig(),
  now: NOW,
  clock: accountClock({ now: NOW, timeZone: madisonConfig().timeZone }),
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

describe('fetchNegatives', () => {
  it('reads campaign, ad group and every shared list negative in three queries, however many lists the account has', async () => {
    rowsByResource.campaign_criterion = [{ campaign: { id: 111 }, campaignCriterion: { keyword: { text: 'jobs', matchType: 'PHRASE' } } }];
    rowsByResource.ad_group_criterion = [
      { campaign: { id: 111 }, adGroup: { id: 222 }, adGroupCriterion: { keyword: { text: 'bike repair', matchType: 'EXACT' } } },
    ];
    rowsByResource.shared_criterion = [
      { sharedSet: { id: '7' }, sharedCriterion: { keyword: { text: 'free bike', matchType: 'EXACT' } } },
      { sharedSet: { id: '9' }, sharedCriterion: { keyword: { text: 'free', matchType: 'PHRASE' } } },
    ];

    expect(await fetchNegatives.fetch(context, {})).toEqual([
      { text: 'jobs', matchType: 'PHRASE', campaignId: '111', adGroupId: null },
      { text: 'bike repair', matchType: 'EXACT', campaignId: '111', adGroupId: '222' },
      { text: 'free bike', matchType: 'EXACT', campaignId: null, adGroupId: null },
      { text: 'free', matchType: 'PHRASE', campaignId: null, adGroupId: null },
    ]);
    expect(queries).toHaveLength(3);
    expect(queries[1]).toContain('ad_group_criterion.negative = TRUE');
    expect(queries[2]).toContain("shared_set.type = 'NEGATIVE_KEYWORDS'");
  });
});
