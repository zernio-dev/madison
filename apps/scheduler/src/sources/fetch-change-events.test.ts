import { beforeEach, describe, expect, it, vi } from 'vitest';
import { madisonConfig } from '@madison/core/madison/config';
import { accountClock } from '@madison/core/madison/schedule';
import { fetchChangeEvents } from './fetch-change-events';
import type { SourceContext } from './types';

const NOW = new Date('2026-10-08T17:07:56Z');
const get = vi.fn();
const config = { ...madisonConfig(), timeZone: 'Europe/Madrid' };
const context = (cursor: string | null): SourceContext => ({
  kind: 'hourly',
  client: { get },
  config,
  now: NOW,
  clock: accountClock({ now: NOW, timeZone: 'Europe/Madrid' }),
  logger: { info: vi.fn(), warn: vi.fn() },
  sleep: async () => {},
  changeEventCursor: cursor,
  readOwnRuleIds: async () => ({}),
  unfollowedRuleIds: new Set(),
});
const CURSOR = '2026-10-08 19:00:00';
const row = (eventTime: string, overrides: Record<string, unknown> = {}) => ({
  event_type: 'UPDATE',
  event_time: eventTime,
  actor_name: 'robin@acme.example',
  object_id: '1',
  object_type: 'CAMPAIGN',
  object_resource_name: 'customers/1/campaigns/1',
  application_name: 'GOOGLE_ADS_API',
  changed_fields: ['name'],
  ...overrides,
});
const activity = (rows: unknown[]) => ({ data: rows, paging: { after: null } });
const gaql = (rows: unknown[]) => ({ data: rows, paging: {} });
const readNew = (rows: unknown[]) => {
  get.mockResolvedValueOnce(activity(rows));
  return fetchChangeEvents.fetch(context(CURSOR), {});
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe('fetchChangeEvents', () => {
  it('asks the activity route for plain account-local dates, never timestamps', async () => {
    get.mockResolvedValue(activity([]));
    await fetchChangeEvents.fetch(context('2026-10-08 18:00:00'), {});
    expect(get).toHaveBeenCalledWith(
      '/api/v1/ads/activity',
      expect.objectContaining({ since: '2026-10-08', until: '2026-10-08' }),
      expect.anything(),
    );
  });
  it('keeps only events strictly newer than the cursor, compared in Google time format', async () => {
    get.mockResolvedValue(activity([row('2026-10-08 17:59:59.999999'), row('2026-10-08 18:00:00'), row('2026-10-08 18:30:12.123456')]));
    const events = await fetchChangeEvents.fetch(context('2026-10-08 18:00:00'), {});
    expect(events.map((e) => e.eventTime)).toEqual(['2026-10-08 18:30:12.123456']);
  });
  it('starts at now on the first sweep, so nothing earlier is reported', async () => {
    get.mockResolvedValue(activity([row('2026-10-08 19:00:00')]));
    expect(await fetchChangeEvents.fetch(context(null), {})).toEqual([]);
  });
  it('clamps an old cursor to the window the route accepts', async () => {
    get.mockResolvedValue(activity([]));
    await fetchChangeEvents.fetch(context('2026-08-01 10:00:00'), {});
    expect(get.mock.calls[0][1]).toMatchObject({ since: '2026-09-10' });
  });
  it('reads who, through what, on which resource and when, the time as the instant it names in the account zone', async () => {
    const [event] = await readNew([row('2026-10-08 19:30:12.123456')]);
    expect(event).toEqual({
      eventTime: '2026-10-08 19:30:12.123456',
      at: new Date('2026-10-08T17:30:12.123Z'),
      actor: 'robin@acme.example',
      campaignId: '1',
      adGroupId: null,
      changedFields: ['name'],
      severity: 'info',
      change: { operation: 'UPDATE', resourceType: 'CAMPAIGN', resourceName: 'customers/1/campaigns/1', client: 'GOOGLE_ADS_API' },
    });
  });
  it('keeps only the changed fields of each side, without the resource wrapper Google adds or the repeated resource name', async () => {
    const extra = (old: object, next: object) => JSON.stringify({ old: { campaign: old }, new: { campaign: next } });
    const events = await readNew([
      row('2026-10-08 19:30:00', { extra_data: extra({ name: 'a' }, { name: 'b' }) }),
      row('2026-10-08 19:20:00', { extra_data: extra({}, { resourceName: 'customers/1/campaigns/1', name: 'b' }) }),
      row('2026-10-08 19:10:00', { extra_data: extra({}, {}) }),
    ]);
    expect(events.map(({ change }) => [change.old, change.new])).toEqual([
      [{ name: 'a' }, { name: 'b' }],
      [undefined, { name: 'b' }],
      [undefined, undefined],
    ]);
  });
  it('still reports a change whose values do not read, without them', async () => {
    const events = await readNew([
      row('2026-10-08 19:30:00', { extra_data: 'not json' }),
      row('2026-10-08 19:20:00', { extra_data: null }),
      row('2026-10-08 19:10:00', { extra_data: JSON.stringify({ old: 'campaign', new: [] }) }),
    ]);
    expect(events.map((e) => [e.eventTime, e.change.old, e.change.new])).toEqual([
      ['2026-10-08 19:30:00', undefined, undefined],
      ['2026-10-08 19:20:00', undefined, undefined],
      ['2026-10-08 19:10:00', undefined, undefined],
    ]);
  });
  it('reads the campaign and ad group out of the resource name, and never a budget id as a campaign', async () => {
    const named = (type: string, name: string, extra?: object) =>
      row('2026-10-08 19:30:00', { object_type: type, object_resource_name: `customers/1/${name}`, ...extra });
    get.mockResolvedValue(gaql([]));
    const events = await readNew([
      named('CAMPAIGN_CRITERION', 'campaignCriteria/11~2578'),
      named('CAMPAIGN_ASSET', 'campaignAssets/11~900~AD_IMAGE'),
      named('AD_GROUP_CRITERION', 'adGroupCriteria/22~301'),
      named('AD_GROUP', 'adGroups/22', {
        extra_data: JSON.stringify({ old: { adGroup: {} }, new: { adGroup: { campaign: 'customers/1/campaigns/11' } } }),
      }),
      named('CAMPAIGN_BUDGET', 'campaignBudgets/7'),
      named('ASSET', 'assets/900'),
    ]);
    expect(events.map((e) => [e.campaignId, e.adGroupId])).toEqual([
      ['11', null],
      ['11', null],
      [null, '22'],
      ['11', '22'],
      [null, null],
      [null, null],
    ]);
  });
  it('asks Google which campaign owns an ad group or a budget the event does not place, one query for each kind', async () => {
    get.mockResolvedValueOnce(
      activity([
        row('2026-10-08 19:30:00', { object_type: 'AD_GROUP_CRITERION', object_resource_name: 'customers/1/adGroupCriteria/22~301' }),
        row('2026-10-08 19:30:00', { object_type: 'AD_GROUP_AD', object_resource_name: 'customers/1/adGroupAds/22~500' }),
        row('2026-10-08 19:20:00', { object_type: 'CAMPAIGN_BUDGET', object_resource_name: 'customers/1/campaignBudgets/7' }),
        row('2026-10-08 19:10:00', { object_type: 'CAMPAIGN_BUDGET', object_resource_name: 'customers/1/campaignBudgets/8' }),
      ]),
    );
    get.mockResolvedValueOnce(gaql([{ campaign: { id: '11' }, adGroup: { id: '22' } }]));
    get.mockResolvedValueOnce(
      gaql([
        { campaign: { id: '12' }, campaignBudget: { id: '7' } },
        { campaign: { id: '13' }, campaignBudget: { id: '8' } },
        { campaign: { id: '14' }, campaignBudget: { id: '8' } },
      ]),
    );
    const events = await fetchChangeEvents.fetch(context(CURSOR), {});
    expect(get.mock.calls.slice(1).map(([path, params]) => [path, params.query])).toEqual([
      ['/api/v1/ads/insights', 'SELECT ad_group.id, campaign.id FROM ad_group WHERE ad_group.id IN (22)'],
      ['/api/v1/ads/insights', 'SELECT campaign.id, campaign_budget.id FROM campaign WHERE campaign_budget.id IN (7, 8)'],
    ]);
    expect(events.map((e) => e.campaignId)).toEqual(['11', '11', '12', null]);
  });
  it('splits a long id list over several queries, each short enough for the insights route', async () => {
    const rows = Array.from({ length: 900 }, (_, n) =>
      row('2026-10-08 19:30:00', { object_type: 'AD_GROUP_AD', object_resource_name: `customers/1/adGroupAds/${200000000000 + n}~5` }),
    );
    get.mockResolvedValueOnce(activity(rows));
    get.mockResolvedValue(gaql([{ campaign: { id: '11' }, adGroup: { id: '200000000899' } }]));
    const events = await fetchChangeEvents.fetch(context(CURSOR), {});
    const queries = get.mock.calls.slice(1).map(([, params]) => params.query as string);
    expect(queries).toHaveLength(3);
    expect(Math.max(...queries.map((query) => query.length))).toBeLessThan(10_000);
    expect(events.at(-1)?.campaignId).toBe('11');
  });
  it('grades a budget change as warn and a rename as info', async () => {
    get.mockResolvedValue(gaql([]));
    const events = await readNew([
      row('2026-10-08 19:30:00', {
        object_type: 'CAMPAIGN_BUDGET',
        object_resource_name: 'customers/1/campaignBudgets/7',
        changed_fields: ['amountMicros'],
      }),
      row('2026-10-08 19:20:00'),
    ]);
    expect(events.map((e) => e.severity)).toEqual(['warn', 'info']);
  });
  it('grades a campaign update that names no field and carries no values as warn: Google records a conversion goal edit that way', async () => {
    const events = await readNew([
      row('2026-10-08 19:30:00', { changed_fields: [], extra_data: JSON.stringify({ old: { campaign: {} }, new: { campaign: {} } }) }),
      row('2026-10-08 19:20:00', { extra_data: JSON.stringify({ old: { campaign: {} }, new: { campaign: {} } }) }),
    ]);
    expect(events.map((e) => e.severity)).toEqual(['warn', 'info']);
  });
  it('warns that older changes are left unread when the history has more pages than one sweep reads', async () => {
    get.mockResolvedValue({ data: [row('2026-10-08 19:30:00')], paging: { after: 'older' } });
    const sweep = context(CURSOR);
    const events = await fetchChangeEvents.fetch(sweep, {});
    expect(events).toHaveLength(10);
    expect(sweep.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('not stored'),
      expect.objectContaining({ pages: 10, olderThan: 'older' }),
    );
  });
  it('asks Google nothing when every event already names its campaign', async () => {
    await readNew([row('2026-10-08 19:30:00')]);
    expect(get).toHaveBeenCalledTimes(1);
  });
  it('follows the after cursor across pages', async () => {
    get
      .mockResolvedValueOnce({ data: [row('2026-10-08 19:30:00')], paging: { after: 'page-2' } })
      .mockResolvedValueOnce({ data: [row('2026-10-08 19:10:00')], paging: { after: null } });
    const events = await fetchChangeEvents.fetch(context(CURSOR), {});
    expect(events).toHaveLength(2);
    expect(get.mock.calls[1][1]).toMatchObject({ after: 'page-2' });
  });
});
