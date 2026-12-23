import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  listFindingScopes: vi.fn(),
  listEventScopes: vi.fn(),
  findLatestSweepsPerKind: vi.fn(),
  findFirstGoodSweeps: vi.fn(),
  findLatestSnapshot: vi.fn(),
  listAdSetNames: vi.fn(),
  listJobCosts: vi.fn(),
  findLastFailedJob: vi.fn(),
  findLatestSweepJob: vi.fn(),
  readSweepOrders: vi.fn(),
  readFirstOrders: vi.fn(),
  findRulesSetup: vi.fn(),
  findOwnRuleIds: vi.fn(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ fake: true }) }));
vi.mock('@madison/core/ads', () => ({ listAdSetNames: h.listAdSetNames }));
vi.mock('../repositories/findings.repository', () => ({ listFindingScopes: h.listFindingScopes }));
vi.mock('../repositories/events.repository', () => ({ listEventScopes: h.listEventScopes }));
vi.mock('../repositories/snapshots.repository', () => ({ findLatestSnapshot: h.findLatestSnapshot }));
vi.mock('../repositories/sweeps.repository', () => ({
  findLatestSweepsPerKind: h.findLatestSweepsPerKind,
  findFirstGoodSweeps: h.findFirstGoodSweeps,
}));
vi.mock('../repositories/sweep-orders', async (original) => ({
  ...(await original<object>()),
  readSweepOrders: h.readSweepOrders,
  readFirstOrders: h.readFirstOrders,
}));
vi.mock('../repositories/rules-setup.repository', () => ({ findRulesSetup: h.findRulesSetup }));
vi.mock('../repositories/own-rules.repository', async (original) => ({
  ...(await original<object>()),
  findOwnRuleIds: h.findOwnRuleIds,
}));
vi.mock('../repositories/agent-jobs.repository', () => ({
  listJobCosts: h.listJobCosts,
  findLastFailedJob: h.findLastFailedJob,
  findLatestSweepJob: h.findLatestSweepJob,
}));

import { companyConfig } from '../company-config';
import { parseCompanyConfig } from '../company-schema';
import { listFeed } from '../feed/list-feed';
import { runInWorkspaceContext } from '../workspace-context-store';

const NOW = new Date('2026-10-08T17:30:00Z');
const sweepRow = (overrides: Record<string, unknown>) => ({
  id: 's1',
  kind: 'hourly',
  trigger: 'cron',
  customerId: '1234567890',
  startedAt: NOW,
  finishedAt: NOW,
  status: 'ok',
  summary: null,
  report: null,
  error: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
const campaign = (id: string, status: string) => ({ id, name: `Campaign named ${id}`, status });

beforeEach(() => {
  vi.resetAllMocks();
  h.listFindingScopes.mockResolvedValue([
    { campaignId: 'c1', campaignName: 'Bike bags', adGroupId: 'g1', adGroupName: null },
    { campaignId: 'c1', campaignName: 'Bike bags', adGroupId: 'g2', adGroupName: 'Saddles' },
    { campaignId: 'c2', campaignName: null, adGroupId: null, adGroupName: null },
  ]);
  h.listAdSetNames.mockResolvedValue(new Map([['g1', 'Rivals - Contoso']]));
  h.findLatestSweepsPerKind.mockResolvedValue({ latest: { hourly: sweepRow({ status: 'running' }) }, finished: {} });
  h.listEventScopes.mockResolvedValue([]);
  h.listJobCosts.mockResolvedValue([{ kind: 'hourly-triage', jobs: 2, costUsd: 0.08 }]);
  h.findLastFailedJob.mockResolvedValue(null);
  h.findLatestSweepJob.mockResolvedValue(null);
  h.readSweepOrders.mockResolvedValue({});
  h.readFirstOrders.mockResolvedValue({});
  h.findFirstGoodSweeps.mockResolvedValue(new Map());
  h.findRulesSetup.mockResolvedValue(null);
  h.findOwnRuleIds.mockResolvedValue(null);
  h.findLatestSnapshot.mockResolvedValue({
    id: 'snap',
    takenAt: NOW,
    payload: { campaigns: [campaign('c1', 'ENABLED'), campaign('c2', 'ENABLED'), campaign('c3', 'PAUSED')] },
  });
});

afterEach(() => vi.unstubAllEnvs());

describe('listFeed', () => {
  it('reads every account by default with Google first, and only the Meta one when Meta is picked', async () => {
    const both = await listFeed({ workspaceId: 'zernio', now: NOW });
    expect(both.accounts.map((account) => [account.platform, account.customerId])).toEqual([
      ['google', '1234567890'],
      ['meta', 'act_1234567890'],
    ]);
    expect(both.customerId).toBe('1234567890');
    h.findLatestSweepsPerKind.mockClear();
    const meta = await listFeed({ workspaceId: 'zernio', platform: 'meta', now: NOW });
    expect(h.findLatestSweepsPerKind).toHaveBeenCalledTimes(1);
    expect(h.findLatestSweepsPerKind).toHaveBeenCalledWith({ fake: true }, { workspaceId: 'zernio', customerId: 'act_1234567890' });
    expect(meta).toMatchObject({
      customerId: 'act_1234567890',
      timeZone: 'America/New_York',
      currency: 'EUR',
      accounts: [{ platform: 'meta' }],
    });
    expect(meta.status.checks.find((c) => c.key === 'budget-limited')?.state).toBe('not-used');
    expect(both.status.checks.find((c) => c.key === 'budget-limited')?.state).toBe('not-run');
  });
  it('names the campaigns and ad groups to filter by, asking the ads sync only for ad groups stored without a name', async () => {
    const feed = await listFeed({ workspaceId: 'zernio', now: NOW });
    expect(h.listAdSetNames).toHaveBeenCalledWith({
      accountId: '65f000000000000000000a01',
      platformAdAccountId: '1234567890',
      platformAdSetIds: ['g1'],
    });
    expect(feed.scopes).toEqual({
      campaigns: [
        { id: 'c1', name: 'Bike bags' },
        { id: 'c2', name: 'Campaign named c2' },
      ],
      adGroups: [
        { id: 'g1', name: 'Rivals - Contoso', campaignId: 'c1' },
        { id: 'g2', name: 'Saddles', campaignId: 'c1' },
      ],
    });
  });
  it('also offers the campaigns and ad groups that only an account change names', async () => {
    h.listEventScopes.mockResolvedValue([
      { campaignId: 'c3', adGroupId: 'g3' },
      { campaignId: 'c1', adGroupId: 'g2' },
    ]);
    h.listAdSetNames.mockResolvedValue(new Map([['g3', 'Saddles DE']]));
    const feed = await listFeed({ workspaceId: 'zernio', now: NOW });
    expect(h.listAdSetNames).toHaveBeenCalledWith(expect.objectContaining({ platformAdSetIds: ['g1', 'g3'] }));
    expect(feed.scopes.campaigns.map((c) => c.name)).toEqual(['Bike bags', 'Campaign named c2', 'Campaign named c3']);
    expect(feed.scopes.adGroups).toContainEqual({ id: 'g3', name: 'Saddles DE', campaignId: 'c3' });
    expect(feed.scopes.adGroups).toContainEqual({ id: 'g2', name: 'Saddles', campaignId: 'c1' });
  });
  it('reports what Madison watches and when it runs next, in the account time zone and currency', async () => {
    const feed = await listFeed({ workspaceId: 'zernio', now: NOW });
    expect(feed.status.campaignsWatched).toBe(2);
    expect(feed.status.kinds.hourly).toMatchObject({ running: true, nextAt: '2026-10-08T18:07:00.000Z' });
    expect(feed.status.checks.every((c) => c.state === 'not-run')).toBe(true);
    expect(feed).toMatchObject({ timeZone: 'Europe/Berlin', currency: 'EUR' });
    expect(feed.status.jobs).toEqual({ last24h: { count: 2, costUsd: 0.08 }, last30d: { count: 2, costUsd: 0.08 }, lastFailed: null });
  });
  it("in the cloud, says the next runs of the workspace's own schedule, at the hour that its scheduler sends them", async () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    const company = parseCompanyConfig({
      raw: { ...companyConfig(), workspace: { id: 'w1' }, schedules: { timeZone: 'Europe/Madrid' } },
      source: 'the settings of the test',
    });
    const now = new Date('2026-12-21T10:30:00Z');
    const feed = await runInWorkspaceContext({ workspaceId: 'w1', company, zernioKey: null }, () => listFeed({ workspaceId: 'w1', now }));
    // 06:20 in Madrid is 05:20 UTC: sent at 05:00. The service's own default would say 06:20 UTC.
    expect(Object.values(feed.status.kinds).map(({ nextAt }) => nextAt)).toEqual([
      '2026-12-21T11:00:00.000Z',
      '2026-12-22T05:00:00.000Z',
      '2026-12-28T05:00:00.000Z',
    ]);
  });
  describe('the check that a new person waits for', () => {
    const ORDER = { 'hourly:1234567890': '2026-10-08T17:00:00.000Z' };
    const runs = (byAccount: Record<string, object>) =>
      h.findLatestSweepsPerKind.mockImplementation(async (_db: unknown, { customerId }: { customerId: string }) => ({
        latest: {},
        finished: {},
        ...byAccount[customerId],
      }));
    const read = async (platform?: 'google' | 'meta') => {
      const { status } = await listFeed({ workspaceId: 'zernio', platform, now: NOW });
      return [status.firstCheck, ...Object.values(status.kinds).map((kind) => kind.running)];
    };
    const GOOGLE = '1234567890';
    const META = 'act_1234567890';
    const row = (over: Record<string, unknown>) => ({ hourly: sweepRow(over) });
    const FAILED = row({ status: 'failed', error: 'Zernio 500', startedAt: new Date('2026-10-08T17:20:00Z') });

    it('waits on the cloud queue: it runs, on that account and in the view of both', async () => {
      runs({});
      h.readSweepOrders.mockResolvedValue(ORDER);
      vi.stubEnv('MADISON_MODE', 'cloud');
      const company = parseCompanyConfig({ raw: { ...companyConfig(), workspace: { id: 'zernio' } }, source: 'the settings of the test' });
      const inCloud = (platform?: 'google' | 'meta') =>
        runInWorkspaceContext({ workspaceId: 'zernio', company, zernioKey: null }, () => read(platform));
      expect(await inCloud('google')).toEqual(['running', true, false, false]);
      expect(await inCloud('meta')).toEqual(['none', false, false, false]);
      expect(await inCloud()).toEqual(['running', true, false, false]);
      expect(h.readFirstOrders).not.toHaveBeenCalled();
    });

    it('starts just after the set-up of a self-hosted install, which has no queue', async () => {
      runs({});
      expect(await read()).toEqual(['none', false, false, false]);
      h.readFirstOrders.mockResolvedValue(ORDER);
      expect(await read()).toEqual(['running', true, false, false]);
      expect(h.readFirstOrders).toHaveBeenCalledWith({ fake: true }, { workspaceId: 'zernio', customerIds: [GOOGLE, META], now: NOW });
      expect(h.readSweepOrders).not.toHaveBeenCalled();
    });

    it('runs, fails, runs again and ends well: only then is it done, and stays so when a later one fails', async () => {
      const hourly = async (over: object) => {
        runs({ [GOOGLE]: over });
        return (await read('google'))[0];
      };
      expect(await hourly({ latest: row({ status: 'running' }) })).toBe('running');
      expect(await hourly({ latest: FAILED, finished: FAILED })).toBe('failed');
      expect(await hourly({ latest: row({ status: 'running' }), finished: FAILED })).toBe('running');
      // It ended well after the look for the first good one.
      expect(await hourly({ latest: row({}), finished: row({}) })).toBe('done');
      // Whatever the rows of the last days say.
      h.findFirstGoodSweeps.mockResolvedValue(new Map([[GOOGLE, new Date('2026-08-01T00:00:00Z')]]));
      expect(await hourly({ latest: FAILED, finished: FAILED })).toBe('done');
      expect(await hourly({ latest: row({ status: 'running' }), finished: FAILED })).toBe('done');
    });

    it('of two accounts: it runs until both have ended, and one that ended well is enough', async () => {
      const DONE = { latest: row({}), finished: row({}) };
      h.findFirstGoodSweeps.mockResolvedValue(new Map([[GOOGLE, new Date('2026-10-08T17:25:00Z')]]));
      runs({ [GOOGLE]: DONE, [META]: { latest: row({ status: 'running' }) } });
      expect(await read()).toEqual(['running', true, false, false]);
      runs({ [GOOGLE]: DONE, [META]: { latest: FAILED, finished: FAILED } });
      expect(await read()).toEqual(['done', false, false, false]);
      h.findFirstGoodSweeps.mockResolvedValue(new Map());
      runs({ [GOOGLE]: { latest: FAILED, finished: FAILED } });
      expect(await read()).toEqual(['failed', false, false, false]);
    });

    it('is no first one for a person who has had results, of an account that came later or in the place of another', async () => {
      const said = async (platform?: 'google' | 'meta') => {
        const { status } = await listFeed({ workspaceId: 'zernio', platform, now: NOW });
        return [status.firstCheck, status.hadResults];
      };
      const old = new Date('2026-10-01T00:00:00Z');
      runs({ [GOOGLE]: { latest: row({}), finished: row({}) }, [META]: { latest: row({ status: 'running' }) } });
      h.findFirstGoodSweeps.mockResolvedValue(new Map([[GOOGLE, old]]));
      expect(await said()).toEqual(['done', true]);
      expect(await said('meta')).toEqual(['running', true]);
      // The account with the results was replaced: nobody has checked the ads in view.
      h.findFirstGoodSweeps.mockResolvedValue(new Map([['999', old]]));
      runs({ [GOOGLE]: { latest: row({ status: 'running' }) } });
      expect(await said()).toEqual(['running', true]);
      runs({ [GOOGLE]: { latest: FAILED, finished: FAILED } });
      expect(await said()).toEqual(['failed', true]);
      // Results of this hour only: still a new person.
      h.findFirstGoodSweeps.mockResolvedValue(new Map([[GOOGLE, new Date(NOW.getTime() - 60_000)]]));
      expect(await said()).toEqual(['done', false]);
    });
  });
  describe('the ad accounts that no check of Madison watches', () => {
    const GOOGLE = '1234567890';
    const META = 'act_1234567890';
    const HOURLY = ['spend-pace', 'zero-delivery', 'cpc-blowout'];
    /** The last hourly check, which ended ten minutes ago: what it said of each check, and which ran. */
    const ended = (skipReasons: Record<string, string>, ran: string[] = []) => {
      const checks = Object.fromEntries([...ran.map((key) => [key, 'ran']), ...Object.keys(skipReasons).map((key) => [key, 'skipped'])]);
      const startedAt = new Date(NOW.getTime() - 10 * 60_000);
      return { finished: { hourly: sweepRow({ startedAt, summary: { checks, counts: {}, sources: {}, skipReasons } }) } };
    };
    /** No hourly numbers at Zernio, and nothing is made: the hourly rules are "not available", the rest is missing. */
    const NOTHING = ended({ ...Object.fromEntries(HOURLY.map((key) => [key, 'not-available'])), 'status-flip': 'rule-missing' }, [
      'user-rule',
    ]);
    const WATCHED = ended(Object.fromEntries(HOURLY.map((key) => [key, 'not-available'])), ['status-flip', 'user-rule']);
    const read = async (byAccount: Record<string, object>, rows: Record<string, object> = {}) => {
      h.findLatestSweepsPerKind.mockImplementation(async (_db: unknown, { customerId }: { customerId: string }) => ({
        latest: {},
        finished: {},
        ...byAccount[customerId],
      }));
      h.findRulesSetup.mockImplementation(async (_db: unknown, { customerId }: { customerId: string }) => rows[customerId] ?? null);
      return (await listFeed({ workspaceId: 'zernio', now: NOW })).status.unwatched;
    };
    const minutes = (count: number) => new Date(NOW.getTime() + count * 60_000);

    it('are none while one check works, and when Zernio only has no hourly numbers', async () => {
      expect(await read({ [GOOGLE]: WATCHED, [META]: WATCHED })).toBeNull();
      expect(await read({ [GOOGLE]: ended(Object.fromEntries(HOURLY.map((key) => [key, 'not-available']))) })).toBeNull();
      // Nothing ran yet: that is the first check, which has its own words.
      expect(await read({})).toBeNull();
      expect(h.findRulesSetup).not.toHaveBeenCalled();
    });

    it('are no reason to call an alert missing that Madison adds itself: the page says it before the next check', async () => {
      vi.stubEnv('MADISON_MODE', 'cloud');
      const company = parseCompanyConfig({ raw: { ...companyConfig(), workspace: { id: 'zernio' } }, source: 'the settings of the test' });
      h.findOwnRuleIds.mockResolvedValue({ r1: 'cpc-drift', r2: 'spend-pace (budget change)' });
      const old = ended(Object.fromEntries(HOURLY.map((key) => [key, 'rule-missing'])), ['status-flip', 'user-rule']);
      const { status } = await runInWorkspaceContext({ workspaceId: 'zernio', company, zernioKey: null }, async () => {
        const made = { state: 'ready', made: 8, failures: 0, problem: null };
        expect(await read({ [GOOGLE]: old, [META]: old }, { [GOOGLE]: made, [META]: made })).toBeNull();
        return listFeed({ workspaceId: 'zernio', platform: 'google', now: NOW });
      });
      expect(status.checks.filter(({ state }) => state === 'not-set-up')).toEqual([]);
      const zero = status.checks.find(({ key }) => key === 'zero-delivery');
      expect(zero).toMatchObject({ state: 'not-run', reason: 'Madison adds this alert by itself.' });
    });

    it('are those with nothing made, also when a rule of a person works, with the reason of the last try', async () => {
      const failed = { state: 'failed', problem: 'Madison may not.', updatedAt: NOW };
      expect(await read({ [GOOGLE]: NOTHING, [META]: NOTHING }, { [META]: failed })).toEqual({
        state: 'missing',
        platforms: ['google', 'meta'],
        checked: [],
        problem: 'Madison may not.',
      });
      expect(await read({ [GOOGLE]: WATCHED, [META]: NOTHING })).toEqual({
        state: 'missing',
        platforms: ['meta'],
        checked: ['google'],
        problem: null,
      });
    });

    it.each([
      ['a run makes it now', { state: 'making', lockedUntil: minutes(5), updatedAt: NOW }, 'making'],
      ['the run that made it stopped', { state: 'making', lockedUntil: minutes(-1), updatedAt: NOW }, 'missing'],
      ['made after the last check', { state: 'ready', updatedAt: minutes(-2) }, 'made'],
      ['made before the last check, and gone since', { state: 'ready', updatedAt: minutes(-30) }, 'missing'],
    ])('%s', async (_name, row, state) => {
      const unwatched = await read({ [GOOGLE]: NOTHING, [META]: WATCHED }, { [GOOGLE]: row });
      expect(unwatched).toMatchObject({ state, platforms: ['google'] });
      expect(unwatched?.gone).toBe(row.state === 'ready' && state === 'missing' ? true : undefined);
    });

    it('are none for one hourly check that was cut short, but after a try that failed', async () => {
      const daily = sweepRow({
        kind: 'daily',
        startedAt: minutes(-600),
        summary: { checks: {}, counts: {}, sources: {}, skipReasons: { 'cpc-drift': 'rule-missing' } },
      });
      const cut = { finished: { hourly: sweepRow({ status: 'failed', startedAt: minutes(-10), summary: null }), daily } };
      expect(await read({ [GOOGLE]: cut }, { [GOOGLE]: { state: 'ready', updatedAt: minutes(-9_000) } })).toBeNull();
      expect(await read({ [GOOGLE]: cut })).toBeNull();
      const failed = { state: 'failed', problem: 'Madison may not.', updatedAt: NOW };
      expect(await read({ [GOOGLE]: cut }, { [GOOGLE]: failed })).toMatchObject({ state: 'missing', problem: 'Madison may not.' });
    });

    it('are those whose alerts are gone since the last good weekly check', async () => {
      const weekly = sweepRow({
        kind: 'weekly',
        startedAt: minutes(-4_000),
        summary: { checks: { 'search-term-waste': 'ran', 'keyword-waste': 'ran' }, counts: {}, sources: {} },
      });
      expect(await read({ [GOOGLE]: { finished: { ...NOTHING.finished, weekly } } })).toMatchObject({
        state: 'missing',
        platforms: ['google'],
      });
    });
  });
  it('lists the sources the latest finished run of each kind could not read', async () => {
    const daily = sweepRow({
      kind: 'daily',
      summary: {
        checks: {},
        counts: {},
        sources: { 'campaign-economics': { status: 'ok' }, 'impression-share-week': { status: 'failed', error: 'Google Ads 400' } },
      },
    });
    h.findLatestSweepsPerKind.mockResolvedValue({ latest: { daily }, finished: { daily } });
    const feed = await listFeed({ workspaceId: 'zernio', now: NOW });
    expect(feed.status.failedSources).toEqual([
      { kind: 'daily', source: 'impression-share-week', reason: 'Could not read the weekly impression share.' },
    ]);
  });
  it("says how Madison's latest review of each kind of sweep ended, and nothing before her first", async () => {
    h.findLatestSweepJob.mockImplementation(async (_db: unknown, { kind }: { kind: string }) =>
      kind === 'daily-review'
        ? {
            id: 'j1',
            kind,
            status: 'invalid-result',
            finishedAt: NOW,
            outcome: { stored: 0, items: 0, skipped: 0, error: 'invalid_result: agent output does not fit' },
          }
        : null,
    );
    const feed = await listFeed({ workspaceId: 'zernio', now: NOW });
    expect(h.findLatestSweepJob).toHaveBeenCalledWith(
      { fake: true },
      { workspaceId: 'zernio', customerId: '1234567890', kind: 'weekly-review' },
    );
    expect(feed.status.kinds.daily.lastJob).toEqual({
      kind: 'daily-review',
      status: 'invalid-result',
      error:
        "Madison's answer named something that was not in the run's data (a campaign or a finding she was not given), so nothing was stored.",
      finishedAt: NOW.toISOString(),
    });
    expect(feed.status.kinds.hourly.lastJob).toBeNull();
  });
});
