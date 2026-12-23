import { beforeEach, describe, expect, it, vi } from 'vitest';
import { madisonConfig } from '@madison/core/madison/config';
import { accountClock } from '@madison/core/madison/schedule';
import type { CampaignInventoryRow } from '@madison/core/madison/types';
import { ZernioApiError } from '@madison/core/zernio-api/client';
import { economicsRange } from './fetch-campaign-inventory';
import { CALL_SPACING_MS, fetchCampaignEconomics, RATE_LIMIT_RETRY_MS } from './fetch-campaign-economics';
import type { SourceContext } from './types';

const NOW = new Date('2026-10-08T06:20:00Z');
const get = vi.fn();
const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
const logger = { info: vi.fn(), warn: vi.fn() };
const context: SourceContext = {
  kind: 'daily',
  client: { get },
  config: madisonConfig(),
  now: NOW,
  clock: accountClock({ now: NOW, timeZone: 'UTC' }),
  logger,
  sleep,
  changeEventCursor: null,
  readOwnRuleIds: async () => ({}),
  unfollowedRuleIds: new Set(),
};
const inventory: CampaignInventoryRow[] = ['1', '2', '3'].map((id) => ({
  platformCampaignId: id,
  name: `Campaign ${id}`,
  status: 'active',
  channelType: 'SEARCH',
  spendInWindow: 10,
}));
const analytics = (id: string, extra: Record<string, unknown> = {}) => ({
  campaign: { id, name: `Campaign ${id}` },
  analytics: {
    daily: [{ date: '2026-10-06', spend: 12.5, impressions: 100, clicks: 10, conversions: 1 }],
  },
  ...extra,
});

beforeEach(() => {
  vi.resetAllMocks();
  sleep.mockResolvedValue(undefined);
});

describe('fetchCampaignEconomics', () => {
  it('reads every delivering campaign through yesterday, for the last seven full days, spacing the calls', async () => {
    get.mockImplementation(async (path: string) => analytics(path.split('/')[5]));
    const result = await fetchCampaignEconomics.fetch(context, { 'campaign-inventory': inventory });
    expect(get).toHaveBeenCalledTimes(3);
    expect(get.mock.calls[0][0]).toBe('/api/v1/ads/campaigns/1/analytics');
    expect(get.mock.calls[0][1]).toEqual({ platform: 'google', fromDate: '2026-08-05', toDate: '2026-10-07' });
    expect(sleep.mock.calls).toEqual([[CALL_SPACING_MS], [CALL_SPACING_MS]]);
    expect(result.daily).toHaveLength(3);
    expect(result.daily[0]).toEqual({
      campaignId: '1',
      campaignName: 'Campaign 1',
      date: '2026-10-06',
      spend: 12.5,
      impressions: 100,
      clicks: 10,
      conversions: 1,
    });
  });
  it('waits a minute and retries once on a 429, then leaves the campaign out if it 429s again', async () => {
    get
      .mockRejectedValueOnce(new ZernioApiError('rate limited', 'rate-limited', { status: 429 }))
      .mockResolvedValueOnce(analytics('1'))
      .mockRejectedValueOnce(new ZernioApiError('rate limited', 'rate-limited', { status: 429 }))
      .mockRejectedValueOnce(new ZernioApiError('rate limited', 'rate-limited', { status: 429 }))
      .mockResolvedValueOnce(analytics('3'));
    const result = await fetchCampaignEconomics.fetch(context, { 'campaign-inventory': inventory });
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([RATE_LIMIT_RETRY_MS, CALL_SPACING_MS, RATE_LIMIT_RETRY_MS, CALL_SPACING_MS]);
    expect(result.daily.map((d) => d.campaignId)).toEqual(['1', '3']);
    expect(logger.warn).toHaveBeenCalledTimes(3);
  });
  it('leaves out a campaign whose backfill is pending', async () => {
    get.mockImplementation(async (path: string) => analytics(path.split('/')[5], path.includes('/2/') ? { backfillPending: true } : {}));
    const result = await fetchCampaignEconomics.fetch(context, { 'campaign-inventory': inventory });
    expect(result.daily.map((d) => d.campaignId)).toEqual(['1', '3']);
  });
  it('fails only when every campaign failed', async () => {
    get.mockRejectedValue(new ZernioApiError('boom', 'http', { status: 500 }));
    await expect(fetchCampaignEconomics.fetch(context, { 'campaign-inventory': inventory })).rejects.toThrow(
      'every campaign analytics call failed (3)',
    );
    get.mockReset();
    get.mockRejectedValueOnce(new ZernioApiError('boom', 'http', { status: 500 })).mockResolvedValue(analytics('x'));
    await expect(fetchCampaignEconomics.fetch(context, { 'campaign-inventory': inventory })).resolves.toMatchObject({
      daily: [expect.objectContaining({ campaignId: '2' }), expect.objectContaining({ campaignId: '3' })],
    });
  });
  it('gives no part of the campaigns when the time runs out, in a wait or in a call', async () => {
    const inWait = new AbortController();
    get.mockImplementation(async (path: string) => analytics(path.split('/')[5]));
    sleep.mockImplementation(async () => inWait.abort());
    const read = (stop: AbortSignal) => fetchCampaignEconomics.fetch({ ...context, stop }, { 'campaign-inventory': inventory });
    await expect(read(inWait.signal)).rejects.toThrow('the check ran out of time');
    expect(get).toHaveBeenCalledTimes(1);
    const inCall = new AbortController();
    get.mockReset();
    get.mockResolvedValueOnce(analytics('1')).mockImplementation(async () => {
      inCall.abort();
      throw new ZernioApiError('stopped', 'timeout');
    });
    sleep.mockResolvedValue(undefined);
    await expect(read(inCall.signal)).rejects.toThrow('the check ran out of time');
    expect(get).toHaveBeenCalledTimes(2);
  });
  it('reads no campaign when the waits alone take longer than the time it has, so that the sources after it have time', async () => {
    get.mockImplementation(async (path: string) => analytics(path.split('/')[5]));
    const read = (ms: number) =>
      fetchCampaignEconomics.fetch({ ...context, slowReadsEnd: new Date(Date.now() + ms) }, { 'campaign-inventory': inventory });
    await expect(read(2 * CALL_SPACING_MS - 1_000)).rejects.toThrow('too many campaigns for one check');
    expect(get).not.toHaveBeenCalled();
    expect((await read(2 * CALL_SPACING_MS + 60_000)).daily).toHaveLength(3);
  });
  it('stops between the campaigns when the calls take so long that the others do not fit any more', async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      get.mockImplementation(async (path: string) => {
        vi.setSystemTime(Date.now() + 20_000);
        return analytics(path.split('/')[5]);
      });
      const slowReadsEnd = new Date(NOW.getTime() + 2 * CALL_SPACING_MS + 5_000);
      const reads = fetchCampaignEconomics.fetch({ ...context, slowReadsEnd }, { 'campaign-inventory': inventory });
      await expect(reads).rejects.toThrow('the check ran out of time');
      expect(get).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it('yields nothing for an empty inventory and fails without one', async () => {
    await expect(fetchCampaignEconomics.fetch(context, { 'campaign-inventory': [] })).resolves.toEqual({ daily: [] });
    await expect(fetchCampaignEconomics.fetch(context, {})).rejects.toThrow('campaign inventory unavailable');
  });
});

describe('economicsRange', () => {
  it('ends on yesterday, which is the scored day with a one day lag and later with a longer one, and never after yesterday', () => {
    expect(economicsRange(context).toDate).toBe('2026-10-07');
    expect(economicsRange({ ...context, config: { ...madisonConfig(), conversionLagDays: 1 } })).toEqual({
      fromDate: '2026-08-06',
      toDate: '2026-10-07',
    });
    expect(economicsRange({ ...context, config: { ...madisonConfig(), conversionLagDays: 3 } }).toDate).toBe('2026-10-07');
    expect(economicsRange({ ...context, config: { ...madisonConfig(), conversionLagDays: 0 } }).toDate).toBe('2026-10-08');
  });
});
