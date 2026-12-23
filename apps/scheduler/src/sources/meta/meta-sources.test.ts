import { beforeEach, describe, expect, it, vi } from 'vitest';
import { madisonAccount } from '@madison/core/madison/config';
import { accountClock } from '@madison/core/madison/schedule';
import type { SourceContext } from '../types';
import { fetchSources } from '../index';
import { fetchMetaCampaigns } from './fetch-meta-campaigns';
import { fetchMetaChangeEvents } from './fetch-meta-change-events';
import { fetchMetaCampaignEconomics, fetchMetaCampaignInventory } from './fetch-meta-daily';
import { ACTIVITY, INSIGHTS_DAILY, LIVE_AD_SETS, LIVE_CAMPAIGNS } from './fixtures';

const META = madisonAccount('act_1234567890');
const NOW = new Date('2026-10-30T11:27:00Z');
const get = vi.fn();
/** Parses what the mock answers the way the real client does. */
const client: SourceContext['client'] = { get: async (path, params, schema) => schema.parse(await get(path, params, schema)) };
const context = (overrides: Partial<SourceContext> = {}): SourceContext => ({
  kind: 'hourly',
  client,
  config: META,
  now: NOW,
  clock: accountClock({ now: NOW, timeZone: META.timeZone }),
  logger: { info: vi.fn(), warn: vi.fn() },
  sleep: async () => {},
  changeEventCursor: null,
  readOwnRuleIds: async () => ({}),
  unfollowedRuleIds: new Set(),
  ...overrides,
});
const PROSPECTING = '100000000000001000';

beforeEach(() => {
  vi.resetAllMocks();
});

describe('Meta campaigns', () => {
  it('reads the live campaigns as snapshots: configured status in Google words, effective status, daily budget in micros', async () => {
    get.mockResolvedValueOnce(LIVE_CAMPAIGNS);
    const { campaigns, timeZone } = await fetchMetaCampaigns.fetch(context(), {});
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(
      '/api/v1/ads/accounts/live',
      { accountId: '65f000000000000000000a02', adAccountId: 'act_1234567890', level: 'campaign' },
      expect.anything(),
    );
    expect(timeZone).toBeNull();
    expect(campaigns).toHaveLength(6);
    expect(campaigns[0]).toEqual({
      id: PROSPECTING,
      name: 'Prospecting A',
      status: 'ENABLED',
      servingStatus: null,
      primaryStatus: 'ACTIVE',
      primaryStatusReasons: [],
      budgetMicros: 100_000_000,
      budgetId: null,
      biddingStrategyType: 'LOWEST_COST_WITHOUT_CAP',
      channelType: null,
    });
    expect(campaigns[1]).toMatchObject({ status: 'PAUSED', primaryStatus: 'PAUSED', budgetMicros: 120_000_000 });
  });

  it('sums the active ad sets of a campaign that keeps its budget on them', async () => {
    const abo = { ...LIVE_CAMPAIGNS, campaigns: [{ ...LIVE_CAMPAIGNS.campaigns[0], dailyBudget: null, budget: null }] };
    const adSets = {
      ...LIVE_AD_SETS,
      adSets: [
        { ...LIVE_AD_SETS.adSets[0], dailyBudget: 40 },
        { ...LIVE_AD_SETS.adSets[0], platformAdSetId: 'second', dailyBudget: 35 },
        { ...LIVE_AD_SETS.adSets[0], platformAdSetId: 'paused', configuredStatus: 'PAUSED', dailyBudget: 500 },
      ],
    };
    get.mockResolvedValueOnce(abo).mockResolvedValueOnce(adSets);
    const { campaigns } = await fetchMetaCampaigns.fetch(context(), {});
    expect(get).toHaveBeenLastCalledWith('/api/v1/ads/accounts/live', expect.objectContaining({ level: 'adSet' }), expect.anything());
    expect(campaigns[0].budgetMicros).toBe(75_000_000);
  });
});

describe('Meta daily insights', () => {
  const daily = context({ kind: 'daily' });

  it('counts signups once across Meta duplicate keys as the conversions of each campaign-day', async () => {
    get.mockResolvedValueOnce(INSIGHTS_DAILY);
    const signups = { ...META, leadActions: [['complete_registration']] };
    const economics = await fetchMetaCampaignEconomics.fetch(context({ kind: 'daily', config: signups }), {});
    expect(get.mock.calls[0][1]).toMatchObject({
      fromDate: '2026-08-28',
      toDate: '2026-10-29',
      timeIncrement: '1',
      fields: 'campaign_id,campaign_name,spend,impressions,clicks,actions',
    });
    expect(economics.daily[0]).toEqual({
      campaignId: PROSPECTING,
      campaignName: 'Prospecting A',
      date: '2026-10-25',
      spend: 100.25,
      impressions: expect.any(Number),
      clicks: expect.any(Number),
      conversions: 11,
    });
    expect(economics.daily.map((day) => day.conversions)).toEqual([11, 12, 13, 14, 15]);
  });

  it("counts Meta's standard leads for an account whose settings name no lead actions", async () => {
    get.mockResolvedValueOnce(INSIGHTS_DAILY);
    const { leadActions: _, ...standard } = META;
    const economics = await fetchMetaCampaignEconomics.fetch(context({ kind: 'daily', config: standard }), {});
    expect(economics.daily.map((day) => day.conversions)).toEqual([0, 0, 0, 0, 0]);
  });

  it('says that the numbers are partial when Meta has more pages than one read takes', async () => {
    get.mockResolvedValue({ ...INSIGHTS_DAILY, paging: { after: 'more' } });
    expect(await fetchMetaCampaignEconomics.fetch(daily, {})).toMatchObject({ partial: true });
    get.mockReset().mockResolvedValueOnce(INSIGHTS_DAILY);
    expect(await fetchMetaCampaignEconomics.fetch(daily, {})).not.toHaveProperty('partial');
  });

  it('takes the inventory from the economics, with no second read', async () => {
    get.mockResolvedValueOnce(INSIGHTS_DAILY);
    const economics = await fetchMetaCampaignEconomics.fetch(daily, {});
    const inventory = await fetchMetaCampaignInventory.fetch(daily, { 'campaign-economics': economics });
    expect(get).toHaveBeenCalledTimes(1);
    expect(inventory).toEqual([
      {
        platformCampaignId: PROSPECTING,
        name: 'Prospecting A',
        status: 'unknown',
        channelType: null,
        spendInWindow: expect.closeTo(527, 2),
      },
    ]);
  });
});

describe('Meta change events', () => {
  const adSets = {
    ...LIVE_AD_SETS,
    adSets: [
      { ...LIVE_AD_SETS.adSets[0], platformAdSetId: '100000000000014000', platformCampaignId: '100000000000011000' },
      { ...LIVE_AD_SETS.adSets[0], platformAdSetId: '100000000000013001', platformCampaignId: '100000000000011000' },
    ],
  };

  it('reads the activity newer than the cursor in account time, Meta-made changes under the Meta actor, billing left out', async () => {
    get.mockResolvedValueOnce(ACTIVITY).mockResolvedValueOnce(adSets);
    const events = await fetchMetaChangeEvents.fetch(context({ changeEventCursor: '2026-10-01 00:00:00' }), {});
    expect(get.mock.calls[0][1]).toMatchObject({ adAccountId: 'act_1234567890', since: '2026-10-02', until: '2026-10-31' });
    expect(events.some((event) => event.change.operation === 'UPDATE' && event.change.resourceType === 'ACCOUNT')).toBe(false);
    const [campaignStatus, adStatus, adSetStatus] = events;
    expect(campaignStatus).toMatchObject({
      eventTime: '2026-10-20 06:00:15',
      at: new Date('2026-10-20T10:00:15Z'),
      actor: 'Ana Example',
      campaignId: '100000000000011000',
      adGroupId: null,
      changedFields: ['run_status'],
      severity: 'info',
      change: {
        operation: 'UPDATE',
        resourceType: 'CAMPAIGN',
        resourceName: 'CAMPAIGN_GROUP/100000000000011000',
        client: 'Social Media Connector',
        old: { status: 'Inactive' },
        new: { status: 'Permanently Removed' },
      },
    });
    expect(adStatus).toMatchObject({ campaignId: '100000000000011000', adGroupId: '100000000000013001', change: { resourceType: 'AD' } });
    expect(adSetStatus).toMatchObject({
      campaignId: '100000000000011000',
      adGroupId: '100000000000014000',
      change: { resourceType: 'AD_SET' },
    });
    expect(events.find((event) => event.change.operation === 'CREATE' && event.actor === 'Meta')).toMatchObject({
      change: { resourceType: 'AUDIENCE' },
    });
    expect(events.find((event) => event.changedFields.includes('bid_type'))?.severity).toBe('warn');
    expect(events.find((event) => event.changedFields.includes('optimization_goal'))?.severity).toBe('warn');
  });

  it('asks the ads sync first and reads the live ad sets only for what it does not know', async () => {
    get.mockResolvedValueOnce(ACTIVITY);
    const findMetaObjects = vi.fn(async ({ adSetIds }: { adSetIds: string[] }) => ({
      adSetOfAd: new Map(),
      campaignOfAdSet: new Map(adSetIds.map((id) => [id, 'c1'])),
      adSetNames: new Map(),
      campaignNames: new Map([['c1', 'Removed campaign']]),
    }));
    const events = await fetchMetaChangeEvents.fetch(context({ changeEventCursor: '2026-10-01 00:00:00', findMetaObjects }), {});
    expect(get).toHaveBeenCalledTimes(1);
    expect(events.find((event) => event.change.resourceType === 'AD_SET')).toMatchObject({
      campaignId: 'c1',
      change: { activity: { campaignName: 'Removed campaign' } },
    });
  });

  it('asks the ads sync nothing when no change names an ad or an ad set', async () => {
    get.mockResolvedValueOnce({ ...ACTIVITY, data: ACTIVITY.data.filter((row) => row.object_type === 'CAMPAIGN_GROUP') });
    const findMetaObjects = vi.fn();
    const events = await fetchMetaChangeEvents.fetch(context({ changeEventCursor: '2026-10-01 00:00:00', findMetaObjects }), {});
    expect(events.length).toBeGreaterThan(0);
    expect(findMetaObjects).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('fails when the ads sync cannot be read, and reads no live ad sets in its place', async () => {
    get.mockResolvedValueOnce(ACTIVITY);
    const findMetaObjects = vi.fn(async () => {
      throw new Error('GET /api/v1/ads: 502');
    });
    await expect(fetchMetaChangeEvents.fetch(context({ changeEventCursor: '2026-10-01 00:00:00', findMetaObjects }), {})).rejects.toThrow(
      'GET /api/v1/ads: 502',
    );
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('reads nothing on the first sweep and needs no ad sets when no change names one', async () => {
    get.mockResolvedValueOnce(ACTIVITY);
    expect(await fetchMetaChangeEvents.fetch(context(), {})).toEqual([]);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe('fetchSources for Meta', () => {
  it("runs Meta's sources, not Google's, and its weekly sweep reads nothing", async () => {
    get.mockResolvedValue({ campaigns: [], data: [], paging: { after: null } });
    const results = await fetchSources(context());
    expect(Object.keys(results)).toEqual(['campaigns', 'change-events', 'status-events', 'rule-checks', 'user-rules']);
    expect(get.mock.calls.every(([path]) => !String(path).includes('gaql'))).toBe(true);
    expect(await fetchSources(context({ kind: 'weekly' }))).toEqual({});
  });
});
