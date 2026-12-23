import { describe, expect, it, vi } from 'vitest';

import { toFeedFilter } from '../feed/map-rows';
import { madisonJobsQuerySchema, madisonProblemsQuerySchema } from '../schemas';

vi.mock('../config', async (original) => ({
  ...(await original<typeof import('../config')>()),
  madisonAccountsOf: () => [{ customerId: '1', platform: 'google', timeZone: 'Europe/Madrid' }],
  madisonTimeZoneOf: () => 'Europe/Madrid',
}));

/** 19:00 on Tuesday in New York, and 01:00 on Wednesday in Madrid. */
const NOW = new Date('2026-10-13T23:00:00.000Z');
const since = (timeZone?: string) => toFeedFilter({ workspaceId: 'w', days: 1, timeZone, now: NOW }).since?.toISOString();

describe('the days of a list', () => {
  it('are those of the person who looks, as the times on its rows', () => {
    expect(since('America/New_York')).toBe('2026-10-13T04:00:00.000Z');
  });

  it("are the ad account's when the page names no zone", () => {
    expect(since()).toBe('2026-10-13T22:00:00.000Z');
  });

  it('take a zone that this server knows, and list by the account for another', () => {
    expect(madisonProblemsQuerySchema.parse({ timeZone: 'America/New_York' }).timeZone).toBe('America/New_York');
    expect(madisonJobsQuerySchema.parse({ timeZone: 'America/New_York' }).timeZone).toBe('America/New_York');
    expect(madisonProblemsQuerySchema.parse({ timeZone: 'Mars/Olympus' }).timeZone).toBeUndefined();
  });
});
