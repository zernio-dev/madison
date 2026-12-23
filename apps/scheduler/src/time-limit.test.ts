import { describe, expect, it, vi } from 'vitest';
import { madisonConfig } from '@madison/core/madison/config';
import { accountClock } from '@madison/core/madison/schedule';
import { OUT_OF_TIME, TOO_MANY_CAMPAIGNS } from '@madison/core/madison/stored-errors';
import { createZernioApi } from '@madison/core/zernio-api/client';
import { fetchSources, type SourceContext } from './sources';
import { clientUntil, sleepUntil } from './time-limit';

const NOW = new Date('2026-10-08T06:20:00Z');
const contextOf = (overrides: Partial<SourceContext>): SourceContext => ({
  kind: 'hourly',
  client: { get: vi.fn() },
  config: madisonConfig(),
  now: NOW,
  clock: accountClock({ now: NOW, timeZone: 'UTC' }),
  logger: { info: vi.fn(), warn: vi.fn() },
  sleep: async () => {},
  changeEventCursor: null,
  readOwnRuleIds: async () => ({}),
  unfollowedRuleIds: new Set(),
  ...overrides,
});

describe('sleepUntil', () => {
  it('ends at its time, or at once when the time is up, and leaves no timer behind', async () => {
    vi.useFakeTimers();
    try {
      const stop = new AbortController();
      const sleep = sleepUntil(stop.signal);
      const ended: string[] = [];
      void sleep(1_000).then(() => ended.push('its time'));
      void sleep(60_000).then(() => ended.push('stopped'));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(ended).toEqual(['its time']);
      stop.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(ended).toEqual(['its time', 'stopped']);
      await sleep(60_000);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a check that runs out of time', () => {
  it('ends the call that hangs, and marks its source and the ones after it as not read', async () => {
    const stop = new AbortController();
    const asked: string[] = [];
    // A call gets no answer until it is stopped.
    const fetchImpl: typeof fetch = async (input, init) => {
      asked.push(new URL(String(input)).pathname);
      const signal = init?.signal;
      if (!signal) throw new Error('the call has no signal');
      setTimeout(() => stop.abort(), 5);
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason as Error));
      });
    };
    const api = createZernioApi({ baseUrl: 'https://zernio.test', apiKey: 'k', fetchImpl });
    const results = await fetchSources(contextOf({ client: clientUntil(api, stop.signal), stop: stop.signal }));
    expect(asked).toHaveLength(1);
    expect(Object.values(results).map((result) => [result?.status, result && 'error' in result && result.error])).toEqual([
      ['failed', OUT_OF_TIME],
      ['skipped', OUT_OF_TIME],
      ['skipped', OUT_OF_TIME],
      ['skipped', OUT_OF_TIME],
      ['skipped', OUT_OF_TIME],
    ]);
  });

  it('counts as a check that read nothing when its time was over before the first source', async () => {
    const stop = new AbortController();
    stop.abort();
    const get = vi.fn();
    const results = await fetchSources(contextOf({ client: { get }, stop: stop.signal }));
    expect(get).not.toHaveBeenCalled();
    // A run where each source that was tried failed is stored as one that read nothing (run-sweep.ts), and is not a good run.
    expect(Object.values(results).map((result) => result?.status)).toEqual(['failed', 'skipped', 'skipped', 'skipped', 'skipped']);
  });

  it('tries the sources after the campaigns one by one when those did not fit in the time', async () => {
    const page = { campaigns: [{ platformCampaignId: '1' }, { platformCampaignId: '2' }], pagination: { page: 1, pages: 1 } };
    const get = vi.fn().mockResolvedValueOnce(page).mockRejectedValue(new Error('down'));
    const results = await fetchSources(contextOf({ kind: 'daily', client: { get }, slowReadsEnd: new Date() }));
    expect(results['campaign-economics']).toEqual({ status: 'failed', error: TOO_MANY_CAMPAIGNS, rateLimited: false });
    expect(get.mock.calls.filter(([path]) => String(path).includes('/analytics'))).toEqual([]);
    // Read, or tried: not left out for the time.
    const after = [results['impression-share-week'], results['ad-strength'], results['rule-checks']];
    for (const result of after) expect(result).not.toMatchObject({ error: OUT_OF_TIME });
    expect(after.map((result) => result?.status)).not.toContain('skipped');
  });
});
