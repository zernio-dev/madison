import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  listFindingScopes: vi.fn(),
  listEventScopes: vi.fn(),
  findLatestSweepsPerKind: vi.fn(),
  findLatestSnapshot: vi.fn(),
  listAdSetNames: vi.fn(),
  listJobCosts: vi.fn(),
  findLastFailedJob: vi.fn(),
  findLatestSweepJob: vi.fn(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ fake: true }) }));
vi.mock('@madison/core/ads', () => ({ listAdSetNames: h.listAdSetNames }));
vi.mock('../repositories/findings.repository', () => ({ listFindingScopes: h.listFindingScopes }));
vi.mock('../repositories/events.repository', () => ({ listEventScopes: h.listEventScopes }));
vi.mock('../repositories/snapshots.repository', () => ({ findLatestSnapshot: h.findLatestSnapshot }));
vi.mock('../repositories/sweeps.repository', () => ({ findLatestSweepsPerKind: h.findLatestSweepsPerKind }));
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
