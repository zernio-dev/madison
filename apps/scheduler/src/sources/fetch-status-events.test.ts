import { beforeEach, describe, expect, it, vi } from 'vitest';
import { madisonConfig } from '@madison/core/madison/config';
import { accountClock } from '@madison/core/madison/schedule';
import { fetchStatusEvents } from './fetch-status-events';
import { fetchSources } from './index';
import { NotSetUpError, type SourceContext } from './types';

const NOW = new Date('2026-11-12T10:07:00Z');
const get = vi.fn();
const context: SourceContext = {
  kind: 'hourly',
  client: { get },
  config: madisonConfig(),
  now: NOW,
  clock: accountClock({ now: NOW, timeZone: 'UTC' }),
  logger: { info: vi.fn(), warn: vi.fn() },
  sleep: async () => {},
  changeEventCursor: null,
  readOwnRuleIds: async () => ({ a1: 'status-flip' }),
  unfollowedRuleIds: new Set(),
};

const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const facts = {
  status: 'NOT_ELIGIBLE',
  previousStatus: 'ELIGIBLE',
  reasons: 'BUDGET_CONSTRAINED, HAS_ADS_DISAPPROVED',
  previousReasons: '',
  name: 'Brand',
};
const check = ({
  slot,
  eventId = 'e1',
  outcome = 'triggered',
  event = 'campaign.status_changed',
}: {
  slot: string;
  eventId?: string;
  outcome?: string;
  event?: string;
}) => ({
  checkedAt: slot,
  outcome,
  event,
  eventId,
  subject: { kind: 'ad_object', id: 'c1' },
  facts,
  filter: [],
  actions: [],
  error: null,
});

const statusAutomation = { id: 'a1', name: '10 - (Google) Records campaign status changes', status: 'active' };

function respond({
  pages,
  automations = [{ id: 'other', name: 'Mine', status: 'active' }, statusAutomation],
}: {
  pages: Array<{ checks: unknown[]; nextCursor: string | null }>;
  automations?: Array<typeof statusAutomation>;
}) {
  get.mockImplementation(async (path: string, query: { cursor?: string }) => {
    if (path === '/api/v1/automations') return { automations, nextCursor: null };
    return pages[Number(query.cursor ?? 0)];
  });
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('fetchStatusEvents', () => {
  it('reads the status changes its automation recorded within the lookback, from the facts each check kept', async () => {
    respond({
      pages: [
        {
          checks: [
            check({ slot: hoursAgo(1) }),
            check({ slot: hoursAgo(2), event: 'post.failed' }),
            check({ slot: hoursAgo(3), outcome: 'failed' }),
          ],
          nextCursor: '1',
        },
        { checks: [check({ slot: hoursAgo(7), eventId: 'old' })], nextCursor: null },
      ],
    });

    expect(await fetchStatusEvents.fetch(context, {})).toEqual([
      {
        eventId: 'e1',
        at: hoursAgo(1),
        campaignId: 'c1',
        campaignName: 'Brand',
        status: 'NOT_ELIGIBLE',
        previousStatus: 'ELIGIBLE',
        reasons: ['BUDGET_CONSTRAINED', 'HAS_ADS_DISAPPROVED'],
        previousReasons: [],
      },
    ]);
    expect(get.mock.calls[1][0]).toBe('/api/v1/automations/a1/checks');
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('stops at the first page that reaches past the lookback', async () => {
    respond({ pages: [{ checks: [check({ slot: hoursAgo(1) }), check({ slot: hoursAgo(8) })], nextCursor: '1' }] });
    expect(await fetchStatusEvents.fetch(context, {})).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('fails when the lookback holds more pages than it reads, so the check is skipped rather than short of changes', async () => {
    const full = { checks: [check({ slot: hoursAgo(1) })], nextCursor: '0' };
    respond({ pages: [full] });
    await expect(fetchStatusEvents.fetch(context, {})).rejects.toThrow(/More than 5 pages/);
    expect(get).toHaveBeenCalledTimes(6);
  });

  it('reads through the last page it allows when the changes end there', async () => {
    get.mockImplementation(async (path: string, query: { cursor?: string }) => {
      if (path === '/api/v1/automations') return { automations: [statusAutomation], nextCursor: null };
      const page = Number(query.cursor ?? 0);
      return { checks: [check({ slot: hoursAgo(1), eventId: `e${page}` })], nextCursor: page < 4 ? String(page + 1) : null };
    });
    expect(await fetchStatusEvents.fetch(context, {})).toHaveLength(5);
  });

  it('fails when the account has no status automation, so the check is skipped rather than read as quiet', async () => {
    get.mockResolvedValue({ automations: [], nextCursor: null });
    await expect(fetchStatusEvents.fetch(context, {})).rejects.toThrow(NotSetUpError);
    expect(await fetchSources({ ...context, kind: 'hourly' })).toMatchObject({ 'status-events': { status: 'failed', notSetUp: true } });
  });

  it("finds the automation by its id, whatever its name, and never a person's automation with Madison's name", async () => {
    const mine = { ...statusAutomation, id: 'mine' };
    respond({ pages: [{ checks: [], nextCursor: null }], automations: [mine, { ...statusAutomation, name: 'Renamed in Zernio' }] });
    expect(await fetchStatusEvents.fetch(context, {})).toEqual([]);
    expect(get.mock.calls.at(-1)?.[0]).toBe('/api/v1/automations/a1/checks');
    respond({ pages: [], automations: [mine] });
    await expect(fetchStatusEvents.fetch(context, {})).rejects.toThrow(/sync-rules/);
  });

  it('fails when the status automation is paused, since it records nothing', async () => {
    respond({ pages: [], automations: [{ ...statusAutomation, status: 'paused' }] });
    await expect(fetchStatusEvents.fetch(context, {})).rejects.toThrow(/is paused.*sync-rules/);
    await expect(fetchStatusEvents.fetch(context, {})).rejects.toThrow(NotSetUpError);
  });

  it('finds the status automation past the first page of automations', async () => {
    get.mockImplementation(async (path: string, query: { cursor?: string }) => {
      if (path !== '/api/v1/automations') return { checks: [], nextCursor: null };
      return query.cursor
        ? { automations: [statusAutomation], nextCursor: null }
        : { automations: [{ id: 'other', name: 'Mine', status: 'active' }], nextCursor: 'p2' };
    });
    expect(await fetchStatusEvents.fetch(context, {})).toEqual([]);
    expect(get).toHaveBeenNthCalledWith(2, '/api/v1/automations', expect.objectContaining({ cursor: 'p2' }), expect.anything());
    expect(get).toHaveBeenLastCalledWith('/api/v1/automations/a1/checks', expect.anything(), expect.anything());
  });
});
