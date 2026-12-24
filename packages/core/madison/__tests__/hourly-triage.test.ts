import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  getAgentJob: vi.fn(),
  claimJob: vi.fn(),
  transaction: vi.fn(),
  findSweep: vi.fn(),
  findJob: vi.fn(),
  finishJob: vi.fn(),
  listLiveProblems: vi.fn(),
  listLiveProblemSeverities: vi.fn(),
  insertReviews: vi.fn(),
  listLatestReviews: vi.fn(),
  confirmReview: vi.fn(),
  listJobReviews: vi.fn(),
  countFeedItemFeedback: vi.fn(),
  listSweepFindingChanges: vi.fn(),
  listChangesByOrigin: vi.fn(),
  findLatestSnapshot: vi.fn(),
  listAdSetNames: vi.fn(),
  warn: vi.fn(),
  listAlertsForFindings: vi.fn(),
  listFeedItems: vi.fn(),
  upsertFeedItems: vi.fn(),
  listNotes: vi.fn(),
  upsertMadisonNote: vi.fn(),
  findFindingsByIds: vi.fn(),
  listLatestScorecards: vi.fn(),
  findLatestFeedItem: vi.fn(),
  listScorecardsForDate: vi.fn(),
  listExistingDedupeKeys: vi.fn(),
}));
// The database and its transaction are one object, so every repository call names it; h.transaction runs the callback.
const fakeDb = vi.hoisted(() => {
  const db = { fake: true, transaction: (run: (tx: unknown) => Promise<unknown>) => h.transaction(run) };
  return db;
});
vi.mock('@madison/core/db', () => ({ getDb: () => fakeDb }));
vi.mock('@madison/core/logger', () => ({ logger: { warn: h.warn } }));
vi.mock('@madison/core/ads', () => ({ listAdSetNames: h.listAdSetNames }));
vi.mock('../services/agent-client', () => ({ getAgentJob: h.getAgentJob }));
vi.mock('../repositories/sweeps.repository', () => ({ findSweep: h.findSweep }));
vi.mock('../repositories/agent-jobs.repository', () => ({ findJob: h.findJob, finishJob: h.finishJob, claimJob: h.claimJob }));
vi.mock('../repositories/findings.repository', () => ({
  listLiveProblems: h.listLiveProblems,
  listLiveProblemSeverities: h.listLiveProblemSeverities,
  findFindingsByIds: h.findFindingsByIds,
}));
vi.mock('../repositories/reviews.repository', async (original) => ({
  ...(await original<typeof import('../repositories/reviews.repository')>()),
  insertReviews: h.insertReviews,
  listLatestReviews: h.listLatestReviews,
  confirmReview: h.confirmReview,
  listJobReviews: h.listJobReviews,
}));
vi.mock('../repositories/events.repository', () => ({
  listChangesByOrigin: h.listChangesByOrigin,
  listSweepFindingChanges: h.listSweepFindingChanges,
}));
vi.mock('../repositories/snapshots.repository', () => ({ findLatestSnapshot: h.findLatestSnapshot }));
vi.mock('../repositories/feed-items.repository', () => ({
  listAlertsForFindings: h.listAlertsForFindings,
  listFeedItems: h.listFeedItems,
  upsertFeedItems: h.upsertFeedItems,
  findLatestFeedItem: h.findLatestFeedItem,
  listExistingDedupeKeys: h.listExistingDedupeKeys,
  countFeedItemFeedback: h.countFeedItemFeedback,
}));
vi.mock('../repositories/campaign-notes.repository', () => ({ listNotes: h.listNotes, upsertMadisonNote: h.upsertMadisonNote }));
vi.mock('../repositories/scorecards.repository', () => ({
  listLatestScorecards: h.listLatestScorecards,
  listScorecardsForDate: h.listScorecardsForDate,
}));

import { applyAgentJobResult } from '../services/apply-agent-job-result';
import { readHourlyTriageInput, readSweepReviewInput } from '../services/read-hourly-triage-input';

const NOW = new Date('2026-10-14T10:00:00Z');
const DB = fakeDb;
const CUSTOMER = '1234567890';
const JOB_ID = '65f0000000000000000000ab';
const SWEEP_ID = '65f0000000000000000000cd';
const FINDING_ID = '65f0000000000000000000ef';
const OTHER_FINDING_ID = '65f00000000000000000ffff';
const sweep = { id: SWEEP_ID, kind: 'hourly', status: 'ok', startedAt: NOW, finishedAt: NOW, summary: { counts: { opened: 1 } } };
const findingRow = (overrides: Record<string, unknown> = {}) => ({
  id: FINDING_ID,
  customerId: CUSTOMER,
  key: 'spend-pace:campaign:c1',
  checkKey: 'spend-pace',
  lifecycle: 'condition',
  title: 't',
  scope: { campaignId: 'c1', campaignName: 'Bike bags' },
  severity: 'warn',
  state: 'open',
  firstSeenAt: new Date('2026-10-14T08:00:00Z'),
  lastSeenAt: NOW,
  occurrences: 2,
  resolvedAt: null,
  snoozedUntil: null,
  ackedBy: null,
  evidence: { hour: 9, spentSoFar: 90, baselineSoFar: 50, ratio: 1.8 },
  baseline: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
const reviewed = {
  findingId: FINDING_ID,
  important: true,
  verdict: 'real',
  confidence: 0.7,
  cause: 'Budget raised',
  explanation: 'Spend follows the budget.',
  proposedFix: null,
};
const alertItem = {
  kind: 'alert',
  campaignId: 'c1',
  findingIds: [FINDING_ID],
  title: 'Bike bags is overspending',
  body: '**Spend** is at 1.8x pace.',
  actions: [],
  importance: 'high',
};
const jobRow = (overrides: Record<string, unknown> = {}) => ({
  id: JOB_ID,
  workspaceId: 'zernio',
  customerId: CUSTOMER,
  kind: 'hourly-triage',
  sweepId: SWEEP_ID,
  params: { sweepId: SWEEP_ID },
  reason: 'opened',
  status: 'requested',
  costUsd: null,
  candidates: [{ findingId: FINDING_ID, severity: 'warn', evidence: { ratio: 1.8 }, why: 'opened' }],
  requestedAt: NOW,
  finishedAt: null,
  outcome: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
const agentJob = (overrides: object = {}) => ({
  id: JOB_ID,
  kind: 'hourly-triage',
  params: { sweepId: SWEEP_ID },
  status: 'succeeded',
  error: null,
  costUsd: 0.04,
  finishedAt: '2026-10-14T10:05:00.000Z',
  result: {
    summary: 'One real problem',
    findings: [reviewed],
    feedItems: [alertItem],
    notes: [{ campaignId: 'c1', note: 'Budget was raised on the 13th; pace follows.' }],
  },
  ...overrides,
});
const campaign = {
  id: 'c1',
  name: 'Bike bags',
  status: 'ENABLED',
  servingStatus: 'SERVING',
  primaryStatus: 'ELIGIBLE',
  primaryStatusReasons: [],
  budgetMicros: 2000000,
  biddingStrategyType: null,
  channelType: 'SEARCH',
};
const stats = { reviews: 3, agree: 2, disagree: 1, byKind: { alert: { agree: 2, disagree: 1 } } };
const ALERT_KEY = 'alert:spend-pace:campaign:c1';

const NOT_THE_SHAPE = /^Madison's answer did not have the shape the app expects, .+ \(Error ID: [A-Z0-9]{8}\)$/;

beforeEach(() => {
  vi.resetAllMocks();
  h.claimJob.mockResolvedValue(true);
  h.transaction.mockImplementation((run: (tx: unknown) => Promise<unknown>) => run(DB));
  h.listExistingDedupeKeys.mockResolvedValue(new Set());
  h.findSweep.mockResolvedValue(sweep);
  h.findJob.mockResolvedValue(jobRow());
  h.finishJob.mockResolvedValue(null);
  h.listLiveProblems.mockResolvedValue([findingRow()]);
  h.insertReviews.mockImplementation(async (_db, rows: unknown[]) => rows.length);
  h.upsertFeedItems.mockImplementation(async (_db, rows: unknown[]) => rows.length);
  h.listLiveProblemSeverities.mockResolvedValue(new Map([[FINDING_ID, 'warn']]));
  h.listLatestReviews.mockResolvedValue(new Map());
  h.listJobReviews.mockResolvedValue([]);
  h.countFeedItemFeedback.mockResolvedValue(stats);
  h.findFindingsByIds.mockResolvedValue([findingRow()]);
  h.listSweepFindingChanges.mockResolvedValue([]);
  h.listChangesByOrigin.mockResolvedValue([]);
  h.listAlertsForFindings.mockResolvedValue([]);
  h.listFeedItems.mockResolvedValue([]);
  h.listNotes.mockResolvedValue([]);
  h.listLatestScorecards.mockResolvedValue([]);
  h.listScorecardsForDate.mockResolvedValue([]);
  h.findLatestFeedItem.mockResolvedValue(null);
  h.findLatestSnapshot.mockResolvedValue({ id: 'snap', takenAt: NOW, payload: { campaigns: [campaign] } });
  h.listAdSetNames.mockResolvedValue(new Map());
});

describe('applyAgentJobResult', () => {
  it('stores the reviews, the alerts and the notes of a finished hourly triage and closes the job with what it kept', async () => {
    h.getAgentJob.mockResolvedValue(agentJob());
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toEqual({
      applied: true,
      kind: 'hourly-triage',
      stored: 1,
      confirmed: 0,
      items: 1,
      notes: 1,
    });
    expect(h.getAgentJob).toHaveBeenCalledWith({ jobId: JOB_ID });
    expect(h.findJob).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', jobId: JOB_ID, customerId: CUSTOMER });
    expect(h.insertReviews).toHaveBeenCalledWith(DB, [
      { ...reviewed, findingSeverity: 'warn', workspaceId: 'zernio', customerId: CUSTOMER, sweepStartedAt: NOW, jobId: JOB_ID },
    ]);
    expect(h.upsertFeedItems).toHaveBeenCalledWith(DB, [
      {
        workspaceId: 'zernio',
        customerId: CUSTOMER,
        kind: 'alert',
        dedupeKey: ALERT_KEY,
        campaignId: 'c1',
        title: 'Bike bags is overspending',
        body: '**Spend** is at 1.8x pace.',
        actions: [],
        importance: 'high',
        findingIds: [FINDING_ID],
        period: '2026-10-14',
        sourceJobId: JOB_ID,
        publishedAt: NOW,
      },
    ]);
    expect(h.upsertMadisonNote).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      customerId: CUSTOMER,
      campaignId: 'c1',
      campaignName: 'Bike bags',
      note: 'Budget was raised on the 13th; pace follows.',
      now: NOW,
    });
    expect(h.finishJob).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      jobId: JOB_ID,
      status: 'succeeded',
      costUsd: 0.04,
      finishedAt: new Date('2026-10-14T10:05:00.000Z'),
      outcome: { stored: 1, items: 2, skipped: 0 },
    });
  });
  it("confirms the finding's latest review instead of adding one when the verdict and importance repeat at the same severity", async () => {
    const latest = { id: 'r1', findingId: FINDING_ID, verdict: 'real', important: true, findingSeverity: 'warn' };
    h.listLatestReviews.mockResolvedValue(new Map([[FINDING_ID, latest]]));
    h.getAgentJob.mockResolvedValue(agentJob());
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toMatchObject({ applied: true, stored: 0, confirmed: 1 });
    expect(h.confirmReview).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', reviewId: 'r1', now: expect.any(Date) });
    expect(h.insertReviews).toHaveBeenCalledWith(DB, []);
    h.listLatestReviews.mockResolvedValue(new Map([[FINDING_ID, { ...latest, important: false }]]));
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toMatchObject({ stored: 1, confirmed: 0 });
    h.listLatestReviews.mockResolvedValue(new Map([[FINDING_ID, { ...latest, findingSeverity: 'info' }]]));
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toMatchObject({ stored: 1, confirmed: 0 });
  });
  it('keeps the review of a requested job even when it repeats the latest verdict', async () => {
    h.listLatestReviews.mockResolvedValue(
      new Map([[FINDING_ID, { id: 'r1', findingId: FINDING_ID, verdict: 'real', important: true, findingSeverity: 'warn' }]]),
    );
    h.findJob.mockResolvedValue(jobRow({ reason: 'requested' }));
    h.getAgentJob.mockResolvedValue(agentJob());
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toMatchObject({ stored: 1, confirmed: 0 });
    expect(h.confirmReview).not.toHaveBeenCalled();
  });
  it('rewrites an alert stored under the id of its first finding instead of adding a second one', async () => {
    h.listExistingDedupeKeys.mockResolvedValue(new Set([`alert:${FINDING_ID}`]));
    h.getAgentJob.mockResolvedValue(agentJob());
    await applyAgentJobResult({ jobId: JOB_ID, now: NOW });
    expect(h.upsertFeedItems.mock.calls[0][1].map((row: { dedupeKey: string }) => row.dedupeKey)).toEqual([`alert:${FINDING_ID}`]);
  });
  it('writes one row for two alerts that name the same signal, the one with the most findings', async () => {
    h.getAgentJob.mockResolvedValue(
      agentJob({
        result: {
          summary: 's',
          findings: [],
          feedItems: [alertItem, { ...alertItem, findingIds: [FINDING_ID, OTHER_FINDING_ID] }],
          notes: [],
        },
      }),
    );
    await applyAgentJobResult({ jobId: JOB_ID, now: NOW });
    const rows = h.upsertFeedItems.mock.calls[0][1];
    expect(rows).toHaveLength(1);
    expect(rows[0].findingIds).toEqual([FINDING_ID, OTHER_FINDING_ID]);
  });
  it('drops a review of a finding that is not live for the customer and counts it as skipped', async () => {
    h.getAgentJob.mockResolvedValue(
      agentJob({ result: { summary: 's', findings: [reviewed, { ...reviewed, findingId: OTHER_FINDING_ID }], feedItems: [], notes: [] } }),
    );
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toMatchObject({ stored: 1, items: 0, notes: 0 });
    expect(h.listLiveProblemSeverities).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      customerId: CUSTOMER,
      ids: [FINDING_ID, OTHER_FINDING_ID],
    });
    expect(h.insertReviews.mock.calls[0][1].map((row: { findingId: string }) => row.findingId)).toEqual([FINDING_ID]);
    expect(h.finishJob).toHaveBeenCalledWith(DB, expect.objectContaining({ outcome: { stored: 1, items: 0, skipped: 1 } }));
    expect(h.upsertFeedItems).toHaveBeenCalledWith(DB, []);
    expect(h.findLatestSnapshot).not.toHaveBeenCalled();
  });
  it('stores nothing and closes the job as failed or invalid when madison-agentd says so', async () => {
    h.getAgentJob.mockResolvedValue(
      agentJob({ status: 'failed', result: null, error: { code: 'internal', message: 'usage limit reached' } }),
    );
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toEqual({ applied: false, reason: 'job-failed' });
    expect(h.finishJob).toHaveBeenLastCalledWith(DB, {
      workspaceId: 'zernio',
      jobId: JOB_ID,
      status: 'failed',
      costUsd: 0.04,
      finishedAt: new Date('2026-10-14T10:05:00.000Z'),
      outcome: {
        stored: 0,
        items: 0,
        skipped: 0,
        error: expect.stringMatching(
          /^The job did not finish, and Madison does not know why\. Later checks run as planned\. \(Error ID: [A-Z0-9]{8}\)$/,
        ),
      },
    });
    h.getAgentJob.mockResolvedValue(
      agentJob({
        status: 'failed',
        result: null,
        error: { code: 'invalid_result', message: 'feedItems[0] names a finding not in the input' },
      }),
    );
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toEqual({ applied: false, reason: 'invalid-result' });
    expect(h.finishJob).toHaveBeenLastCalledWith(
      DB,
      expect.objectContaining({
        status: 'invalid-result',
        outcome: { stored: 0, items: 0, skipped: 0, error: expect.stringMatching(NOT_THE_SHAPE) },
      }),
    );
    // Each: what happened to the job, and the raw error under the id that the person sees.
    expect(h.warn).toHaveBeenCalledTimes(4);
    expect(h.warn.mock.calls.map(([line]) => line).join('\n')).toContain('usage limit reached');
    expect(h.insertReviews).not.toHaveBeenCalled();
    expect(h.upsertFeedItems).not.toHaveBeenCalled();
  });
  it.each([
    [{ result: { summary: 's', findings: [{ ...reviewed, confidence: 2 }], feedItems: [], notes: [] } }],
    [{ result: { summary: 1 } }],
    [{ result: { summary: 's', findings: [], feedItems: [{ ...alertItem, kind: 'brief' }], notes: [] } }],
  ])('closes the job as invalid-result and stores nothing when the result does not match the kind: %j', async (overrides) => {
    h.getAgentJob.mockResolvedValue(agentJob(overrides));
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toEqual({ applied: false, reason: 'invalid-result' });
    expect(h.finishJob).toHaveBeenCalledWith(
      DB,
      expect.objectContaining({
        status: 'invalid-result',
        outcome: expect.objectContaining({ error: expect.stringMatching(NOT_THE_SHAPE) }),
      }),
    );
    expect(h.warn).toHaveBeenCalledTimes(2);
    expect(h.insertReviews).not.toHaveBeenCalled();
  });
  it('accepts an empty triage: no findings, no items, no notes', async () => {
    h.getAgentJob.mockResolvedValue(
      agentJob({ costUsd: 0, result: { summary: 'No findings to review in this sweep.', findings: [], feedItems: [], notes: [] } }),
    );
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toEqual({
      applied: true,
      kind: 'hourly-triage',
      stored: 0,
      confirmed: 0,
      items: 0,
      notes: 0,
    });
    expect(h.finishJob).toHaveBeenCalledWith(
      DB,
      expect.objectContaining({ status: 'succeeded', costUsd: 0, outcome: { stored: 0, items: 0, skipped: 0 } }),
    );
  });
  it('stores a daily review: the brief with the write-up and its dated watchlist, the alert and the notes, and no digest', async () => {
    const watch = { campaignId: 'c1', concern: 'cpa', level: 'watch', reason: 'CPA 20% over target', value: 144, reference: 120 };
    const second = { campaignId: 'c2', concern: 'volume', level: 'act', reason: 'Half the clicks', value: 40, reference: 80 };
    h.findJob.mockResolvedValue(jobRow({ kind: 'daily-review', params: { date: '2026-10-14' }, reason: 'scheduled', candidates: [] }));
    h.findLatestFeedItem.mockResolvedValue({
      id: 'b0',
      period: '2026-10-13',
      writeup: {
        watchlist: [
          { ...watch, since: '2026-10-11' },
          { campaignId: 'c9', concern: 'ctr', level: 'watch', reason: 'r', value: null, reference: null, since: '2026-10-12' },
        ],
      },
    });
    const report = {
      noticing: ['Spend is steady.'],
      fyi: [],
      watchlist: [watch, second],
      campaigns: [{ campaignId: 'c1', read: 'Holding.' }],
      changes: ['Budget raised on c1.'],
    };
    h.getAgentJob.mockResolvedValue(
      agentJob({
        kind: 'daily-review',
        params: { date: '2026-10-14' },
        result: {
          findings: [reviewed],
          feedItems: [
            { kind: 'brief', campaignId: null, findingIds: [], title: 'Tuesday brief', body: '', actions: [], importance: 'normal' },
            alertItem,
          ],
          report,
          notes: [],
        },
      }),
    );
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toEqual({
      applied: true,
      kind: 'daily-review',
      stored: 1,
      confirmed: 0,
      items: 2,
      notes: 0,
    });
    const rows = h.upsertFeedItems.mock.calls[0][1];
    expect(rows.map((row: { dedupeKey: string; period: string }) => [row.dedupeKey, row.period])).toEqual([
      ['brief:2026-10-14', '2026-10-14'],
      [ALERT_KEY, '2026-10-14'],
    ]);
    expect(rows[0].writeup).toEqual({
      ...report,
      watchlist: [
        { ...watch, since: '2026-10-11' },
        { ...second, since: '2026-10-14' },
      ],
    });
    expect(rows[1]).not.toHaveProperty('writeup');
    expect(h.finishJob).toHaveBeenCalledWith(
      DB,
      expect.objectContaining({ status: 'succeeded', outcome: { stored: 1, items: 2, skipped: 0 } }),
    );
  });
  it('writes an empty write-up when the daily review sent none', async () => {
    h.findJob.mockResolvedValue(jobRow({ kind: 'daily-review', params: { date: '2026-10-14' }, reason: 'scheduled', candidates: [] }));
    h.getAgentJob.mockResolvedValue(
      agentJob({
        kind: 'daily-review',
        result: {
          findings: [],
          feedItems: [{ kind: 'brief', campaignId: null, findingIds: [], title: 'Quiet day', body: '', actions: [], importance: 'low' }],
          notes: [],
        },
      }),
    );
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toMatchObject({ applied: true, items: 1 });
    expect(h.upsertFeedItems.mock.calls[0][1][0].writeup).toEqual({ noticing: [], fyi: [], watchlist: [], campaigns: [], changes: [] });
  });
  it('stores the weekly review with its write-up on the item', async () => {
    h.findJob.mockResolvedValue(
      jobRow({ kind: 'weekly-review', params: { weekEnding: '2026-10-10' }, reason: 'scheduled', candidates: [] }),
    );
    const report = {
      noticing: ['Two campaigns lost to budget.'],
      fyi: ['Conversion lag closed.'],
      watchlist: [],
      campaigns: [{ campaignId: 'c1', read: 'Holding.' }],
      changes: ['Budget raised on c1.'],
    };
    h.getAgentJob.mockResolvedValue(
      agentJob({
        kind: 'weekly-review',
        result: {
          feedItem: {
            kind: 'weekly',
            campaignId: null,
            findingIds: [],
            title: 'Week to 10 Oct',
            body: '',
            actions: [],
            importance: 'normal',
          },
          report,
          notes: [{ campaignId: 'c1', note: 'Hold.' }],
        },
      }),
    );
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toEqual({
      applied: true,
      kind: 'weekly-review',
      stored: 0,
      confirmed: 0,
      items: 1,
      notes: 1,
    });
    const [row] = h.upsertFeedItems.mock.calls[0][1];
    expect(row).toMatchObject({ kind: 'weekly', dedupeKey: 'weekly:2026-10-10', period: '2026-10-10', writeup: report });
    expect(h.insertReviews).not.toHaveBeenCalled();
  });
  it.each([
    ['unknown-kind', { kind: 'sweep-review' }],
    ['not-finished', { status: 'running' }],
  ])('applies nothing and says %s', async (reason, overrides) => {
    h.getAgentJob.mockResolvedValue(agentJob(overrides));
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toEqual({ applied: false, reason });
    expect(h.insertReviews).not.toHaveBeenCalled();
    expect(h.finishJob).not.toHaveBeenCalled();
  });
  it('applies a job only once: a retried callback for a job the claim finds closed stores nothing', async () => {
    h.getAgentJob.mockResolvedValue(agentJob());
    h.claimJob.mockResolvedValue(false);
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toEqual({ applied: false, reason: 'already-applied' });
    expect(h.insertReviews).not.toHaveBeenCalled();
    expect(h.finishJob).not.toHaveBeenCalled();
  });
  describe('with the claim the database grants once', () => {
    // The conditional update: the first claim of an open job wins; a transaction that throws rolls its claim back.
    let open: boolean;
    beforeEach(() => {
      open = true;
      h.claimJob.mockImplementation(async () => {
        const won = open;
        open = false;
        return won;
      });
      h.transaction.mockImplementation(async (run: (tx: unknown) => Promise<unknown>) => {
        const before = open;
        try {
          return await run(DB);
        } catch (error) {
          open = before;
          throw error;
        }
      });
      h.getAgentJob.mockResolvedValue(agentJob());
    });
    it('applies a result once when the agent retries while the first callback still writes', async () => {
      let finishWrite = () => {};
      h.insertReviews.mockImplementation(
        (_db, rows: unknown[]) =>
          new Promise((resolve) => {
            finishWrite = () => resolve(rows.length);
          }),
      );
      const first = applyAgentJobResult({ jobId: JOB_ID, now: NOW });
      await vi.waitFor(() => expect(h.insertReviews).toHaveBeenCalledTimes(1));
      expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toEqual({ applied: false, reason: 'already-applied' });
      finishWrite();
      expect(await first).toMatchObject({ applied: true, stored: 1 });
      expect(h.insertReviews).toHaveBeenCalledTimes(1);
      expect(h.finishJob).toHaveBeenCalledTimes(1);
      expect(h.claimJob).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', jobId: JOB_ID, status: 'succeeded' });
    });
    it('rolls the claim back with a write that fails, so the retry applies the result', async () => {
      h.insertReviews.mockRejectedValueOnce(new Error('connection reset'));
      await expect(applyAgentJobResult({ jobId: JOB_ID, now: NOW })).rejects.toThrow('connection reset');
      expect(h.finishJob).not.toHaveBeenCalled();
      expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toMatchObject({ applied: true, stored: 1 });
      expect(h.finishJob).toHaveBeenCalledTimes(1);
    });
    it('rolls the claim back when the close fails, so the retry closes the job', async () => {
      h.getAgentJob.mockResolvedValue(agentJob({ status: 'failed', result: null, error: { code: 'timeout', message: 'took too long' } }));
      h.finishJob.mockRejectedValueOnce(new Error('connection reset'));
      await expect(applyAgentJobResult({ jobId: JOB_ID, now: NOW })).rejects.toThrow('connection reset');
      expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toEqual({ applied: false, reason: 'job-failed' });
      expect(h.finishJob).toHaveBeenCalledTimes(2);
      // Only the try that was stored: its two lines.
      expect(h.warn).toHaveBeenCalledTimes(2);
    });
    it('closes a failed job once', async () => {
      h.getAgentJob.mockResolvedValue(agentJob({ status: 'failed', result: null, error: { code: 'timeout', message: 'took too long' } }));
      const answers = await Promise.all([
        applyAgentJobResult({ jobId: JOB_ID, now: NOW }),
        applyAgentJobResult({ jobId: JOB_ID, now: NOW }),
      ]);
      expect(answers).toEqual([
        { applied: false, reason: 'job-failed' },
        { applied: false, reason: 'already-applied' },
      ]);
      expect(h.claimJob).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', jobId: JOB_ID, status: 'failed' });
      expect(h.finishJob).toHaveBeenCalledTimes(1);
    });
  });
  it('says unknown-job when the app never asked for the job', async () => {
    h.getAgentJob.mockResolvedValue(agentJob());
    h.findJob.mockResolvedValue(null);
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: NOW })).toEqual({ applied: false, reason: 'unknown-job' });
    expect(h.insertReviews).not.toHaveBeenCalled();
    expect(h.finishJob).not.toHaveBeenCalled();
  });
});

describe('readHourlyTriageInput', () => {
  it('is null for a sweep, or a job, that does not exist', async () => {
    h.findSweep.mockResolvedValueOnce(null);
    expect(await readHourlyTriageInput({ jobId: JOB_ID, sweepId: SWEEP_ID, now: NOW })).toBeNull();
    h.findJob.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    expect(await readHourlyTriageInput({ jobId: JOB_ID, sweepId: SWEEP_ID, now: NOW })).toBeNull();
  });
  it('reads exactly the requested findings, resolved ones included, with no sweep, only their campaigns, and what the agent can look up', async () => {
    const resolved = findingRow({
      id: OTHER_FINDING_ID,
      key: 'cpc-drift:campaign:c2',
      checkKey: 'cpc-drift',
      state: 'resolved',
      scope: { campaignId: 'c2' },
    });
    h.findFindingsByIds.mockResolvedValue([resolved, findingRow()]);
    h.findJob.mockResolvedValue(
      jobRow({ sweepId: null, reason: 'requested', params: { findingIds: `${FINDING_ID},${OTHER_FINDING_ID}` }, candidates: [] }),
    );
    h.findLatestSnapshot.mockResolvedValue({
      id: 'snap',
      takenAt: NOW,
      payload: { campaigns: [campaign, { ...campaign, id: 'c2' }, { ...campaign, id: 'c3' }] },
    });

    const input = await readHourlyTriageInput({ jobId: JOB_ID, now: NOW });

    expect(input?.sweep).toBeNull();
    expect(input?.findings.map((finding) => [finding.id, finding.why])).toEqual([
      [FINDING_ID, 'requested'],
      [OTHER_FINDING_ID, 'requested'],
    ]);
    expect(input?.campaigns.map((found) => found.id)).toEqual(['c1', 'c2']);
    expect(input?.lookups.tools).toContain('listAdAccountActivity');
    expect(h.findSweep).not.toHaveBeenCalled();
    expect(h.listChangesByOrigin).toHaveBeenCalledWith(DB, expect.objectContaining({ onCampaigns: ['c1', 'c2'] }));
  });
  it('is null without a sweep or a job to read for', async () => {
    expect(await readHourlyTriageInput({ jobId: null, now: NOW })).toBeNull();
  });
  it("answers the job's candidates in the gate's order with why they are there, what this sweep did to them, their last review and the alert standing on them", async () => {
    h.listLiveProblems.mockResolvedValue([
      findingRow({ id: OTHER_FINDING_ID, key: 'cpc-drift:campaign:c2', checkKey: 'cpc-drift', scope: { campaignId: 'c2' } }),
      findingRow(),
      findingRow({
        id: '65f00000000000000000aaaa',
        key: 'budget-limited:campaign:c3',
        checkKey: 'budget-limited',
        scope: { campaignId: 'c3' },
      }),
      findingRow({
        id: '65f00000000000000000bbbb',
        key: 'search-term-waste:x',
        checkKey: 'search-term-waste',
        scope: { campaignId: 'c3' },
      }),
    ]);
    h.listSweepFindingChanges.mockResolvedValue([{ findingId: FINDING_ID, type: 'escalated' }]);
    h.listLatestReviews.mockResolvedValue(
      new Map([[FINDING_ID, { ...reviewed, id: 'r1', customerId: CUSTOMER, jobId: 'j0', createdAt: NOW, updatedAt: NOW }]]),
    );
    h.listAlertsForFindings.mockResolvedValue([
      {
        id: 'i2',
        findingIds: [FINDING_ID],
        title: 'Still overspending',
        sourceJobId: 'j2',
        publishedAt: new Date('2026-10-14T09:00:00Z'),
        feedback: 'disagree',
        feedbackNote: 'Planned raise, not useful',
      },
      {
        id: 'i1',
        findingIds: [FINDING_ID],
        title: 'Overspending (yesterday)',
        sourceJobId: 'j1',
        publishedAt: new Date('2026-10-13T09:00:00Z'),
      },
    ]);
    h.listJobReviews.mockResolvedValue([{ jobId: 'j2', findingId: FINDING_ID, verdict: 'expected' }]);
    h.findJob.mockResolvedValue(
      jobRow({
        candidates: [
          { findingId: FINDING_ID, severity: 'warn', evidence: { ratio: 1.8 }, why: 'opened' },
          { findingId: OTHER_FINDING_ID, severity: 'warn', evidence: {}, why: 'stale' },
        ],
      }),
    );

    const input = await readHourlyTriageInput({ jobId: JOB_ID, sweepId: SWEEP_ID, now: NOW });

    expect(input?.sweep).toEqual({
      id: SWEEP_ID,
      kind: 'hourly',
      status: 'ok',
      startedAt: NOW.toISOString(),
      finishedAt: NOW.toISOString(),
      summary: sweep.summary,
    });
    expect(input?.account).toEqual({
      platform: 'google',
      customerId: CUSTOMER,
      currency: 'EUR',
      timeZone: 'Europe/Berlin',
      now: NOW.toISOString(),
      accountDate: '2026-10-14',
    });
    expect(input?.findings.map((finding) => finding.id)).toEqual([FINDING_ID, OTHER_FINDING_ID]);
    expect(input?.omitted).toEqual({ count: 1, byCheck: { 'budget-limited': 1 } });
    expect(input?.findings[0]).toEqual(
      expect.objectContaining({
        id: FINDING_ID,
        headline: 'Bike bags is spending much faster than usual',
        changedThisSweep: 'escalated',
        why: 'opened',
        openAlert: {
          feedItemId: 'i2',
          title: 'Still overspending',
          verdict: 'expected',
          publishedAt: '2026-10-14T09:00:00.000Z',
          usefulness: 'not-useful',
          usefulnessNote: 'Planned raise, not useful',
        },
        previousReview: {
          important: true,
          verdict: 'real',
          confidence: 0.7,
          cause: 'Budget raised',
          explanation: 'Spend follows the budget.',
          proposedFix: null,
          reviewedAt: NOW.toISOString(),
        },
      }),
    );
    expect(input?.findings[0]).not.toHaveProperty('feedbackHistory');
    expect(h.listAlertsForFindings).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      customerId: CUSTOMER,
      findingIds: [FINDING_ID, OTHER_FINDING_ID],
    });
    expect(h.listJobReviews).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', jobIds: ['j2', 'j1'] });
    expect(input?.findings[0]).not.toHaveProperty('review');
    expect(input?.findings[0]).not.toHaveProperty('prescore');
    expect(input?.findings[0]).not.toHaveProperty('scorecard');

    // A problem that the job only stands for is not shown: it is counted.
    h.findJob.mockResolvedValue(
      jobRow({
        candidates: [
          { findingId: FINDING_ID, severity: 'warn', evidence: { ratio: 1.8 }, why: 'opened' },
          { findingId: OTHER_FINDING_ID, severity: 'warn', evidence: {}, why: 'stale', leftOut: true },
        ],
      }),
    );
    const first = await readHourlyTriageInput({ jobId: JOB_ID, sweepId: SWEEP_ID, now: NOW });
    expect(first?.findings.map((finding) => finding.id)).toEqual([FINDING_ID]);
    expect(first?.omitted.count).toBe(2);
  });
  it("leaves out an alert older than the finding, and reads the verdict as real when the alert's job left no review", async () => {
    h.listAlertsForFindings.mockResolvedValue([
      { id: 'i0', findingIds: [FINDING_ID], title: 'Last week', sourceJobId: 'j0', publishedAt: new Date('2026-10-07T09:00:00Z') },
    ]);
    expect((await readHourlyTriageInput({ jobId: JOB_ID, sweepId: SWEEP_ID, now: NOW }))?.findings[0].openAlert).toBeNull();
    h.listAlertsForFindings.mockResolvedValue([
      { id: 'i1', findingIds: [FINDING_ID], title: 'Today', sourceJobId: 'j1', publishedAt: new Date('2026-10-14T09:00:00Z') },
    ]);
    expect((await readHourlyTriageInput({ jobId: JOB_ID, sweepId: SWEEP_ID, now: NOW }))?.findings[0].openAlert).toMatchObject({
      feedItemId: 'i1',
      verdict: 'real',
    });
  });
  it("sends the campaigns with their scorecard, the week of changes on the candidates' campaigns by who made them, the notes, the alerts of the last two days and how staff rated the feed items", async () => {
    const settled = { w0: { spend: 1 }, w1: { spend: 2 }, w2: { spend: 3 } };
    const scorecard = { id: 'sc1', campaignId: 'c1', date: '2026-10-13', windows: settled };
    // The Monitoring page's unsettled last seven days are not part of what triage reads.
    h.listLatestScorecards.mockResolvedValue([
      { ...scorecard, windows: { ...settled, recent: { from: '2026-10-07', to: '2026-10-13', spend: 9 } } },
    ]);
    const change = {
      operation: 'UPDATE',
      resourceType: 'CAMPAIGN_BUDGET',
      resourceName: 'customers/1/campaignBudgets/7',
      client: 'GOOGLE_ADS_WEB_CLIENT',
      old: { amountMicros: '1000000' },
      new: { amountMicros: '2000000' },
    };
    h.listChangesByOrigin.mockImplementation(async (_db, { origin }: { origin: string }) =>
      origin === 'staff'
        ? [
            {
              id: 'e1',
              type: 'change',
              at: NOW,
              actor: 'mia@example.com',
              severity: 'warn',
              campaignId: 'c1',
              adGroupId: null,
              details: { change },
            },
          ]
        : [
            {
              id: 'e2',
              type: 'change',
              at: NOW,
              actor: null,
              severity: 'info',
              campaignId: 'c1',
              adGroupId: null,
              details: { change: { ...change, client: 'GOOGLE_ADS_AUTOMATED_RULE', resourceType: 'AD' } },
            },
          ],
    );
    h.listNotes.mockResolvedValue([
      {
        campaignId: 'c1',
        campaignName: 'Bike bags',
        staffNote: 'Seasonal push',
        madisonNote: 'Pace follows the budget.',
        madisonNoteAt: NOW,
      },
    ]);
    h.listFeedItems.mockResolvedValue([{ id: 'i1', campaignId: 'c1', findingIds: [FINDING_ID], title: 'Overspending', publishedAt: NOW }]);

    const input = await readHourlyTriageInput({ jobId: JOB_ID, sweepId: SWEEP_ID, now: NOW });

    expect(h.listChangesByOrigin).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      customerId: CUSTOMER,
      since: new Date('2026-10-07T10:00:00Z'),
      origin: 'staff',
      limit: 60,
      onCampaigns: ['c1'],
    });
    expect(h.listChangesByOrigin).toHaveBeenCalledWith(DB, expect.objectContaining({ origin: 'platform', onCampaigns: ['c1'] }));
    expect(input?.changes.staff).toEqual([
      expect.objectContaining({
        at: NOW.toISOString(),
        actor: 'mia@example.com',
        operation: 'UPDATE',
        resourceType: 'CAMPAIGN_BUDGET',
        campaignId: 'c1',
        campaignName: 'Bike bags',
        adGroupId: null,
        text: 'mia@example.com changed a campaign budget',
        movesSpend: true,
        fields: [expect.objectContaining({ label: expect.any(String) })],
      }),
    ]);
    expect(input?.changes.platform).toEqual([
      expect.objectContaining({ client: 'GOOGLE_ADS_AUTOMATED_RULE', resourceType: 'AD', movesSpend: false, fields: [] }),
    ]);
    expect(input?.campaigns).toEqual([{ ...campaign, role: null, today: null, scorecard }]);
    expect(input?.notes).toEqual([
      {
        campaignId: 'c1',
        campaignName: 'Bike bags',
        staffNote: 'Seasonal push',
        madisonNote: 'Pace follows the budget.',
        madisonNoteAt: NOW.toISOString(),
      },
    ]);
    expect(input?.lastBrief).toBeNull();
    h.findLatestFeedItem.mockResolvedValue({ period: '2026-10-13', body: 'Yesterday was quiet.', writeup: { watchlist: [] } });
    expect((await readHourlyTriageInput({ jobId: JOB_ID, sweepId: SWEEP_ID, now: NOW }))?.lastBrief).toEqual({
      date: '2026-10-13',
      body: 'Yesterday was quiet.',
      watchlist: [],
    });
    expect(h.listFeedItems).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      customerId: CUSTOMER,
      since: new Date('2026-10-12T10:00:00Z'),
      kinds: ['alert'],
      limit: 50,
      offset: 0,
    });
    expect(input?.recentAlerts).toEqual([
      { feedItemId: 'i1', campaignId: 'c1', findingIds: [FINDING_ID], title: 'Overspending', publishedAt: NOW.toISOString() },
    ]);
    expect(input?.feedbackStats).toEqual(stats);
  });
  it("readSweepReviewInput reads every live problem as a stale candidate, without a job, under the gate's cap and without the signals", async () => {
    h.listLiveProblems.mockResolvedValue([
      findingRow(),
      findingRow({ id: OTHER_FINDING_ID, key: 'k2', severity: 'critical' }),
      findingRow({ id: '65f00000000000000000aaaa', key: 'search-term-waste:x', checkKey: 'search-term-waste' }),
    ]);
    const input = await readSweepReviewInput({ sweepId: SWEEP_ID, now: NOW });
    expect(h.findJob).not.toHaveBeenCalled();
    expect(input?.findings.map((finding) => [finding.id, finding.why])).toEqual([
      [OTHER_FINDING_ID, 'stale'],
      [FINDING_ID, 'stale'],
    ]);
    expect(input?.omitted).toEqual({ count: 0, byCheck: {} });
  });
  it('holds at most maxCandidates problems when hundreds of findings are live, and asks about no signal', async () => {
    const rows = Array.from({ length: 300 }, (_, index) =>
      findingRow({
        id: `65f000000000000000000${String(index).padStart(3, '0')}`,
        key: `k${index}`,
        scope: { campaignId: `c${index % 20}` },
        ...(index < 140
          ? { checkKey: 'search-term-waste', lifecycle: 'condition' }
          : index < 280
            ? { checkKey: 'off-brand', severity: 'info' }
            : index < 290
              ? { checkKey: 'budget-limited' }
              : { checkKey: 'status-flip', lifecycle: 'event' }),
      }),
    );
    h.listLiveProblems.mockResolvedValue(rows);
    const input = await readSweepReviewInput({ sweepId: SWEEP_ID, now: NOW });
    expect(input?.findings).toHaveLength(20);
    expect(input?.findings.every((finding) => ['budget-limited', 'status-flip'].includes(finding.checkKey))).toBe(true);
    h.listLiveProblems.mockResolvedValue([
      ...rows,
      ...Array.from({ length: 30 }, (_, index) =>
        findingRow({ id: `65f00000000000000000f${String(index).padStart(3, '0')}`, key: `p${index}` }),
      ),
    ]);
    const crowded = await readSweepReviewInput({ sweepId: SWEEP_ID, now: NOW });
    expect(crowded?.findings).toHaveLength(40);
    expect(crowded?.omitted).toEqual({ count: 10, byCheck: { 'spend-pace': 10 } });
  });
});

describe('Meta jobs', () => {
  const META = 'act_1234567890';
  const onlyMeta =
    <T>(row: T) =>
    async (_db: unknown, { customerId }: { customerId: string }) =>
      customerId === META ? row : null;

  it("reads a Meta job's input from the Meta account, with its platform, currency, time zone and CPL target", async () => {
    h.findJob.mockImplementation(onlyMeta(jobRow({ customerId: META })));
    h.findSweep.mockImplementation(onlyMeta(sweep));
    h.listLiveProblems.mockResolvedValue([findingRow({ customerId: META })]);
    const input = await readHourlyTriageInput({ jobId: JOB_ID, sweepId: SWEEP_ID, now: NOW });
    expect(h.findSweep).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', sweepId: SWEEP_ID, customerId: META });
    expect(h.listLiveProblems).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', customerId: META });
    expect(input?.account).toEqual({
      platform: 'meta',
      customerId: META,
      currency: 'EUR',
      timeZone: 'America/New_York',
      now: NOW.toISOString(),
      accountDate: '2026-10-14',
    });
    expect(input?.findings.map((finding) => finding.id)).toEqual([FINDING_ID]);
  });

  it("applies a Meta job's result to the Meta account, dated in its own time zone", async () => {
    h.getAgentJob.mockResolvedValue(agentJob());
    h.findJob.mockImplementation(onlyMeta(jobRow({ customerId: META })));
    h.findFindingsByIds.mockResolvedValue([findingRow({ customerId: META })]);
    const early = new Date('2026-10-14T03:00:00Z');
    expect(await applyAgentJobResult({ jobId: JOB_ID, now: early })).toMatchObject({ applied: true });
    expect(h.listLiveProblemSeverities).toHaveBeenCalledWith(DB, expect.objectContaining({ customerId: META }));
    expect(h.upsertFeedItems.mock.calls[0][1][0]).toMatchObject({ customerId: META, period: '2026-10-13' });
  });
});
