import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  listFindingScopes: vi.fn(),
  listEventScopes: vi.fn(),
  findLatestSweepsPerKind: vi.fn(),
  findFirstGoodSweeps: vi.fn(),
  hasJudgedDaily: vi.fn(),
  findLatestSnapshot: vi.fn(),
  listAdSetNames: vi.fn(),
  listJobCosts: vi.fn(),
  findLastFailedJob: vi.fn(),
  findLatestSweepJob: vi.fn(),
  readSweepOrders: vi.fn(),
  readFirstOrders: vi.fn(),
  findRulesSetup: vi.fn(),
  findOwnRuleIds: vi.fn(),
  findOwnRules: vi.fn(),
  readLoginSight: vi.fn(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ fake: true }) }));
vi.mock('@madison/core/ads', () => ({ listAdSetNames: h.listAdSetNames }));
vi.mock('../repositories/findings.repository', () => ({ listFindingScopes: h.listFindingScopes }));
vi.mock('../repositories/events.repository', () => ({ listEventScopes: h.listEventScopes }));
vi.mock('../repositories/snapshots.repository', () => ({ findLatestSnapshot: h.findLatestSnapshot }));
vi.mock('../repositories/sweeps.repository', () => ({
  findLatestSweepsPerKind: h.findLatestSweepsPerKind,
  findFirstGoodSweeps: h.findFirstGoodSweeps,
  hasJudgedDaily: h.hasJudgedDaily,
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
  findOwnRules: h.findOwnRules,
}));
vi.mock('../repositories/login-rules.repository', async (original) => ({
  ...(await original<object>()),
  readLoginSight: h.readLoginSight,
}));
vi.mock('../repositories/agent-jobs.repository', () => ({
  listJobCosts: h.listJobCosts,
  findLastFailedJob: h.findLastFailedJob,
  findLatestSweepJob: h.findLatestSweepJob,
}));

import { companyConfig } from '../company-config';
import { parseCompanyConfig } from '../company-schema';
import { listFeed } from '../feed/list-feed';
import { madisonConfig } from '../config';
import { CHECKS_BY_KIND } from '../detectors';
import { checkOf, madisonRules } from '../rules/definitions';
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
  h.hasJudgedDaily.mockResolvedValue(false);
  h.findRulesSetup.mockResolvedValue(null);
  h.findOwnRuleIds.mockResolvedValue(null);
  h.findOwnRules.mockResolvedValue(null);
  h.readLoginSight.mockResolvedValue({ seen: null, none: null });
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
  it('in the cloud, says that a daily check still comes after its hour, until it began', async () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    const nextDaily = async (now: string, startedAt: string | null, { enabled = true } = {}) => {
      const raw = companyConfig();
      const accounts = raw.accounts!.map((account) => ({ ...account, enabled }));
      const company = parseCompanyConfig({ raw: { ...raw, accounts, workspace: { id: 'w1' } }, source: 'the settings of the test' });
      h.findLatestSweepsPerKind.mockResolvedValue({
        latest: startedAt ? { daily: sweepRow({ kind: 'daily', startedAt: new Date(startedAt) }) } : {},
        finished: {},
      });
      const feed = await runInWorkspaceContext({ workspaceId: 'w1', company, zernioKey: null }, () =>
        listFeed({ workspaceId: 'w1', now: new Date(now) }),
      );
      return feed.status.kinds.daily.nextAt;
    };
    const [today, tomorrow] = ['2026-12-21T06:00:00.000Z', '2026-12-22T06:00:00.000Z'];
    const yesterday = '2026-12-20T06:12:00Z';
    expect(await nextDaily('2026-12-21T05:59:00Z', yesterday)).toBe(today);
    expect(await nextDaily('2026-12-21T06:00:30Z', yesterday)).toBe(today);
    expect(await nextDaily('2026-12-21T11:40:00Z', yesterday)).toBe(today);
    expect(await nextDaily('2026-12-21T11:40:00Z', '2026-12-21T11:39:00Z')).toBe(tomorrow);
    // No check comes for an ad account that is switched off, also when one waited for its turn.
    expect(await nextDaily('2026-12-21T11:40:00Z', yesterday, { enabled: false })).toBeNull();
    // It did not come in the time that it has, or the ad account is new.
    expect(await nextDaily('2026-12-21T18:00:00Z', yesterday)).toBe(tomorrow);
    expect(await nextDaily('2026-12-21T11:40:00Z', null)).toBe(tomorrow);
    // The hour was moved after the check of that day: nothing was sent for the new hour.
    expect(await nextDaily('2026-12-21T11:40:00Z', '2026-12-21T01:12:00Z')).toBe(tomorrow);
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

    /** The feed of both ad accounts with only one switched on. */
    const onlyOn = (platform: 'google' | 'meta', view?: 'google' | 'meta') => {
      const raw = companyConfig();
      const accounts = raw.accounts!.map((account) => ({ ...account, enabled: account.platform === platform }));
      const company = parseCompanyConfig({ raw: { ...raw, accounts, workspace: { id: 'zernio' } }, source: 'the settings of the test' });
      return runInWorkspaceContext({ workspaceId: 'zernio', company, zernioKey: null }, () =>
        listFeed({ workspaceId: 'zernio', platform: view, now: NOW }),
      );
    };

    it('is not the one of an ad account that is switched off, however good that was', async () => {
      h.findFirstGoodSweeps.mockResolvedValue(new Map([[GOOGLE, new Date('2026-10-01T00:00:00Z')]]));
      const DONE = { latest: row({}), finished: row({}) };
      runs({ [GOOGLE]: DONE, [META]: { latest: FAILED, finished: FAILED } });
      expect((await onlyOn('meta')).status.firstCheck).toBe('failed');
      runs({ [GOOGLE]: DONE });
      expect((await onlyOn('meta')).status.firstCheck).toBe('none');
    });

    it('starts none on an ad account that is switched off', async () => {
      runs({});
      const feed = await onlyOn('google');
      expect(feed.accounts.map(({ firstCheck }) => firstCheck)).toEqual(['none', 'off']);
      expect(h.readFirstOrders.mock.calls[0]![1]).toMatchObject({ customerIds: [GOOGLE] });
    });

    it('is planned at no time on an ad account that is switched off, and the page has the time of the other one', async () => {
      runs({});
      const nextOf = async (on: 'google' | 'meta', platform?: 'google' | 'meta') => (await onlyOn(on, platform)).status.kinds.hourly.nextAt;
      expect(await nextOf('meta', 'google')).toBeNull();
      expect(await nextOf('meta', 'meta')).not.toBeNull();
      expect(await nextOf('meta')).not.toBeNull();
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
      const each = async () =>
        (await listFeed({ workspaceId: 'zernio', now: NOW })).accounts.map(({ firstCheck, running }) => [firstCheck, ...running]);
      h.findFirstGoodSweeps.mockResolvedValue(new Map([[GOOGLE, new Date('2026-10-08T17:25:00Z')]]));
      runs({ [GOOGLE]: DONE, [META]: { latest: row({ status: 'running' }) } });
      expect(await read()).toEqual(['running', true, false, false]);
      expect(await each()).toEqual([['done'], ['running', 'hourly']]);
      runs({ [GOOGLE]: DONE, [META]: { latest: FAILED, finished: FAILED } });
      expect(await read()).toEqual(['done', false, false, false]);
      expect(await each()).toEqual([['done'], ['failed']]);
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

    it('says of no alert that Madison adds it, on a login where the last check found none of the others', async () => {
      vi.stubEnv('MADISON_MODE', 'cloud');
      const company = parseCompanyConfig({ raw: { ...companyConfig(), workspace: { id: 'zernio' } }, source: 'the settings of the test' });
      h.findOwnRuleIds.mockResolvedValue({ r1: 'cpc-drift', r2: 'spend-pace (budget change)' });
      h.readLoginSight.mockImplementation(async (_db: unknown, { socialAccountId }: { socialAccountId: string }) => ({
        seen: null,
        none: { login: socialAccountId },
      }));
      const old = ended(Object.fromEntries(HOURLY.map((key) => [key, 'rule-missing'])), ['status-flip', 'user-rule']);
      const { status } = await runInWorkspaceContext({ workspaceId: 'zernio', company, zernioKey: null }, async () => {
        const made = { state: 'ready', made: 8, failures: 0, problem: null };
        await read({ [GOOGLE]: old, [META]: old }, { [GOOGLE]: made, [META]: made });
        return listFeed({ workspaceId: 'zernio', platform: 'google', now: NOW });
      });
      expect(status.checks.find(({ key }) => key === 'zero-delivery')).toMatchObject({ state: 'not-set-up' });
      expect(JSON.stringify(status)).not.toContain('adds this alert');
    });

    it('never read the note of the login on an own server, so a read that fails takes no page down', async () => {
      h.findOwnRuleIds.mockResolvedValue({ r1: 'cpc-drift', r2: 'spend-pace (budget change)' });
      h.readLoginSight.mockRejectedValue(new Error('the database does not answer'));
      const old = ended(Object.fromEntries(HOURLY.map((key) => [key, 'rule-missing'])), ['status-flip', 'user-rule']);
      const made = { state: 'ready', made: 8, failures: 0, problem: null };
      await read({ [GOOGLE]: old, [META]: old }, { [GOOGLE]: made, [META]: made });
      const { status } = await listFeed({ workspaceId: 'zernio', platform: 'google', now: NOW });
      expect(status.checks.find(({ key }) => key === 'zero-delivery')).toMatchObject({ state: 'not-set-up' });
      expect(h.readLoginSight).not.toHaveBeenCalled();
    });

    it('are not there for alerts that Madison adds itself, and the page says why they wait, in the words of now', async () => {
      vi.stubEnv('MADISON_MODE', 'cloud');
      const company = parseCompanyConfig({ raw: { ...companyConfig(), workspace: { id: 'zernio' } }, source: 'the settings of the test' });
      h.findOwnRuleIds.mockResolvedValue({ r1: 'cpc-drift', r2: 'spend-pace (budget change)' });
      const old = ended({ 'spend-pace': 'rule-comes', 'zero-delivery': 'rule-comes' }, ['status-flip', 'user-rule']);
      const { status } = await runInWorkspaceContext({ workspaceId: 'zernio', company, zernioKey: null }, async () => {
        const made = { state: 'ready', made: 8, failures: 0, problem: 'Madison may only read.' };
        expect(await read({ [GOOGLE]: old, [META]: old }, { [GOOGLE]: made, [META]: made })).toBeNull();
        return listFeed({ workspaceId: 'zernio', platform: 'google', now: NOW });
      });
      expect(status.checks.filter(({ state }) => state === 'not-set-up')).toEqual([]);
      const zero = status.checks.find(({ key }) => key === 'zero-delivery');
      expect(zero).toMatchObject({
        state: 'not-run',
        reason: 'Madison can only view your ads. An owner can allow changes in Settings, then Madison adds this alert.',
      });
    });

    it('says that an alert is turned off or deleted when one of its rules is gone and Madison adds the others itself', async () => {
      vi.stubEnv('MADISON_MODE', 'cloud');
      const company = parseCompanyConfig({ raw: { ...companyConfig(), workspace: { id: 'zernio' } }, source: 'the settings of the test' });
      const ruleChecks = { r1: 'cpc-drift', r2: 'spend-pace (budget change)' };
      h.findOwnRuleIds.mockResolvedValue(ruleChecks);
      h.findOwnRules.mockResolvedValue({ ruleChecks, updatedAt: minutes(-60) });
      const reasons = { 'spend-pace': 'rule-missing', 'zero-delivery': 'rule-comes', 'cpc-blowout': 'not-made' };
      const daily = sweepRow({
        kind: 'daily',
        startedAt: minutes(-10),
        summary: { checks: { 'cpc-drift': 'ran' }, counts: {}, sources: {} },
      });
      const paceOf = async (ran: string[], said: Record<string, string> = reasons, failures = 0) => {
        const left = Object.fromEntries(Object.entries(said).filter(([key]) => !ran.includes(key)));
        const finished = { ...ended(left, ['user-rule', ...ran]).finished, daily };
        const { status } = await runInWorkspaceContext({ workspaceId: 'zernio', company, zernioKey: null }, async () => {
          const ready = { state: 'ready', made: 8, failures, problem: null, updatedAt: minutes(-60) };
          await read({ [GOOGLE]: { finished } }, { [GOOGLE]: ready });
          return listFeed({ workspaceId: 'zernio', platform: 'google', now: NOW });
        });
        return status.checks.find(({ key }) => key === 'spend-pace');
      };
      expect(await paceOf(['cpc-blowout'])).toMatchObject({
        state: 'not-set-up',
        reason: 'Turned off or deleted in Zernio.',
        gone: true,
      });
      // No other alert worked in that run: Zernio can also have hidden them all.
      const alone = await paceOf([]);
      expect(alone).toMatchObject({ state: 'not-set-up' });
      expect(alone).not.toHaveProperty('gone');
      // The tries to add the others were used up at that check, so it called them missing too. Nobody deleted the one that was made.
      const usedUp = { 'spend-pace': 'rule-missing', 'cpc-blowout': 'not-made' };
      const before = await paceOf(['zero-delivery'], usedUp, 99);
      expect(before).toMatchObject({ state: 'not-set-up' });
      expect(before).not.toHaveProperty('gone');
      // A person repaired the right since: Madison tries again.
      const since = await paceOf(['zero-delivery'], usedUp, 1);
      expect(since).toMatchObject({ state: 'not-run', reason: 'Madison adds this alert by itself.' });
      expect(since).not.toHaveProperty('gone');
    });

    it('are told also on a self-hosted Madison whose update did not finish, with no table of its own alerts', async () => {
      const noTable = new Error('Failed query', { cause: Object.assign(new Error('no such relation'), { code: '42P01' }) });
      const missing = Object.fromEntries([...HOURLY, 'status-flip'].map((key) => [key, 'rule-missing']));
      for (const read of [h.findOwnRuleIds, h.findOwnRules]) read.mockRejectedValue(noTable);
      expect(await read({ [GOOGLE]: ended(missing) })).toMatchObject({ state: 'missing', problem: null });
      // Any other fault of the database is one.
      for (const read of [h.findOwnRuleIds, h.findOwnRules]) read.mockRejectedValue(new Error('connection lost'));
      await expect(read({ [GOOGLE]: ended(missing) })).rejects.toThrow('connection lost');
    });

    it('says of a check that a person turned its alerts off or deleted them, only when Madison made all of them before that run', async () => {
      let gaps = ended({ 'zero-delivery': 'rule-missing' }, ['spend-pace', 'cpc-blowout', 'status-flip', 'user-rule']);
      const goneOf = async (ruleChecks: Record<string, string>, madeAt = minutes(-60)) => {
        h.findOwnRules.mockResolvedValue({ ruleChecks, updatedAt: madeAt });
        await read({ [GOOGLE]: gaps });
        const { status } = await listFeed({ workspaceId: 'zernio', platform: 'google', now: NOW });
        return status.checks.flatMap(({ key, gone }) => (gone ? [key] : []));
      };
      expect(await goneOf({})).toEqual([]);
      const zero = madisonRules(madisonConfig()).filter(({ checkKey }) => checkKey === 'zero-delivery');
      expect(zero.length).toBeGreaterThan(0);
      const ids = Object.fromEntries(zero.map((rule, at) => [`r${at}`, checkOf(rule)]));
      expect(await goneOf(ids)).toEqual(['zero-delivery']);
      // Made after the run that missed them: nobody deleted them.
      expect(await goneOf(ids, minutes(-5))).toEqual([]);
      // No alert at all was there: Zernio says the same to a key that cannot see them.
      gaps = ended(Object.fromEntries(HOURLY.map((key) => [key, 'rule-missing'])), ['status-flip', 'user-rule']);
      expect(await goneOf(ids)).toEqual([]);
    });

    it('never asks a person to set up an alert that Madison does not make now, also when they had it once', async () => {
      const click = madisonRules(madisonConfig()).filter(({ checkKey }) => checkKey === 'cpc-blowout');
      const ruleChecks = Object.fromEntries(click.map((rule, at) => [`c${at}`, checkOf(rule)]));
      const clickPrice = async (ran: string[]) => {
        const missing = HOURLY.filter((key) => !ran.includes(key));
        const run = ended(Object.fromEntries(missing.map((key) => [key, 'rule-missing'])), [...ran, 'status-flip', 'user-rule']);
        h.findOwnRuleIds.mockResolvedValue(ruleChecks);
        h.findOwnRules.mockResolvedValue({ ruleChecks, updatedAt: minutes(-60) });
        await read({ [GOOGLE]: run });
        const { status } = await listFeed({ workspaceId: 'zernio', platform: 'google', now: NOW });
        return status.checks.find(({ key }) => key === 'cpc-blowout');
      };
      expect(await clickPrice([])).toMatchObject({ state: 'not-used', reason: 'Madison does not make this alert now.' });
      expect(await clickPrice(['zero-delivery'])).toMatchObject({ state: 'not-set-up', gone: true });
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
      ['the run that made it stopped', { state: 'making', lockedUntil: minutes(-1), updatedAt: minutes(-16) }, 'missing'],
      ['an order waits on the queue', { state: 'making', lockedUntil: minutes(-3), updatedAt: minutes(-2) }, 'making'],
      ['an order and the check after it are lost', { state: 'making', lockedUntil: minutes(-101), updatedAt: minutes(-100) }, 'missing'],
      ['made after the last check', { state: 'ready', updatedAt: minutes(-2) }, 'made'],
      ['made before the last check, and gone since', { state: 'ready', updatedAt: minutes(-30) }, 'missing'],
    ])('%s', async (_name, row, state) => {
      const unwatched = await read({ [GOOGLE]: NOTHING, [META]: WATCHED }, { [GOOGLE]: row });
      expect(unwatched).toMatchObject({ state, platforms: ['google'] });
      expect(unwatched?.gone).toBe(row.state === 'ready' && state === 'missing' ? true : undefined);
    });

    it('say that they were there before, also after a try that failed: the id of an alert stays', async () => {
      const failed = { state: 'failed', problem: 'Madison may not.', updatedAt: NOW };
      expect((await read({ [GOOGLE]: NOTHING }, { [GOOGLE]: failed }))?.gone).toBeUndefined();
      h.findOwnRuleIds.mockResolvedValue({ r1: 'cpa-high' });
      expect(await read({ [GOOGLE]: NOTHING }, { [GOOGLE]: failed })).toMatchObject({ state: 'missing', gone: true });
    });

    describe('after their alerts were made', () => {
      const gap = { 'status-flip': 'rule-missing', 'zero-delivery': 'rule-missing' };
      const alertsOf = (...checks: string[]) => [
        'status-flip',
        ...madisonRules(madisonConfig()).flatMap((rule) => (checks.includes(rule.checkKey) ? [checkOf(rule)] : [])),
      ];
      const ready = (madeAt: Date) => ({ state: 'ready', made: 9, failures: 0, problem: null, updatedAt: madeAt });
      /** The checks that the page calls "not set up", and the ones that wait for a run. */
      const said = async (run: object, madeAt: Date, { made = alertsOf('zero-delivery', 'cpc-drift'), at = NOW } = {}) => {
        const ruleChecks = Object.fromEntries(made.map((check, index) => [`r${index}`, check]));
        h.findOwnRules.mockResolvedValue({ ruleChecks, updatedAt: madeAt });
        await read({ [GOOGLE]: run }, { [GOOGLE]: ready(madeAt) });
        const { status } = await listFeed({ workspaceId: 'zernio', platform: 'google', now: at });
        const keys = (state: string) => status.checks.flatMap((check) => (check.state === state ? [check.key] : [])).sort();
        const isNew = status.checks.filter(({ reason }) => reason === 'This alert is new. The next check reads it.');
        return { missing: keys('not-set-up'), waiting: isNew.map(({ key }) => key).sort(), unwatched: status.unwatched?.state, status };
      };

      it('nothing is "not set up" and nothing counts as a check that did not run, until the next check', async () => {
        const after = await said(ended(gap), minutes(-5));
        expect(after).toMatchObject({ missing: [], waiting: ['status-flip', 'zero-delivery'], unwatched: 'made' });
      });

      it('an alert that the next check still misses is "not set up" again', async () => {
        const { missing, waiting } = await said(ended(gap), minutes(-30));
        expect(missing).toEqual(['status-flip', 'zero-delivery']);
        expect(waiting).toEqual([]);
      });

      it('an alert that was not made with the others stays "not set up"', async () => {
        const { missing, waiting } = await said(ended(gap), minutes(-5), { made: alertsOf('cpc-drift') });
        expect(missing).toEqual(['zero-delivery']);
        expect(waiting).toEqual(['status-flip']);
      });

      it('they are "not set up" again when the next check does not come: one hour after its time', async () => {
        // Made at 17:25: the next hourly check is due at 18:00 at the latest.
        const at = (iso: string) => said(ended(gap), minutes(-5), { at: new Date(iso) });
        const inTime = await at('2026-10-08T18:20:00Z');
        expect(inTime.missing).toEqual([]);
        expect(inTime.status.unwatched).not.toHaveProperty('late');
        const late = await at('2026-10-08T19:30:00Z');
        expect(late.missing).toEqual(['status-flip', 'zero-delivery']);
        // The title of the page reads this.
        expect(late.status.unwatched).toMatchObject({ state: 'made', late: true });
      });

      it('an alert that a person deleted is no new one', async () => {
        const run = ended({ 'zero-delivery': 'rule-missing' }, ['spend-pace', 'status-flip']);
        const madeAt = minutes(-5);
        const ruleChecks = Object.fromEntries(alertsOf('zero-delivery').map((check, index) => [`r${index}`, check]));
        // The ids are older than the run that missed the alert, and Madison added others after it.
        h.findOwnRules.mockResolvedValue({ ruleChecks, updatedAt: minutes(-60) });
        await read({ [GOOGLE]: run }, { [GOOGLE]: ready(madeAt) });
        const { status } = await listFeed({ workspaceId: 'zernio', platform: 'google', now: NOW });
        expect(status.checks.find(({ key }) => key === 'zero-delivery')).toMatchObject({ state: 'not-set-up', gone: true });
      });

      /** A workspace of the cloud, its ad accounts on or off, and the checks of all of them at the planned hours of UTC. */
      const inCloud = <T>(run: () => Promise<T>, { enabled = true } = {}) => {
        vi.stubEnv('MADISON_MODE', 'cloud');
        const raw = companyConfig();
        const accounts = raw.accounts!.map((account) => ({ ...account, enabled }));
        const schedules = { ...raw.schedules, timeZone: 'UTC', hourly: '0 * * * *', daily: '0 6 * * *' };
        const company = parseCompanyConfig({
          raw: { ...raw, accounts, schedules, workspace: { id: 'zernio' } },
          source: 'the settings of the test',
        });
        return runInWorkspaceContext({ workspaceId: 'zernio', company, zernioKey: null }, run);
      };

      it('in the cloud, a check can wait for its turn: 90 minutes for the hourly one, 12 hours for the daily one', async () => {
        const daily = sweepRow({
          kind: 'daily',
          startedAt: minutes(-300),
          summary: { checks: {}, counts: {}, sources: {}, skipReasons: { 'cpc-drift': 'rule-missing' } },
        });
        const run = { finished: { hourly: ended({ 'status-flip': 'rule-missing' }).finished.hourly, daily } };
        // Made at 17:25: the hourly check is planned at 18:00, the daily one at 06:00 of the next day.
        const missingAt = async (iso: string) => (await inCloud(() => said(run, minutes(-5), { at: new Date(iso) }))).missing;
        expect(await missingAt('2026-10-08T19:20:00Z')).toEqual([]);
        expect(await missingAt('2026-10-08T19:40:00Z')).toEqual(['status-flip']);
        expect(await missingAt('2026-10-09T17:50:00Z')).toEqual(['status-flip']);
        expect(await missingAt('2026-10-09T18:10:00Z')).toEqual(['cpc-drift', 'status-flip']);
      });

      it('on an ad account that is switched off, no alert waits: no check comes', async () => {
        const { missing, waiting } = await inCloud(() => said(ended(gap), minutes(-5)), { enabled: false });
        expect(waiting).toEqual([]);
        expect(missing).toContain('status-flip');
      });

      it('a daily alert waits for the daily check, also when the hourly one has read its own alerts', async () => {
        const daily = sweepRow({
          kind: 'daily',
          startedAt: minutes(-300),
          summary: { checks: { 'cpc-drift': 'skipped' }, counts: {}, sources: {}, skipReasons: { 'cpc-drift': 'rule-missing' } },
        });
        const hourly = ended({}, ['status-flip', ...HOURLY]).finished.hourly;
        const run = { finished: { hourly, daily } };
        expect(await said(run, minutes(-200))).toMatchObject({ missing: [], waiting: ['cpc-drift'], unwatched: undefined });
        const late = await said(run, minutes(-200), { at: minutes(60 * 26) });
        expect(late.missing).toEqual(['cpc-drift']);
      });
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

    it('are none while an alert is new and its first run is still to come', async () => {
      const made = { state: 'ready', updatedAt: minutes(-30) };
      const fresh = ended({
        'zero-delivery': 'first-run',
        'spend-pace': 'rule-missing',
        'cpc-blowout': 'not-made',
        'status-flip': 'rule-missing',
      });
      expect(await read({ [GOOGLE]: fresh }, { [GOOGLE]: made })).toBeNull();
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
  describe('the daily alerts that no check has judged yet', () => {
    const GOOGLE = '1234567890';
    const META = 'act_1234567890';
    const hourly = sweepRow({ summary: { checks: { 'status-flip': 'ran', 'spend-pace': 'ran' }, counts: {}, sources: {} } });
    const DAILY = ['cpc-drift', 'conversion-health', 'budget-limited', 'term-cpc-outlier', 'frequency'];
    /** The last daily check: what it said of each alert; the others ran. */
    const daily = (skipReasons: Record<string, string>, overrides: object = {}) => {
      const checks = Object.fromEntries(DAILY.map((key) => [key, key in skipReasons ? 'skipped' : 'ran']));
      return sweepRow({ kind: 'daily', summary: { checks, counts: {}, sources: {}, skipReasons }, ...overrides });
    };
    const every = (reason: string) => Object.fromEntries(DAILY.map((key) => [key, reason]));
    /** The ad accounts whose daily alerts wait, with the last daily check of each one, and the alerts that Madison made. */
    const waiting = async (dailyOf: Record<string, object | undefined>, made: string[] = ['cpc-drift']) => {
      h.findLatestSweepsPerKind.mockImplementation(async (_db: unknown, { customerId }: { customerId: string }) => {
        const last = dailyOf[customerId];
        return { latest: {}, finished: { hourly, ...(last && { daily: last }) } };
      });
      h.findOwnRuleIds.mockResolvedValue(Object.fromEntries(made.map((check, index) => [`r${index}`, check])));
      const { accounts } = await listFeed({ workspaceId: 'zernio', now: NOW });
      return accounts.flatMap(({ platform, dailyWaits }) => (dailyWaits ? [platform] : []));
    };

    it('wait before the first daily check, and after one that found only new alerts', async () => {
      expect(await waiting({})).toEqual(['google', 'meta']);
      expect(await waiting({ [GOOGLE]: daily(every('first-run')), [META]: daily(every('first-run')) })).toEqual(['google', 'meta']);
    });

    it('wait on the new ad account only, next to one whose daily alerts were judged', async () => {
      expect(await waiting({ [GOOGLE]: daily({}) })).toEqual(['meta']);
    });

    it('wait no more after one daily check that worked, whatever became of one alert', async () => {
      for (const reason of ['first-run', 'not-available', 'rule-missing', 'run-failed', 'run-stale', 'read-failed']) {
        const one = daily({ 'cpc-drift': reason });
        expect(await waiting({ [GOOGLE]: one, [META]: one }), reason).toEqual([]);
      }
      expect(h.hasJudgedDaily).not.toHaveBeenCalled();
      // A later one that failed, or that could not read an alert, does not bring it back, also next to a new alert.
      h.hasJudgedDaily.mockResolvedValue(true);
      const failed = daily({}, { status: 'failed', summary: null });
      expect(await waiting({ [GOOGLE]: failed, [META]: failed })).toEqual([]);
      const mixed = daily({ ...every('not-available'), 'cpc-drift': 'run-failed', 'conversion-health': 'first-run' });
      expect(await waiting({ [GOOGLE]: mixed, [META]: mixed })).toEqual([]);
      const none = daily(every('not-available'));
      expect(await waiting({ [GOOGLE]: none, [META]: none })).toEqual([]);
    });

    it('wait on after a first daily check that failed, until one has worked', async () => {
      const failed = daily({}, { status: 'failed', summary: null });
      expect(await waiting({ [GOOGLE]: failed, [META]: failed })).toEqual(['google', 'meta']);
      // Next to an ad account whose daily alerts were judged before.
      h.hasJudgedDaily.mockImplementation(async (_db: unknown, { customerId }: { customerId: string }) => customerId === GOOGLE);
      expect(await waiting({ [GOOGLE]: failed, [META]: failed })).toEqual(['meta']);
      // Madison made no daily alert: a check that failed says nothing of one.
      expect(await waiting({ [GOOGLE]: failed, [META]: failed }, [])).toEqual([]);
    });

    it('do not wait where Madison made none, as without the right to change alerts', async () => {
      expect(await waiting({}, [])).toEqual([]);
      expect(await waiting({}, ['spend-pace (budget change)'])).toEqual([]);
      const missing = daily(every('rule-missing'));
      expect(await waiting({ [GOOGLE]: missing, [META]: missing }, [])).toEqual([]);
    });

    it('do not wait when no daily check comes: the ad account is off, or the daily checks are', async () => {
      vi.stubEnv('MADISON_MODE', 'cloud');
      const raw = companyConfig();
      const inCloud = (over: object) => {
        const company = parseCompanyConfig({ raw: { ...raw, ...over, workspace: { id: 'zernio' } }, source: 'the settings of the test' });
        return runInWorkspaceContext({ workspaceId: 'zernio', company, zernioKey: null }, () => waiting({}));
      };
      expect(await inCloud({})).toEqual(['google', 'meta']);
      expect(await inCloud({ accounts: raw.accounts!.map((account) => ({ ...account, enabled: false })) })).toEqual([]);
      expect(await inCloud({ schedules: { ...raw.schedules, daily: 'off' } })).toEqual([]);
    });

    it('are no reason for a page that does not open, on a self-hosted Madison with no table of its own alerts', async () => {
      const noTable = new Error('Failed query', { cause: Object.assign(new Error('no such relation'), { code: '42P01' }) });
      h.findLatestSweepsPerKind.mockResolvedValue({ latest: {}, finished: { hourly } });
      h.findOwnRuleIds.mockRejectedValue(noTable);
      const { accounts } = await listFeed({ workspaceId: 'zernio', now: NOW });
      expect(accounts.some(({ dailyWaits }) => dailyWaits)).toBe(false);
    });
  });
  it('counts the checks that did not run of each ad account, and none of one that is switched off', async () => {
    const failed = sweepRow({ status: 'failed' });
    const ran = sweepRow({
      summary: {
        checks: Object.fromEntries(CHECKS_BY_KIND.hourly.map((check) => [check, 'ran'])),
        counts: {},
        sources: {},
      },
    });
    const counts = async (google: unknown, meta: unknown, platform?: 'google' | 'meta') => {
      h.findLatestSweepsPerKind.mockImplementation(async (_db: unknown, { customerId }: { customerId: string }) => {
        const hourly = customerId === '1234567890' ? google : meta;
        return { latest: { hourly }, finished: { hourly } };
      });
      const { accounts, status } = await listFeed({ workspaceId: 'zernio', platform, now: NOW });
      return {
        each: accounts.map(({ checksNotRun }) => checksNotRun),
        first: status.checks.filter(({ state }) => state === 'skipped').length,
      };
    };
    expect(await counts(ran, ran)).toEqual({ each: [undefined, undefined], first: 0 });
    // The card has the checks of the first one: the number of the other one says that something is wrong there.
    const meta = await counts(ran, failed);
    expect(meta).toEqual({ each: [undefined, expect.any(Number)], first: 0 });
    expect(meta.each[1]).toBeGreaterThan(0);
    // The same number as the card has with that platform picked.
    expect(await counts(ran, failed, 'meta')).toEqual({ each: [meta.each[1]], first: meta.each[1] });
    const google = await counts(failed, ran);
    expect(google).toEqual({ each: [google.first, undefined], first: expect.any(Number) });
    expect(google.first).toBeGreaterThan(0);
    expect((await counts(failed, failed)).each).toEqual([google.first, meta.each[1]]);

    const raw = companyConfig();
    const accounts = raw.accounts!.map((account) => ({ ...account, enabled: account.platform === 'meta' }));
    const company = parseCompanyConfig({ raw: { ...raw, accounts, workspace: { id: 'zernio' } }, source: 'the settings of the test' });
    const { each } = await runInWorkspaceContext({ workspaceId: 'zernio', company, zernioKey: null }, () => counts(failed, failed));
    expect(each).toEqual([undefined, meta.each[1]]);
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
