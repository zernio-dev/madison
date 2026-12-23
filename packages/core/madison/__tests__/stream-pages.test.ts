import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  listFeedItems: vi.fn(),
  setFeedItemFeedback: vi.fn(),
  findLatestSnapshot: vi.fn(),
  listRecentJobs: vi.fn(),
  countRecentJobs: vi.fn(),
  listJobCosts: vi.fn(),
  findLastFailedJob: vi.fn(),
  listReportSweeps: vi.fn(),
  listJobsBySweeps: vi.fn(),
  listReviewJobs: vi.fn(),
  listLatestReviews: vi.fn(),
  listEscalatedFindingIds: vi.fn(),
  listScorecardsForDates: vi.fn(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ fake: true }) }));
vi.mock('../repositories/feed-items.repository', () => ({ listFeedItems: h.listFeedItems, setFeedItemFeedback: h.setFeedItemFeedback }));
vi.mock('../repositories/sweeps.repository', () => ({ listReportSweeps: h.listReportSweeps }));
vi.mock('../repositories/reviews.repository', async (original) => ({
  ...(await original<typeof import('../repositories/reviews.repository')>()),
  listLatestReviews: h.listLatestReviews,
}));
vi.mock('../repositories/events.repository', () => ({ listEscalatedFindingIds: h.listEscalatedFindingIds }));
vi.mock('../repositories/scorecards.repository', () => ({ listScorecardsForDates: h.listScorecardsForDates }));
vi.mock('../repositories/snapshots.repository', () => ({ findLatestSnapshot: h.findLatestSnapshot }));
vi.mock('../repositories/agent-jobs.repository', () => ({
  listRecentJobs: h.listRecentJobs,
  countRecentJobs: h.countRecentJobs,
  listJobCosts: h.listJobCosts,
  findLastFailedJob: h.findLastFailedJob,
  listJobsBySweeps: h.listJobsBySweeps,
  listReviewJobs: h.listReviewJobs,
}));

import { listJobs, readJobsStatus } from '../feed/list-jobs';
import { listStream } from '../feed/list-stream';
import { setStreamFeedback } from '../services/set-stream-feedback';
import type { MadisonDb } from '../types';

const NOW = new Date('2026-10-14T10:00:00Z');
const DB = { fake: true } as unknown as MadisonDb;
const CUSTOMER = '1234567890';
const WATCHED = [CUSTOMER, 'act_1234567890'];
const item = (overrides: Record<string, unknown> = {}) => ({
  id: 'i1',
  customerId: CUSTOMER,
  kind: 'alert',
  dedupeKey: 'alert:f1',
  campaignId: 'c1',
  title: 'Overspending',
  body: '**1.8x** pace',
  actions: [{ label: 'Lower the budget', action: 'Set budget to 40', target: 'Bike bags', rationale: 'r' }],
  importance: 'high',
  findingIds: ['f1'],
  period: '2026-10-14',
  writeup: null,
  sourceJobId: 'j1',
  publishedAt: NOW,
  feedback: null,
  feedbackNote: null,
  feedbackBy: null,
  feedbackAt: null,
  dismissedAt: null,
  dismissedBy: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
const job = (overrides: Record<string, unknown> = {}) => ({
  id: 'j1',
  customerId: CUSTOMER,
  kind: 'hourly-triage',
  sweepId: 's1',
  params: { sweepId: 's1' },
  reason: 'opened',
  candidates: [{ findingId: 'f1' }, { findingId: 'f2' }, { findingId: 'f3', leftOut: true }],
  status: 'succeeded',
  costUsd: 0.04,
  requestedAt: NOW,
  finishedAt: NOW,
  outcome: { stored: 2, items: 1, skipped: 0 },
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

beforeEach(() => {
  vi.resetAllMocks();
  h.findLatestSnapshot.mockResolvedValue({
    id: 'snap',
    takenAt: NOW,
    payload: { campaigns: [{ id: 'c1', name: 'Bike bags', status: 'ENABLED' }] },
  });
  h.listFeedItems.mockResolvedValue([item()]);
  h.listScorecardsForDates.mockResolvedValue([]);
  h.listReportSweeps.mockResolvedValue([]);
  h.listJobsBySweeps.mockResolvedValue([]);
  h.listReviewJobs.mockResolvedValue([]);
  h.listLatestReviews.mockResolvedValue(new Map());
  h.listEscalatedFindingIds.mockResolvedValue(new Set());
  h.listRecentJobs.mockResolvedValue([job()]);
  h.countRecentJobs.mockResolvedValue(1);
  h.listJobCosts.mockResolvedValue([]);
  h.findLastFailedJob.mockResolvedValue(null);
});

const SINCE = new Date('2026-09-14T22:00:00Z');
const DAILY = { kind: 'daily', date: '2026-10-12' };
const WEEKLY = { kind: 'weekly', weekEnding: '2026-10-10' };
const sweep = (id: string, report: unknown, at: string) => ({ id, startedAt: new Date(at), finishedAt: new Date(at), report });
const written = (overrides: Record<string, unknown>) =>
  item({
    kind: 'brief',
    campaignId: null,
    importance: 'normal',
    writeup: {
      noticing: ['Spend is steady.'],
      fyi: [],
      watchlist: [{ campaignId: 'c1', concern: 'cpa', since: '2026-10-12' }],
      campaigns: [],
      changes: [],
    },
    ...overrides,
  });

describe('listStream', () => {
  it('reads the window of items and reports, named after the campaign, narrowed by kind and importance', async () => {
    const page = await listStream({
      workspaceId: 'zernio',
      days: 30,
      kind: ['alert'],
      importance: 'high',
      campaignId: 'c1',
      limit: 10,
      skip: 0,
      now: NOW,
    });
    expect(h.listFeedItems).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      customerId: WATCHED,
      since: SINCE,
      campaignId: 'c1',
      kinds: ['alert'],
      importance: 'high',
      showCleared: true,
      limit: 300,
      offset: 0,
    });
    expect(h.listReportSweeps).not.toHaveBeenCalled();
    expect(page.total).toBe(1);
    expect(page.items).toEqual([
      {
        type: 'item',
        id: 'i1',
        at: NOW.toISOString(),
        kind: 'alert',
        item: {
          id: 'i1',
          platform: 'google',
          currency: 'EUR',
          kind: 'alert',
          importance: 'high',
          campaignId: 'c1',
          campaignName: 'Bike bags',
          title: 'Overspending',
          body: '**1.8x** pace',
          actions: [{ label: 'Lower the budget', action: 'Set budget to 40', target: 'Bike bags', rationale: 'r' }],
          findingIds: ['f1'],
          period: '2026-10-14',
          publishedAt: NOW.toISOString(),
          sourceJobId: 'j1',
          feedback: null,
          feedbackNote: null,
          feedbackBy: null,
          feedbackAt: null,
          dismissedAt: null,
          dismissedBy: null,
          assessment: {
            escalated: false,
            verdict: null,
            reason: '**1.8x** pace',
            recommendation: { action: 'Set budget to 40', target: 'Bike bags', rationale: 'r' },
            explanation: null,
            details: '',
          },
          review: null,
        },
      },
    ]);
    expect(page.usefulness).toEqual({ useful: 0, notUseful: 0, unrated: 1 });
  });

  it('explains an alert with the review of the finding it names, flags an escalated one, and counts how staff rated the alerts', async () => {
    h.listFeedItems.mockResolvedValue([
      item({ id: 'a1', findingIds: ['f1'], feedback: 'agree', publishedAt: new Date('2026-10-14T09:00:00Z') }),
      item({ id: 'a2', findingIds: ['f2'], feedback: 'disagree', publishedAt: new Date('2026-10-14T08:00:00Z') }),
      item({ id: 'a3', findingIds: ['f3'], actions: [], body: 'Spend doubled. More text.', publishedAt: new Date('2026-10-14T07:00:00Z') }),
    ]);
    h.listLatestReviews.mockResolvedValue(
      new Map([
        [
          'f1',
          {
            jobId: 'j1',
            createdAt: NOW,
            verdict: 'real',
            cause: 'Budget doubled at 09:12',
            explanation: 'Spend follows the new budget.',
            proposedFix: { action: 'Lower the budget', target: 'Bike bags', rationale: 'Not planned.' },
          },
        ],
      ]),
    );
    h.listEscalatedFindingIds.mockResolvedValue(new Set(['f1']));
    const page = await listStream({ workspaceId: 'zernio', days: 30, kind: ['alert'], limit: 10, skip: 0, now: NOW });
    const assessments = page.items.map((entry) => (entry.type === 'item' ? entry.item.assessment : null));

    expect(h.listLatestReviews).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', findingIds: ['f1', 'f2', 'f3'] });
    expect(assessments[0]).toEqual({
      escalated: true,
      verdict: 'real',
      reason: 'Budget doubled at 09:12',
      recommendation: { action: 'Lower the budget', target: 'Bike bags', rationale: 'Not planned.' },
      explanation: 'Spend follows the new budget.',
      details: '**1.8x** pace',
    });
    expect(assessments[2]).toEqual({
      escalated: false,
      verdict: null,
      reason: 'Spend doubled.',
      recommendation: null,
      explanation: null,
      details: 'More text.',
    });
    expect(page.usefulness).toEqual({ useful: 1, notUseful: 1, unrated: 1 });
  });

  it('splits an alert by what it says when the review predates it: the labelled cause on top, the numbers under details, no paragraph twice', async () => {
    const body =
      '**Bike bags** returns **0.35x**.\n\n| Spend | 420 |\n|---|---|\n\n**Cause:** no bid target, so it spends the full budget.\n\n**Do:** set a target ROAS of 150%.';
    h.listFeedItems.mockResolvedValue([item({ id: 'a1', findingIds: ['f1'], body, sourceJobId: 'j2' })]);
    h.listLatestReviews.mockResolvedValue(
      new Map([
        [
          'f1',
          {
            jobId: 'j0',
            createdAt: new Date(NOW.getTime() - 86_400_000),
            verdict: 'real',
            cause: 'Returns 0.41x.',
            explanation: 'Old numbers.',
            proposedFix: { action: 'Old fix', target: 'Bike bags', rationale: 'Old.' },
          },
        ],
      ]),
    );
    const page = await listStream({ workspaceId: 'zernio', days: 30, kind: ['alert'], limit: 10, skip: 0, now: NOW });

    expect(page.items[0].type === 'item' && page.items[0].item.assessment).toEqual({
      escalated: false,
      verdict: 'real',
      reason: 'no bid target, so it spends the full budget.',
      recommendation: { action: 'Set budget to 40', target: 'Bike bags', rationale: 'r' },
      explanation: null,
      details: '**Bike bags** returns **0.35x**.\n\n| Spend | 420 |\n|---|---|',
    });
  });

  it('says whether a review staff asked for on an alert is running or failed, from one read of the review jobs', async () => {
    h.listFeedItems.mockResolvedValue([
      item({ id: 'a1', findingIds: ['f1'], publishedAt: new Date('2026-10-14T09:00:00Z'), updatedAt: new Date('2026-10-14T09:00:00Z') }),
      item({ id: 'a2', findingIds: ['f2'], publishedAt: new Date('2026-10-14T08:00:00Z'), updatedAt: new Date('2026-10-14T08:00:00Z') }),
      item({ id: 'a3', findingIds: ['f3'], publishedAt: new Date('2026-10-14T07:00:00Z'), updatedAt: new Date('2026-10-14T07:00:00Z') }),
    ]);
    const asked = (overrides: Record<string, unknown>) =>
      job({
        id: 'r1',
        sweepId: null,
        reason: 'requested',
        requestedAt: new Date('2026-10-14T09:50:00Z'),
        finishedAt: null,
        outcome: null,
        ...overrides,
      });
    h.listReviewJobs.mockResolvedValue([
      asked({
        id: 'r2',
        params: { findingIds: 'f2' },
        status: 'not-accepted',
        outcome: { stored: 0, items: 0, skipped: 0, error: 'madison-agentd refused the job (HTTP 500)' },
      }),
      asked({ id: 'r1', params: { findingIds: 'f1,f9' }, status: 'requested' }),
    ]);
    const page = await listStream({ workspaceId: 'zernio', days: 30, kind: ['alert'], limit: 10, skip: 0, now: NOW });

    expect(h.listReviewJobs).toHaveBeenCalledTimes(1);
    expect(h.listReviewJobs).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      customerId: WATCHED,
      since: new Date('2026-10-14T07:00:00Z'),
    });
    expect(page.items.map((entry) => (entry.type === 'item' ? entry.item.review : undefined))).toEqual([
      { status: 'running', error: null, finishedAt: null },
      { status: 'failed', finishedAt: null, error: 'The agent did not take the job, so it never ran. Later checks run as planned.' },
      null,
    ]);
  });

  it('keeps the rating counts for alert-only streams and reads no reviews when the stream holds no alerts', async () => {
    h.listFeedItems.mockResolvedValue([item({ id: 'w1', kind: 'weekly', findingIds: [] })]);
    const page = await listStream({ workspaceId: 'zernio', days: 30, kind: ['weekly'], limit: 10, skip: 0, now: NOW });

    expect(page.usefulness).toBeUndefined();
    expect(h.listLatestReviews).not.toHaveBeenCalled();
  });

  it('starts Today for the reports at the midnight of the person who looks, where that is before the one of the ad account', async () => {
    const now = new Date('2026-10-14T15:30:00Z');
    await listStream({ workspaceId: 'zernio', days: 1, timeZone: 'Asia/Tokyo', limit: 10, skip: 0, now });

    // 00:30 on Thursday in Tokyo: the day began at 15:00 UTC, long before Thursday begins in Madrid.
    expect(h.listReportSweeps).toHaveBeenCalledWith(DB, expect.objectContaining({ since: new Date('2026-10-14T15:00:00Z') }));
  });

  it('has under Today the report that is named after today, and the alerts of the day of the person who looks', async () => {
    // 08:00 on Wednesday in Los Angeles. The report of Wednesday was built at 06:21 UTC, which is Tuesday 23:21 there.
    const now = new Date('2026-10-14T15:00:00Z');
    h.listReportSweeps.mockResolvedValue([sweep('s2', DAILY, '2026-10-14T06:21:00Z')]);
    h.listJobsBySweeps.mockResolvedValue([{ id: 'j2', sweepId: 's2' }]);
    h.listFeedItems.mockResolvedValue([
      written({ id: 'b1', sourceJobId: 'j2', publishedAt: new Date('2026-10-14T06:35:00Z') }),
      item({ id: 'tuesday', publishedAt: new Date('2026-10-14T06:30:00Z') }),
      item({ id: 'wednesday', publishedAt: new Date('2026-10-14T08:00:00Z') }),
    ]);
    const page = await listStream({ workspaceId: 'zernio', days: 1, timeZone: 'America/Los_Angeles', limit: 10, skip: 0, now });
    const from = new Date('2026-10-13T22:00:00Z');

    expect(h.listReportSweeps).toHaveBeenCalledWith(DB, expect.objectContaining({ since: from }));
    // The write-up of that report is older than the person's day too.
    expect(h.listFeedItems).toHaveBeenCalledWith(DB, expect.objectContaining({ since: from }));
    expect(page.items.map(({ id }) => id)).toEqual(['wednesday', 's2']);
    expect(page.items[1]).toMatchObject({ type: 'report', entry: { writeUp: 'written' } });
  });

  it('puts each report with the brief or review written on its run in one entry, and lists alerts and reports newest first', async () => {
    h.listReportSweeps.mockResolvedValue([
      sweep('s2', DAILY, '2026-10-14T06:21:00Z'),
      sweep('s1', WEEKLY, '2026-10-12T06:41:00Z'),
      sweep('s0', DAILY, '2026-10-11T06:21:00Z'),
    ]);
    h.listJobsBySweeps.mockResolvedValue([
      { id: 'j2', sweepId: 's2' },
      { id: 'j1', sweepId: 's1' },
    ]);
    h.listFeedItems.mockResolvedValue([
      item({ id: 'a1', kind: 'alert', sourceJobId: 'j9', publishedAt: new Date('2026-10-13T10:00:00Z') }),
      written({ id: 'b1', sourceJobId: 'j2', publishedAt: new Date('2026-10-14T06:30:00Z') }),
      item({ id: 'a0', kind: 'alert', sourceJobId: 'j2', publishedAt: new Date('2026-10-14T06:25:00Z') }),
      written({ id: 'w1', kind: 'weekly', sourceJobId: 'j1', publishedAt: new Date('2026-10-12T06:50:00Z') }),
    ]);
    const page = await listStream({ workspaceId: 'zernio', days: 30, limit: 10, skip: 0, now: NOW });
    expect(h.listReportSweeps).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', customerId: WATCHED, since: SINCE, limit: 300 });
    expect(h.listJobsBySweeps).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', customerId: WATCHED, sweepIds: ['s2', 's1', 's0'] });
    expect(page.total).toBe(4);
    expect(page.items.map((entry) => [entry.type, entry.id, entry.kind])).toEqual([
      ['item', 'a0', 'alert'],
      ['report', 's2', 'brief'],
      ['item', 'a1', 'alert'],
      ['report', 's1', 'weekly'],
    ]);
    const daily = page.items[1];
    expect(daily.type === 'report' && daily.entry.item).toMatchObject({
      id: 'b1',
      kind: 'brief',
      writeup: { noticing: ['Spend is steady.'], watchlist: [{ campaignId: 'c1', concern: 'cpa', since: '2026-10-12' }] },
    });
  });

  it('leaves out cleared items, and the report whose write-up was cleared, and lists only them when cleared items are asked for', async () => {
    h.listReportSweeps.mockResolvedValue([sweep('s2', DAILY, '2026-10-14T06:21:00Z')]);
    h.listJobsBySweeps.mockResolvedValue([{ id: 'j2', sweepId: 's2' }]);
    h.listFeedItems.mockResolvedValue([
      item({ id: 'a1', kind: 'alert', sourceJobId: 'j9', dismissedAt: NOW, dismissedBy: 'mia@example.com' }),
      item({ id: 'a2', kind: 'alert', sourceJobId: 'j9', publishedAt: new Date('2026-10-13T10:00:00Z') }),
      written({ id: 'b1', sourceJobId: 'j2', dismissedAt: NOW }),
    ]);
    expect((await listStream({ workspaceId: 'zernio', days: 30, limit: 10, skip: 0, now: NOW })).items.map((entry) => entry.id)).toEqual([
      'a2',
    ]);
    const cleared = await listStream({ workspaceId: 'zernio', days: 30, showCleared: true, limit: 10, skip: 0, now: NOW });
    expect(cleared.items.map((entry) => entry.id)).toEqual(['a1', 's2']);
    expect(cleared.items[0].type === 'item' && cleared.items[0].item).toMatchObject({
      dismissedAt: NOW.toISOString(),
      dismissedBy: 'mia@example.com',
    });
  });

  it('lists a report once Madison wrote it or while she is writing it, and leaves out one never asked or whose review failed', async () => {
    h.listReportSweeps.mockResolvedValue([
      sweep('s4', DAILY, '2026-10-17T06:20:00Z'),
      sweep('s3', DAILY, '2026-10-16T06:20:00Z'),
      sweep('s2', DAILY, '2026-10-15T06:20:00Z'),
      sweep('s1', WEEKLY, '2026-10-14T06:40:00Z'),
      sweep('s0', DAILY, '2026-10-13T06:20:00Z'),
    ]);
    h.listJobsBySweeps.mockResolvedValue([
      { id: 'j4', sweepId: 's4', kind: 'daily-review', status: 'succeeded' },
      { id: 'j3', sweepId: 's3', kind: 'daily-review', status: 'requested', requestedAt: new Date('2026-10-16T06:25:00Z') },
      { id: 'j2', sweepId: 's2', kind: 'daily-review', status: 'failed', outcome: null },
      {
        id: 'j0',
        sweepId: 's0',
        kind: 'daily-review',
        status: 'invalid-result',
        outcome: { stored: 0, items: 0, skipped: 0, error: 'invalid_result: agent output does not fit' },
      },
      { id: 'j0b', sweepId: 's0', kind: 'daily-review', status: 'succeeded' },
    ]);
    h.listFeedItems.mockResolvedValue([written({ id: 'b4', sourceJobId: 'j4' })]);
    const page = await listStream({ workspaceId: 'zernio', days: 30, limit: 10, skip: 0, now: NOW });

    expect(page.items.map((entry) => (entry.type === 'report' ? [entry.id, entry.entry.writeUp] : null))).toEqual([
      ['s4', 'written'],
      ['s3', 'waiting'],
    ]);
    expect(page.total).toBe(2);
  });

  it('keeps a brief whose report is gone as an item of its own', async () => {
    h.listFeedItems.mockResolvedValue([written({ id: 'b1', sourceJobId: 'j2' })]);
    const page = await listStream({ workspaceId: 'zernio', days: 'all', limit: 25, skip: 0, now: NOW });
    expect(h.listFeedItems).toHaveBeenCalledWith(DB, expect.objectContaining({ since: null }));
    expect(page.items.map((entry) => [entry.type, entry.id])).toEqual([['item', 'b1']]);
  });

  it("drops every report, and every brief left on its own, once importance is picked: importance is the alerts' own", async () => {
    h.listFeedItems.mockResolvedValue([written({ id: 'b1', sourceJobId: 'j2', importance: 'high' }), item({ id: 'a1' })]);
    const page = await listStream({ workspaceId: 'zernio', days: 30, importance: 'high', limit: 10, skip: 0, now: NOW });

    expect(h.listReportSweeps).not.toHaveBeenCalled();
    expect(page.items.map((entry) => [entry.type, entry.id])).toEqual([['item', 'a1']]);
  });

  it("sums a Meta report from its own account's scorecards, with no return floor", async () => {
    const card = (customerId: string, campaignId: string, spend: number) => ({
      customerId,
      campaignId,
      date: '2026-10-12',
      windows: {
        w0: { spend, impressions: 900, clicks: 100, conversions: 4 },
        recent: { from: '2026-10-06', to: '2026-10-12', spend: spend + 5, impressions: 900, clicks: 110, conversions: 5 },
      },
    });
    h.listReportSweeps.mockResolvedValue([{ ...sweep('s1', DAILY, '2026-10-13T06:21:00Z'), customerId: 'act_1234567890' }]);
    h.listJobsBySweeps.mockResolvedValue([{ id: 'j1', sweepId: 's1', kind: 'daily-review', status: 'succeeded' }]);
    h.listScorecardsForDates.mockResolvedValue([card(CUSTOMER, 'c1', 900), card('act_1234567890', 'm1', 80)]);
    h.listFeedItems.mockResolvedValue([written({ id: 'b1', customerId: 'act_1234567890', sourceJobId: 'j1' })]);
    const page = await listStream({ workspaceId: 'zernio', days: 30, limit: 10, skip: 0, now: NOW });
    const [report] = page.items;
    expect(report.type === 'report' && report.entry).toMatchObject({
      platform: 'meta',
      currency: 'EUR',
      figures: { spend: 80, conversions: 4, cpa: 20 },
      kpis: { spend: 85, impressions: 900, clicks: 110, conversions: 5, cpa: 17 },
    });
  });

  it("narrows a report to the picked campaign: its scorecard as the figures, Madison's read of it and its watchlist line, and drops one she said nothing about it on", async () => {
    const card = (campaignId: string, spend: number) => ({
      campaignId,
      date: '2026-10-12',
      windows: { w0: { spend, clicks: 100, conversions: 4 } },
    });
    h.listReportSweeps.mockResolvedValue([
      sweep('s3', DAILY, '2026-10-14T06:21:00Z'),
      sweep('s2', DAILY, '2026-10-13T06:21:00Z'),
      sweep('s1', DAILY, '2026-10-12T06:21:00Z'),
    ]);
    h.listJobsBySweeps.mockResolvedValue([
      { id: 'j3', sweepId: 's3', kind: 'daily-review', status: 'succeeded' },
      { id: 'j2', sweepId: 's2', kind: 'daily-review', status: 'succeeded' },
      { id: 'j1', sweepId: 's1', kind: 'daily-review', status: 'requested', requestedAt: new Date('2026-10-14T09:30:00Z') },
    ]);
    h.listScorecardsForDates.mockResolvedValue([card('c1', 200), card('c2', 900)]);
    const about = {
      noticing: ['Account steady.'],
      fyi: ['FYI'],
      changes: ['Budget moved'],
      watchlist: [
        { campaignId: 'c1', concern: 'cpa', level: 'act', reason: 'CPA up', since: '2026-10-12' },
        { campaignId: 'c2', concern: 'cpa', level: 'watch', reason: 'Other', since: '2026-10-12' },
      ],
      campaigns: [
        { campaignId: 'c1', read: 'Capped by budget.' },
        { campaignId: 'c2', read: 'Fine.' },
      ],
    };
    h.listFeedItems.mockImplementation(async (_db: MadisonDb, { campaignId }: { campaignId?: string }) =>
      campaignId
        ? [item({ id: 'a1' })]
        : [
            written({ id: 'b3', sourceJobId: 'j3', writeup: about }),
            written({
              id: 'b2',
              sourceJobId: 'j2',
              writeup: { ...about, watchlist: [], campaigns: [{ campaignId: 'c2', read: 'Fine.' }] },
            }),
          ],
    );
    const page = await listStream({ workspaceId: 'zernio', days: 30, campaignId: 'c1', limit: 10, skip: 0, now: NOW });

    expect(h.listFeedItems).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      customerId: WATCHED,
      since: SINCE,
      kinds: ['brief', 'weekly'],
      showCleared: true,
      limit: 300,
      offset: 0,
    });
    expect(page.items.map((entry) => [entry.type, entry.id])).toEqual([
      ['item', 'a1'],
      ['report', 's3'],
    ]);
    const report = page.items[1].type === 'report' ? page.items[1].entry : null;
    expect(report?.campaign).toEqual({ id: 'c1', name: 'Bike bags' });
    expect(report?.figures).toMatchObject({ spend: 200, clicks: 100, conversions: 4 });
    expect(report?.item?.actions).toEqual([]);
    expect(report?.item?.writeup).toEqual({
      noticing: [],
      fyi: [],
      changes: [],
      watchlist: [about.watchlist[0]],
      campaigns: [about.campaigns[0]],
    });
  });

  it('narrows reports to the daily or the weekly ones by kind, and pages the merged list', async () => {
    h.listReportSweeps.mockResolvedValue([sweep('s2', DAILY, '2026-10-14T06:21:00Z'), sweep('s1', WEEKLY, '2026-10-12T06:41:00Z')]);
    h.listJobsBySweeps.mockResolvedValue([
      { id: 'j2', sweepId: 's2' },
      { id: 'j1', sweepId: 's1' },
    ]);
    h.listFeedItems.mockResolvedValueOnce([written({ id: 'w1', kind: 'weekly', sourceJobId: 'j1' })]);
    const weekly = await listStream({ workspaceId: 'zernio', days: 30, kind: ['weekly'], limit: 10, skip: 0, now: NOW });
    expect(weekly.items.map((entry) => entry.id)).toEqual(['s1']);
    h.listFeedItems.mockResolvedValue([written({ id: 'b1', sourceJobId: 'j2' }), written({ id: 'w1', kind: 'weekly', sourceJobId: 'j1' })]);
    const second = await listStream({ workspaceId: 'zernio', days: 30, limit: 1, skip: 1, now: NOW });
    expect(second.total).toBe(2);
    expect(second.items.map((entry) => entry.id)).toEqual(['s1']);
  });
});

describe('setStreamFeedback', () => {
  it("writes the verdict and answers the item as the stream shows it, null when it is not the customer's", async () => {
    h.setFeedItemFeedback.mockResolvedValue(
      item({ feedback: 'disagree', feedbackNote: 'Planned', feedbackBy: 'mia@example.com', feedbackAt: NOW }),
    );
    const result = await setStreamFeedback({
      workspaceId: 'zernio',
      itemId: 'i1',
      feedback: 'disagree',
      note: 'Planned',
      actor: 'mia@example.com',
      now: NOW,
    });
    expect(h.setFeedItemFeedback).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      itemId: 'i1',
      customerId: WATCHED,
      feedback: 'disagree',
      note: 'Planned',
      actor: 'mia@example.com',
      now: NOW,
    });
    expect(result).toMatchObject({
      id: 'i1',
      campaignName: 'Bike bags',
      feedback: 'disagree',
      feedbackNote: 'Planned',
      feedbackBy: 'mia@example.com',
      feedbackAt: NOW.toISOString(),
    });
    h.setFeedItemFeedback.mockResolvedValue(null);
    expect(
      await setStreamFeedback({ workspaceId: 'zernio', itemId: 'i9', feedback: 'agree', note: null, actor: 'mia@example.com', now: NOW }),
    ).toBeNull();
  });
});

describe('listJobs', () => {
  it('lists a page of the jobs in the window with how many findings each carried, and why a failed one failed', async () => {
    h.listRecentJobs.mockResolvedValue([
      job({
        status: 'invalid-result',
        outcome: { stored: 0, items: 0, skipped: 0, error: 'invalid_result: feedItems[0] names a finding not in the input' },
      }),
    ]);
    h.countRecentJobs.mockResolvedValue(61);
    const page = await listJobs({ workspaceId: 'zernio', days: 30, limit: 25, skip: 50, now: NOW });
    expect(h.listRecentJobs).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', customerId: WATCHED, since: SINCE, limit: 25, offset: 50 });
    expect(page).toEqual({
      total: 61,
      items: [
        {
          id: 'j1',
          platform: 'google',
          kind: 'hourly-triage',
          reason: 'opened',
          candidates: 2,
          status: 'invalid-result',
          costUsd: 0.04,
          requestedAt: NOW.toISOString(),
          finishedAt: NOW.toISOString(),
          sweepId: 's1',
          error: "Madison's answer did not have the shape the app expects, so nothing was stored.",
        },
      ],
    });
  });
});

describe('listJobs over all time', () => {
  it('reads every job kept when the window is all time', async () => {
    await listJobs({ workspaceId: 'zernio', days: 'all', limit: 25, skip: 0, now: NOW });
    expect(h.listRecentJobs).toHaveBeenCalledWith(DB, expect.objectContaining({ since: new Date(0) }));
    expect(h.countRecentJobs).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', customerId: WATCHED, since: new Date(0) });
  });
});

describe('readJobsStatus', () => {
  it('sums the jobs and dollars of the last day and the last month, and names the last job that did not deliver', async () => {
    h.listJobCosts.mockImplementation(async (_db: MadisonDb, { since }: { since: Date }) =>
      since.getTime() === NOW.getTime() - 24 * 60 * 60 * 1000
        ? [{ kind: 'hourly-triage', jobs: 3, costUsd: 0.12 }]
        : [
            { kind: 'hourly-triage', jobs: 40, costUsd: 1.6 },
            { kind: 'daily-review', jobs: 7, costUsd: 2.1 },
          ],
    );
    h.findLastFailedJob.mockResolvedValue(job({ id: 'j0', status: 'not-accepted', requestedAt: new Date('2026-10-13T10:00:00Z') }));
    expect(await readJobsStatus(DB, { workspaceId: 'zernio', customerId: CUSTOMER, now: NOW })).toEqual({
      last24h: { count: 3, costUsd: 0.12 },
      last30d: { count: 47, costUsd: 3.7 },
      lastFailed: { id: 'j0', kind: 'hourly-triage', status: 'not-accepted', requestedAt: '2026-10-13T10:00:00.000Z' },
    });
    expect(h.findLastFailedJob).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      customerId: CUSTOMER,
      since: new Date('2026-09-14T10:00:00Z'),
    });
  });
  it('is all zeros and no failure before the first job', async () => {
    expect(await readJobsStatus(DB, { workspaceId: 'zernio', customerId: CUSTOMER, now: NOW })).toEqual({
      last24h: { count: 0, costUsd: 0 },
      last30d: { count: 0, costUsd: 0 },
      lastFailed: null,
    });
  });
});
