import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  findJob: vi.fn(),
  listNotes: vi.fn(),
  findLatestFeedItem: vi.fn(),
  listLiveProblems: vi.fn(),
  countFeedItemFeedback: vi.fn(),
  listScorecardsForDate: vi.fn(),
  readChanges: vi.fn(),
  readJobFindings: vi.fn(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ fake: true }) }));
vi.mock('../repositories/agent-jobs.repository', () => ({ findJob: h.findJob }));
vi.mock('../repositories/campaign-notes.repository', () => ({ listNotes: h.listNotes }));
vi.mock('../repositories/feed-items.repository', () => ({
  findLatestFeedItem: h.findLatestFeedItem,
  countFeedItemFeedback: h.countFeedItemFeedback,
}));
vi.mock('../repositories/findings.repository', () => ({ listLiveProblems: h.listLiveProblems }));
vi.mock('../repositories/scorecards.repository', () => ({ listScorecardsForDate: h.listScorecardsForDate }));
vi.mock('../services/read-hourly-triage-input', () => ({
  daysAgo: (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000),
  jobAccount: () => ({ customerId: '1234567890' }),
  jobNotes: (notes: unknown[]) => notes,
  readChanges: h.readChanges,
  readJobFindings: h.readJobFindings,
}));

import { readReportSnapshotInput } from '../services/read-report-snapshot-input';

const NOW = new Date('2026-10-14T05:30:00Z');
const JOB_ID = '65f0000000000000000000ab';
const scorecard = (campaignId: string, w0: Record<string, number>) => ({
  campaignId,
  campaignName: campaignId.toUpperCase(),
  channelType: 'SEARCH',
  date: '2026-10-12',
  impressionShare: null,
  windows: { w0: { impressions: 0, cpa: null, ctr: null, ...w0 } },
});
const change = (overrides: Record<string, unknown>) => ({
  at: '2026-10-13T09:00:00Z',
  actor: 'mia',
  client: null,
  operation: 'UPDATE',
  resourceType: 'CAMPAIGN_BUDGET',
  campaignId: 'c1',
  campaignName: 'C1',
  adGroupId: null,
  text: 'Daily budget 20 to 40',
  fields: [],
  movesSpend: false,
  ...overrides,
});

beforeEach(() => {
  vi.resetAllMocks();
  h.findJob.mockResolvedValue({ id: JOB_ID, sweepId: null });
  h.listNotes.mockResolvedValue([]);
  h.findLatestFeedItem.mockResolvedValue(null);
  h.listLiveProblems.mockResolvedValue([]);
  h.countFeedItemFeedback.mockResolvedValue({ reviews: 0 });
  h.listScorecardsForDate.mockResolvedValue([
    scorecard('c1', { spend: 600, clicks: 300, conversions: 6 }),
    scorecard('c2', { spend: 700, clicks: 100, conversions: 1 }),
  ]);
  h.readChanges.mockResolvedValue([]);
  h.readJobFindings.mockResolvedValue({ findings: [], openAlerts: [] });
});

describe('readReportSnapshotInput', () => {
  it('is null for a job the app never asked for', async () => {
    h.findJob.mockResolvedValue(null);

    expect(await readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', now: NOW })).toBeNull();
  });

  it('snapshots the week ending the lag days back: the account figures and one row per campaign, the biggest spender first', async () => {
    const input = await readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', now: NOW });

    expect(h.listScorecardsForDate).toHaveBeenCalledWith({ fake: true }, { customerId: '1234567890', date: '2026-10-12' });
    expect(input?.date).toBe('2026-10-12');
    expect(input?.figures).toMatchObject({ spend: 1300, conversions: 7 });
    expect(input?.campaigns.map((campaign) => [campaign.campaignId, campaign.spend])).toEqual([
      ['c2', 700],
      ['c1', 600],
    ]);
  });

  it('reads a weekly report on the week ending it was asked for', async () => {
    await readReportSnapshotInput({ kind: 'weekly', jobId: JOB_ID, date: '2026-10-17', now: NOW });

    expect(h.listScorecardsForDate).toHaveBeenCalledWith({ fake: true }, { customerId: '1234567890', date: '2026-10-17' });
  });

  it('carries only the changes that matter: what moves spend, budgets, conversion goals and campaigns made or removed', async () => {
    h.readChanges.mockImplementation(async (_db: unknown, { origin }: { origin: string }) =>
      origin === 'staff'
        ? [
            change({}),
            change({ resourceType: 'CAMPAIGN', operation: 'UPDATE', text: 'Renamed' }),
            change({ resourceType: 'CAMPAIGN', operation: 'CREATE', text: 'Campaign created' }),
            change({ resourceType: 'AD_GROUP_AD', text: 'Ad paused', movesSpend: true }),
            change({ resourceType: 'AD_GROUP_CRITERION', text: 'Keyword edited' }),
          ]
        : [],
    );

    const input = await readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', now: NOW });

    expect(input?.changes.staff.map((entry) => entry.text)).toEqual(['Daily budget 20 to 40', 'Campaign created', 'Ad paused']);
  });

  it('keeps the last report of its kind as the headline and the watchlist, and tells the agent what it can look up', async () => {
    h.findLatestFeedItem.mockResolvedValue({
      period: '2026-10-11',
      title: 'A steady week',
      writeup: { watchlist: [{ campaignId: 'c1' }] },
    });

    const input = await readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', now: NOW });

    expect(input?.previous).toEqual({ date: '2026-10-11', headline: 'A steady week', watchlist: [{ campaignId: 'c1' }] });
    expect(input?.lookups.tools).toContain('listAdAccountActivity');
  });
});

describe('readReportSnapshotInput on Meta', () => {
  const META = 'act_1234567890';
  const metaCard = (campaignId: string, w0: Record<string, number>) => ({
    ...scorecard(campaignId, w0),
    channelType: null,
    date: '2026-10-13',
  });

  it("reads the Meta job's own account: one day of lag, leads as conversions, cost per lead as CPA", async () => {
    h.findJob.mockImplementation(async (_db: unknown, { customerId }: { customerId: string }) =>
      customerId === META ? { id: JOB_ID, sweepId: null, customerId: META } : null,
    );
    h.listScorecardsForDate.mockResolvedValue([
      metaCard('m1', { spend: 600, clicks: 300, conversions: 30 }),
      metaCard('m2', { spend: 100, clicks: 50, conversions: 2 }),
    ]);
    const input = await readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', customerId: META, now: NOW });

    expect(h.findJob).toHaveBeenCalledTimes(1);
    expect(h.listScorecardsForDate).toHaveBeenCalledWith({ fake: true }, { customerId: META, date: '2026-10-13' });
    expect(h.readChanges).toHaveBeenCalledWith({ fake: true }, expect.objectContaining({ customerId: META, origin: 'platform' }));
    expect(input?.figures).toEqual(expect.objectContaining({ spend: 700, conversions: 32, cpa: 21.88 }));
    expect(input?.campaigns[0]).toMatchObject({
      campaignId: 'm1',
      conversions: 30,
      cpa: 20,
      impressionShare: null,
    });
    expect(Object.keys(input?.changes ?? {})).toEqual(['staff', 'platform']);
  });

  it('finds nothing for a job of another account than the one asked for', async () => {
    h.findJob.mockImplementation(async (_db: unknown, { customerId }: { customerId: string }) =>
      customerId === '1234567890' ? { id: JOB_ID, sweepId: null } : null,
    );
    expect(await readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', customerId: META, now: NOW })).toBeNull();
  });
});
