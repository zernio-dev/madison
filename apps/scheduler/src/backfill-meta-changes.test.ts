import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setZernioReads, type ZernioReads } from '@madison/core/ads/zernio-reads';
import { madisonAccount } from '@madison/core/madison/config';
import type { MadisonDb } from '@madison/core/madison/types';
import { backfillMetaChanges } from './backfill-meta-changes';
import type { ZernioClient } from './zernio-client';

const h = vi.hoisted(() => ({ findState: vi.fn(), findOldestChangeAt: vi.fn(), replaceChangesUpTo: vi.fn(), findMetaObjects: vi.fn() }));
vi.mock('@madison/core/madison/repositories/state.repository', () => ({ findState: h.findState }));
vi.mock('@madison/core/madison/repositories/events.repository', () => ({
  findOldestChangeAt: h.findOldestChangeAt,
  replaceChangesUpTo: h.replaceChangesUpTo,
}));

const META = madisonAccount('act_1234567890');
const GOOGLE = madisonAccount('1234567890');
const get = vi.fn();
const client: ZernioClient = { get: async (path, params, schema) => schema.parse(await get(path, params, schema)) };
const db = {} as MadisonDb;
const row = (overrides: object) => ({
  event_type: 'update_ad_run_status',
  event_time: '2026-10-01T10:00:00+0000',
  translated_event_type: 'Ad status updated',
  actor_id: '1',
  actor_name: 'Ana Example',
  object_id: '9',
  object_name: 'Ad',
  object_type: 'ADGROUP',
  extra_data: '{"campaign_id":7}',
  ...overrides,
});
const run = (overrides: { since?: string; dryRun?: boolean } = {}) =>
  backfillMetaChanges({
    db,
    client,
    config: META,
    google: GOOGLE,
    now: new Date('2026-11-03T12:00:00Z'),
    logger: { info: vi.fn(), warn: vi.fn() },
    dryRun: false,
    ...overrides,
  });

beforeEach(() => {
  vi.resetAllMocks();
  h.findState.mockResolvedValue({ changeEventCursor: '2026-11-02 19:00:00' });
  h.findOldestChangeAt.mockResolvedValue(new Date('2026-05-11T09:00:00Z'));
  h.replaceChangesUpTo.mockResolvedValue(4);
  h.findMetaObjects.mockResolvedValue({
    adSetOfAd: new Map(),
    campaignOfAdSet: new Map([['7', '5']]),
    adSetNames: new Map(),
    campaignNames: new Map(),
  });
  // The Meta objects come from Zernio's API, through the reads the Worker registers at startup.
  setZernioReads({ findMetaObjects: h.findMetaObjects } as unknown as ZernioReads);
});
afterEach(() => setZernioReads(undefined));

describe('backfillMetaChanges', () => {
  it("reaches back as far as the Google history, every page, up to the sweep's cursor and without billing", async () => {
    get
      .mockResolvedValueOnce({
        data: [row({ event_time: '2026-11-03T05:00:00+0000' }), row({ event_type: 'ad_account_billing_charge' })],
        paging: { after: 'p2' },
      })
      .mockResolvedValueOnce({ data: [row({ object_name: 'Campaign B [QA test 2]' })] });
    expect(await run()).toEqual({
      since: '2026-05-11',
      upTo: '2026-11-03T00:00:00.000Z',
      read: 3,
      stored: 1,
      automated: 1,
      removed: 4,
      dryRun: false,
    });
    expect(h.findState).toHaveBeenCalledWith(db, { workspaceId: 'zernio', customerId: 'act_1234567890' });
    expect(h.findOldestChangeAt).toHaveBeenCalledWith(db, { workspaceId: 'zernio', customerId: '1234567890' });
    // `until` is a day past today: Meta leaves out the day it names, and the rows it dropped would be deleted and not written back.
    expect(get.mock.calls[0][1]).toMatchObject({ since: '2026-05-11', until: '2026-11-04', adAccountId: 'act_1234567890' });
    expect(get.mock.calls[1][1]).toMatchObject({ after: 'p2' });
    const { events, workspaceId, customerId, upTo } = h.replaceChangesUpTo.mock.calls[0][1];
    expect({ workspaceId, customerId, upTo }).toEqual({
      workspaceId: 'zernio',
      customerId: 'act_1234567890',
      upTo: new Date('2026-11-03T00:00:00Z'),
    });
    expect(h.findMetaObjects).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'act_1234567890' }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ campaignId: '5', adGroupId: '7' });
  });

  it('only counts on a dry run', async () => {
    get.mockResolvedValueOnce({ data: [row({})] });
    expect(await run({ dryRun: true, since: '2026-09-01' })).toMatchObject({ since: '2026-09-01', stored: 1, removed: 0, dryRun: true });
    expect(h.replaceChangesUpTo).not.toHaveBeenCalled();
  });

  it('writes nothing without a cursor to stop at', async () => {
    h.findState.mockResolvedValue(null);
    await expect(run()).rejects.toThrow(/no change cursor/);
    expect(h.replaceChangesUpTo).not.toHaveBeenCalled();
  });
});
