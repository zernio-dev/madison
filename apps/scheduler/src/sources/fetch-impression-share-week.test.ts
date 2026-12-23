import { beforeEach, describe, expect, it, vi } from 'vitest';
import { madisonConfig } from '@madison/core/madison/config';
import { accountClock } from '@madison/core/madison/schedule';
import { fetchImpressionShareWeek } from './fetch-impression-share-week';
import type { SourceContext } from './types';

const NOW = new Date('2026-10-08T06:20:00Z');
const get = vi.fn();
const context: SourceContext = {
  kind: 'daily',
  client: { get },
  config: madisonConfig(),
  now: NOW,
  clock: accountClock({ now: NOW, timeZone: 'UTC' }),
  logger: { info: vi.fn(), warn: vi.fn() },
  sleep: async () => {},
  changeEventCursor: null,
  readOwnRuleIds: async () => ({}),
  unfollowedRuleIds: new Set(),
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe('fetchImpressionShareWeek', () => {
  it("reads every enabled campaign's share over the last final week in one query", async () => {
    get.mockResolvedValue({
      data: [
        {
          campaign: { id: 1, name: 'Brand', advertisingChannelType: 'SEARCH' },
          metrics: {
            impressions: '1200',
            costMicros: '98500000',
            searchImpressionShare: 0.42,
            searchBudgetLostImpressionShare: 0.3,
            searchRankLostImpressionShare: 0.1,
          },
        },
        { campaign: { id: 2 }, metrics: { impressions: 40 } },
        { campaign: { id: 3 } },
      ],
    });
    const rows = await fetchImpressionShareWeek.fetch(context, {});
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][0]).toBe('/api/v1/ads/insights');
    expect(get.mock.calls[0][1].query).toBe(
      "SELECT campaign.id, campaign.name, campaign.advertising_channel_type, metrics.impressions, metrics.cost_micros, metrics.search_impression_share, metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share FROM campaign WHERE segments.date BETWEEN '2026-09-30' AND '2026-10-06' AND campaign.status = 'ENABLED'",
    );
    expect(rows).toEqual([
      {
        campaignId: '1',
        campaignName: 'Brand',
        channelType: 'SEARCH',
        impressions: 1200,
        spend: 98.5,
        searchImpressionShare: 0.42,
        budgetLostShare: 0.3,
        rankLostShare: 0.1,
      },
      {
        campaignId: '2',
        campaignName: null,
        channelType: null,
        impressions: 40,
        spend: 0,
        searchImpressionShare: null,
        budgetLostShare: null,
        rankLostShare: null,
      },
      {
        campaignId: '3',
        campaignName: null,
        channelType: null,
        impressions: 0,
        spend: 0,
        searchImpressionShare: null,
        budgetLostShare: null,
        rankLostShare: null,
      },
    ]);
  });
});
