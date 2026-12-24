import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setZernioReads, type ZernioReads } from '@madison/core/ads/zernio-reads';
import { companyConfig } from '@madison/core/madison/company-config';
import { madisonAccounts, madisonConfig, madisonAccount, RULE_CHECK_KIND, type MadisonConfig } from '@madison/core/madison/config';
import { checkOf, madisonRules, readsHourlyWindow } from '@madison/core/madison/rules/definitions';
import type { MadisonDb, RuleCheckState, StateRow } from '@madison/core/madison/types';
import { runInWorkspaceContext } from '@madison/core/madison/workspace-context-store';
import { keyword } from '@madison/core/madison/__tests__/keyword-fixtures';
import { fetchSources, type SourceContext, type SourceResults } from './sources';
import { ACTIVITY, LIVE_CAMPAIGNS } from './sources/meta/fixtures';
import type { ZernioClient } from './zernio-client';

const h = vi.hoisted(() => ({
  insertRunningSweep: vi.fn(),
  findRunningSweep: vi.fn(),
  markAbandonedSweeps: vi.fn(),
  finishSweep: vi.fn(),
  saveSweepResults: vi.fn(),
  listLiveFindings: vi.fn(),
  recordRunFailure: vi.fn(),
  findState: vi.fn(),
  saveState: vi.fn(),
  saveSnapshot: vi.fn(),
  listStaffChangedCampaignIds: vi.fn(),
  pruneHistory: vi.fn(),
  takeTurn: vi.fn(),
  upsertScorecards: vi.fn(),
  replaceAudit: vi.fn(),
  listSweepFindingChanges: vi.fn(),
  listRecentJobs: vi.fn(),
  hadHourlyReview: vi.fn(),
  listRecentlyResolvedFindings: vi.fn(),
  listRuleFollows: vi.fn(),
  listEvents: vi.fn(),
  askSearchIntents: vi.fn(),
  noSearchIntents: false,
  checksToAdd: vi.fn(),
  notMadeChecks: vi.fn(),
  readCheckSave: vi.fn(),
  noteCheckOfLogin: vi.fn(),
}));
vi.mock('@madison/core/madison/setup/login-rules', () => ({ noteCheckOfLogin: h.noteCheckOfLogin }));
// The test company's settings, or the same without `searchIntents` while `h.noSearchIntents` is set.
vi.mock('@madison/core/madison/company-config', async (importOriginal) => {
  const real = await importOriginal<typeof import('@madison/core/madison/company-config')>();
  return {
    ...real,
    companyConfig: () => (h.noSearchIntents ? { ...real.companyConfig(), searchIntents: undefined } : real.companyConfig()),
  };
});
vi.mock('@madison/core/madison/repositories/sweeps.repository', () => ({
  insertRunningSweep: h.insertRunningSweep,
  findRunningSweep: h.findRunningSweep,
  markAbandonedSweeps: h.markAbandonedSweeps,
  finishSweep: h.finishSweep,
}));
vi.mock('@madison/core/madison/repositories/events.repository', () => ({
  recordRunFailure: h.recordRunFailure,
  listStaffChangedCampaignIds: h.listStaffChangedCampaignIds,
  listSweepFindingChanges: h.listSweepFindingChanges,
  listEvents: h.listEvents,
}));
vi.mock('@madison/core/madison/repositories/agent-jobs.repository', () => ({
  listRecentJobs: h.listRecentJobs,
  hadHourlyReview: h.hadHourlyReview,
}));
vi.mock('@madison/core/madison/repositories/check-save.repository', async (original) => ({
  ...(await original<object>()),
  readCheckSave: h.readCheckSave,
}));
vi.mock('@madison/core/madison/setup/left-out-rules', () => ({ checksToAdd: h.checksToAdd }));
vi.mock('@madison/core/madison/setup/not-made-checks', () => ({ notMadeChecks: h.notMadeChecks }));
// Its own tests have a real database (cloud/sweep-turns.test.ts).
vi.mock('@madison/core/madison/repositories/sweep-turns.repository', async (original) => ({
  ...(await original<object>()),
  takeSweepTurn: h.takeTurn,
  whileSweepRuns: (tx: unknown, _row: unknown, write: (tx: unknown) => Promise<unknown>) => write(tx),
}));
vi.mock('@madison/core/madison/repositories/retention.repository', () => ({ pruneHistory: h.pruneHistory }));
vi.mock('@madison/core/madison/repositories/keyword-audits.repository', () => ({ replaceAudit: h.replaceAudit }));
vi.mock('@madison/core/madison/ask-search-intents', () => ({ askSearchIntents: h.askSearchIntents }));
vi.mock('@madison/core/madison/repositories/scorecards.repository', () => ({ upsertScorecards: h.upsertScorecards }));
vi.mock('@madison/core/madison/repositories/state.repository', () => ({ findState: h.findState, saveState: h.saveState }));
vi.mock('@madison/core/madison/repositories/findings.repository', () => ({
  CHANGE_CHECK_KEY: 'unexpected-change',
  listLiveFindings: h.listLiveFindings,
  listRecentlyResolvedFindings: h.listRecentlyResolvedFindings,
}));
vi.mock('@madison/core/madison/repositories/sweep-results.repository', () => ({ saveSweepResults: h.saveSweepResults }));
vi.mock('@madison/core/madison/repositories/snapshots.repository', () => ({ saveSnapshot: h.saveSnapshot }));
vi.mock('@madison/core/madison/repositories/rule-follows.repository', async (original) => ({
  ...(await original<typeof import('@madison/core/madison/repositories/rule-follows.repository')>()),
  listRuleFollows: h.listRuleFollows,
}));

import { type ReadBrainFile, runSweep } from './run-sweep';
import { runSweeps } from './run-sweeps';

const NOW = new Date('2026-10-08T10:07:00Z');
const db = { select: vi.fn(), insert: vi.fn(), update: vi.fn(), delete: vi.fn(), transaction: vi.fn() } as unknown as MadisonDb;
const client = { get: vi.fn() } as unknown as ZernioClient;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const sleep = async () => {};
const config = { ...madisonConfig(), timeZone: 'UTC' };
const campaign = {
  id: 'c1',
  name: 'Brand',
  status: 'ENABLED',
  servingStatus: 'SERVING',
  primaryStatus: 'ELIGIBLE',
  primaryStatusReasons: [],
  budgetMicros: 1,
  budgetId: null,
  biddingStrategyType: null,
  channelType: 'SEARCH',
};

const state = (stored: Partial<StateRow>): StateRow => ({
  workspaceId: 'zernio',
  customerId: config.customerId,
  changeEventCursor: null,
  pendingFindings: null,
  snapshot: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...stored,
});
const budgetChange = {
  eventTime: '2026-10-08 09:30:00.000000',
  at: new Date('2026-10-08T09:30:00Z'),
  actor: 'mia',
  campaignId: 'c1',
  adGroupId: null,
  changedFields: ['amountMicros'],
  severity: 'warn' as const,
  change: {
    operation: 'UPDATE',
    resourceType: 'CAMPAIGN_BUDGET',
    resourceName: 'customers/1/campaignBudgets/7',
    client: 'GOOGLE_ADS_API',
    old: { amountMicros: '1' },
    new: { amountMicros: '2' },
  },
};

/** Every hourly rule of the account ran just now and holds no alert. */
const quietRules = (account: MadisonConfig): RuleCheckState[] =>
  madisonRules(account).flatMap(({ checkKey, body }) =>
    RULE_CHECK_KIND[checkKey] === 'hourly'
      ? [
          {
            checkKey,
            ruleId: body.name,
            lastRun: { ranAt: NOW.toISOString(), outcome: 'no_match' as const, today: '2026-10-08', hourlyThrough: null },
            openAlerts: [],
          },
        ]
      : [],
  );

const hourlyOk = (): SourceResults => ({
  campaigns: { status: 'ok', data: { campaigns: [campaign], timeZone: 'Europe/Madrid' }, rows: 1 },
  'change-events': { status: 'ok', data: [budgetChange], rows: 1 },
  'status-events': { status: 'ok', data: [], rows: 0 },
  'rule-checks': { status: 'ok', data: quietRules(config), rows: 0 },
  'user-rules': { status: 'ok', data: [], rows: 0 },
});

const liveCpaDrift = {
  id: 'f1',
  key: 'cpc-drift:campaign:c1',
  checkKey: 'cpc-drift',
  lifecycle: 'condition',
  severity: 'warn',
  state: 'open',
  firstSeenAt: NOW,
  lastSeenAt: NOW,
  occurrences: 4,
  snoozedUntil: null,
  scope: {},
  evidence: { impliedCpa: 150 },
};
const triagedCpaDrift = {
  id: 'job1',
  kind: 'hourly-triage',
  status: 'succeeded',
  requestedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
  candidates: [{ findingId: 'f1', severity: 'warn', evidence: { impliedCpa: 150 }, why: 'opened' }],
};
const PRUNED = {
  reviews: 12,
  events: 0,
  resolvedFindings: 2,
  hourlySweeps: 3,
  reportSweeps: 1,
  jobs: 0,
  scorecards: 0,
  feedItems: 0,
  keywordAudits: 0,
  proposals: 0,
};

const run = (overrides: Partial<Parameters<typeof runSweep>[0]> = {}) =>
  runSweep({
    kind: 'hourly',
    trigger: 'cron',
    now: NOW,
    config,
    db,
    client,
    logger,
    sleep,
    fetchSources: async () => hourlyOk(),
    ...overrides,
  });

beforeEach(() => {
  vi.resetAllMocks();
  h.findRunningSweep.mockResolvedValue(null);
  h.insertRunningSweep.mockResolvedValue('sweep00000000000000000001');
  h.markAbandonedSweeps.mockResolvedValue([]);
  h.findState.mockResolvedValue(null);
  h.listLiveFindings.mockResolvedValue([]);
  h.listStaffChangedCampaignIds.mockResolvedValue([]);
  h.listRecentlyResolvedFindings.mockResolvedValue([]);
  h.listRuleFollows.mockResolvedValue([]);
  h.listEvents.mockResolvedValue([]);
  h.listSweepFindingChanges.mockResolvedValue([]);
  h.listRecentJobs.mockResolvedValue([]);
  h.hadHourlyReview.mockResolvedValue(true);
  h.pruneHistory.mockResolvedValue(PRUNED);
  h.upsertScorecards.mockImplementation(async (_db: MadisonDb, rows: unknown[]) => rows.length);
  vi.mocked(client.get).mockResolvedValue({ hourlyWindows: true } as never);
  h.checksToAdd.mockResolvedValue({ comes: new Set(), waits: new Set() });
  h.noteCheckOfLogin.mockResolvedValue(undefined);
});

const CHECK_FAILED = /^Something went wrong in Madison, so the check did not finish\. .+ \(Error ID: [A-Z0-9]{8}\)$/;

describe('runSweep', () => {
  it('skips when the lock refuses the running row: a younger sweep of the kind runs', async () => {
    h.insertRunningSweep.mockResolvedValue(null);
    h.findRunningSweep.mockResolvedValue({ id: 'running' });
    const outcome = await run();
    expect(outcome).toEqual({ sweepId: 'running', status: 'skipped', counts: null });
    expect(h.findRunningSweep).toHaveBeenCalledWith(db, { workspaceId: 'zernio', kind: 'hourly', customerId: config.customerId });
    expect(h.insertRunningSweep).toHaveBeenCalledTimes(1);
    expect(h.saveSweepResults).not.toHaveBeenCalled();
    expect(h.finishSweep).not.toHaveBeenCalled();
  });
  it('skips with no id when the sweep that held the lock finished before it was read', async () => {
    h.insertRunningSweep.mockResolvedValue(null);
    h.findRunningSweep.mockResolvedValue(null);
    expect(await run()).toEqual({ sweepId: null, status: 'skipped', counts: null });
    expect(h.finishSweep).not.toHaveBeenCalled();
  });
  it('takes the lock with the insert, without a read before it', async () => {
    await run();
    expect(h.insertRunningSweep).toHaveBeenCalledTimes(1);
    expect(h.findRunningSweep).not.toHaveBeenCalled();
  });
  it('gives the end of its time to the sources, and ends with what they read', async () => {
    const stop = new AbortController();
    const slowReadsEnd = new Date('2026-10-08T10:17:00Z');
    const seen: SourceContext[] = [];
    const outcome = await run({
      stop: stop.signal,
      slowReadsEnd,
      sleep: undefined,
      fetchSources: async (context) => {
        seen.push(context);
        stop.abort();
        // A wait of the sources ends with the time.
        await context.sleep(60_000);
        return hourlyOk();
      },
    });
    expect(seen).toEqual([expect.objectContaining({ stop: stop.signal, slowReadsEnd })]);
    expect(outcome.status).toBe('ok');
  });
  it('gives the sources what Madison itself wrote to its rules, and reads it only when one asks', async () => {
    const written = { r1: ['mark'] };
    h.readCheckSave.mockResolvedValue({ behind: false, written, spend: {} });
    await run();
    expect(h.readCheckSave).not.toHaveBeenCalled();
    let seen: unknown;
    await run({
      fetchSources: async (context) => {
        seen = await context.readWrittenMarks?.();
        return hourlyOk();
      },
    });
    expect(seen).toEqual(written);
    expect(h.readCheckSave).toHaveBeenCalledWith(db, 'zernio');
  });
  describe('whether an alert of Madison is on the login', () => {
    const reads = (results: SourceResults) => async (context: SourceContext) => {
      context.madisonRulesHere!.any = false;
      return results;
    };
    it('is noted by the hourly check, and a note that fails does not fail the check', async () => {
      h.noteCheckOfLogin.mockRejectedValue(new Error('the database is busy'));
      expect((await run({ fetchSources: reads(hourlyOk()) })).status).toBe('ok');
      expect(h.noteCheckOfLogin).toHaveBeenCalledExactlyOnceWith(db, expect.objectContaining({ customerId: config.customerId }), {
        any: false,
        now: NOW,
      });
    });
    it('is not noted by a daily check, nor by one that could read nothing', async () => {
      await run({ kind: 'daily', fetchSources: reads(hourlyOk()) });
      const failed = Object.fromEntries(
        Object.keys(hourlyOk()).map((key) => [key, { status: 'failed', error: 'boom', rateLimited: false }]),
      ) as SourceResults;
      expect((await run({ fetchSources: reads(failed) })).status).toBe('parked');
      expect(h.noteCheckOfLogin).not.toHaveBeenCalled();
    });
  });
  it('abandons stale running sweeps before checking and then proceeds', async () => {
    await run();
    expect(h.markAbandonedSweeps).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      customerId: config.customerId,
      olderThan: new Date(NOW.getTime() - 20 * 60 * 1000),
      now: NOW,
    });
    expect(h.markAbandonedSweeps.mock.invocationCallOrder[0]).toBeLessThan(h.insertRunningSweep.mock.invocationCallOrder[0]);
    expect(h.finishSweep).toHaveBeenCalledWith(db, expect.objectContaining({ sweepId: 'sweep00000000000000000001', status: 'ok' }));
    expect(h.recordRunFailure).not.toHaveBeenCalled();
  });
  it('ends with the refusal, and closes and logs nothing, when its workspace is deleted meanwhile', async () => {
    const { WorkspaceDeletedError } = await import('@madison/core/db/workspace-deleted');
    h.saveSweepResults.mockRejectedValueOnce(new WorkspaceDeletedError());
    await expect(run()).rejects.toBeInstanceOf(WorkspaceDeletedError);
    expect(h.finishSweep).not.toHaveBeenCalled();
    expect(h.recordRunFailure).not.toHaveBeenCalled();
  });
  it('records each abandoned sweep as a run that failed', async () => {
    h.markAbandonedSweeps.mockResolvedValue([{ id: 'stale', kind: 'daily', error: 'abandoned' }]);
    await run();
    expect(h.recordRunFailure).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      customerId: config.customerId,
      sweepId: 'stale',
      kind: 'daily',
      status: 'failed',
      error: expect.stringMatching(CHECK_FAILED),
      at: NOW,
    });
  });
  it('parks the sweep when every source failed and resolves nothing', async () => {
    h.listLiveFindings.mockResolvedValue([
      {
        id: 'f1',
        key: 'spend-pace:campaign:c1',
        checkKey: 'spend-pace',
        lifecycle: 'condition',
        scope: {},
        severity: 'warn',
        state: 'open',
        firstSeenAt: NOW,
        occurrences: 1,
        snoozedUntil: null,
      },
    ]);
    const outcome = await run({
      fetchSources: async () => ({
        campaigns: { status: 'failed', error: '429', rateLimited: true },
        'change-events': { status: 'skipped', error: 'rate limited earlier in this sweep' },
      }),
    });
    expect(outcome.status).toBe('parked');
    expect(h.recordRunFailure).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ sweepId: 'sweep00000000000000000001', kind: 'hourly', status: 'parked', error: 'every source failed' }),
    );
    const { summary } = h.finishSweep.mock.calls[0][1];
    expect(summary.checks).toEqual({
      'cpc-blowout': 'skipped',
      'spend-pace': 'skipped',
      'zero-delivery': 'skipped',
      'status-flip': 'skipped',
      'user-rule': 'skipped',
    });
    expect(summary.sources.campaigns).toEqual({ status: 'failed', error: '429' });
    const plan = h.saveSweepResults.mock.calls[0][1].plan;
    expect(plan.updates).toEqual([]);
    expect(plan.events).toEqual([]);
    expect(h.saveSnapshot).not.toHaveBeenCalled();
  });
  describe('a daily check that read nothing', () => {
    const SINCE = new Date('2026-10-08T10:00:00Z');
    const failed = (passing?: string | null) => ({ status: 'failed' as const, error: 'x', rateLimited: false, passing });
    const second = { hour: '2026-10-08T13:00:00.000Z', of: SINCE.toISOString(), why: 'answer 503' };
    const daily = async (turn: object | undefined, sources: SourceResults, kind: 'daily' | 'hourly' = 'daily') => {
      h.takeTurn.mockResolvedValue({ state: 'taken', sweepId: 's1', died: [] });
      const outcome = await run({
        kind,
        fetchSources: async () => sources,
        turn: turn && { messageId: 'm1', again: false, since: SINCE, ...turn },
      });
      return { status: outcome.status, second: h.finishSweep.mock.lastCall![1].summary.second };
    };
    const busy: SourceResults = { 'campaign-inventory': failed('answer 503'), 'campaign-economics': failed() };

    it('notes its second try, for a reason that can pass', async () => {
      expect(await daily({ planned: true }, busy)).toEqual({ status: 'parked', second });
      expect(h.recordRunFailure).toHaveBeenCalledOnce();
    });

    it('notes none for a reason that stays, when something was read, for an order of a person, and with no queue', async () => {
      const none = { status: 'parked', second: undefined };
      expect(await daily({ planned: true }, { ...busy, 'ad-strength': failed(null) })).toEqual(none);
      expect(await daily({ planned: true }, { 'campaign-inventory': failed() })).toEqual(none);
      expect(await daily({ planned: false }, busy)).toEqual(none);
      expect(await daily(undefined, busy)).toEqual(none);
      expect(await daily({ planned: true }, { campaigns: failed('answer 503') }, 'hourly')).toEqual(none);
      expect(await daily({ planned: true }, { ...busy, 'ad-strength': { status: 'ok', data: [], rows: 0 } })).toMatchObject({
        second: undefined,
      });
    });

    it('fails a second time without a third try and without a second line in the history', async () => {
      expect(await daily({ second }, busy)).toEqual({ status: 'parked', second: undefined });
      h.listLiveFindings.mockRejectedValueOnce(new Error('db down'));
      const outcome = await run({ kind: 'daily', turn: { messageId: 'm1', again: false, since: SINCE, second } });
      expect(outcome.status).toBe('failed');
      expect(h.recordRunFailure).not.toHaveBeenCalled();
    });
  });
  it('marks the checks of a failed source skipped and resolves nothing for them while the others run', async () => {
    h.listLiveFindings.mockResolvedValue([
      {
        id: 'pace',
        key: 'spend-pace:campaign:c1',
        checkKey: 'spend-pace',
        lifecycle: 'condition',
        scope: {},
        severity: 'warn',
        state: 'open',
        firstSeenAt: NOW,
        occurrences: 1,
        snoozedUntil: null,
      },
      {
        id: 'flip',
        key: 'status-flip:campaign:c1:status:PAUSED',
        checkKey: 'status-flip',
        lifecycle: 'event',
        scope: {},
        severity: 'warn',
        state: 'open',
        firstSeenAt: NOW,
        occurrences: 1,
        snoozedUntil: null,
      },
    ]);
    const results = hourlyOk();
    results['rule-checks'] = { status: 'failed', error: 'boom', rateLimited: false };
    const outcome = await run({ fetchSources: async () => results });
    expect(outcome.status).toBe('ok');
    const { summary } = h.finishSweep.mock.calls[0][1];
    expect(summary.checks).toEqual({
      'status-flip': 'ran',
      'user-rule': 'ran',
      'cpc-blowout': 'skipped',
      'spend-pace': 'skipped',
      'zero-delivery': 'skipped',
    });
    const plan = h.saveSweepResults.mock.calls[0][1].plan;
    expect(plan.updates.map((u: { id: string }) => u.id)).not.toContain('pace');
    expect(plan.inserts).toEqual([]);
  });
  it('hands the sources the stored change cursor and writes no state when nothing it carries changed', async () => {
    h.findState.mockResolvedValue(state({ changeEventCursor: '2026-10-08 09:00:00' }));
    const seen: SourceContext[] = [];
    await run({
      fetchSources: async (context) => {
        seen.push(context);
        return hourlyOk();
      },
    });
    expect(seen[0].changeEventCursor).toBe('2026-10-08 09:00:00');
    expect(h.saveState).not.toHaveBeenCalled();
  });
  describe("Madison's follow switch on a person's rule", () => {
    const userRule = (ruleId: string) => ({
      ruleId,
      name: `Rule ${ruleId}`,
      level: 'campaign',
      changes: [],
      openAlerts: [
        {
          objectId: 'c1',
          objectName: 'Brand',
          campaignId: 'c1',
          campaignName: 'Brand',
          severity: 'warning' as const,
          openedAt: '2026-10-08T09:00:00.000Z',
          matched: true,
          conditions: [],
        },
      ],
    });
    const withRule = (ruleId: string): SourceResults => ({
      ...hourlyOk(),
      'user-rules': { status: 'ok', data: [userRule(ruleId)], rows: 1 },
    });
    const closedFinding = (resolvedAt: Date) => ({
      ...liveCpaDrift,
      id: 'closed',
      key: 'user-rule:r1:c1',
      checkKey: 'user-rule',
      state: 'resolved',
      evidence: { userRule: true, ruleId: 'r1' },
      resolvedAt,
    });
    const HOUR = 60 * 60 * 1000;

    it('hands the sources the rules a person switched off, and only those', async () => {
      h.listRuleFollows.mockResolvedValue([
        { customerId: config.customerId, ruleId: 'off', follows: false, changedAt: NOW },
        { customerId: config.customerId, ruleId: 'on-again', follows: true, changedAt: NOW },
      ]);
      const seen: SourceContext[] = [];
      await run({
        fetchSources: async (context) => {
          seen.push(context);
          return hourlyOk();
        },
      });
      expect(h.listRuleFollows).toHaveBeenCalledWith(db, { workspaceId: 'zernio', customerId: config.customerId });
      expect([...seen[0].unfollowedRuleIds]).toEqual(['off']);
    });

    it('opens a fresh finding for a rule switched on again, instead of reviving the one that closed before', async () => {
      h.listRecentlyResolvedFindings.mockResolvedValue([closedFinding(new Date(NOW.getTime() - 2 * HOUR))]);
      h.listRuleFollows.mockResolvedValue([
        { customerId: config.customerId, ruleId: 'r1', follows: true, changedAt: new Date(NOW.getTime() - HOUR) },
      ]);
      await run({ fetchSources: async () => withRule('r1') });
      const { plan } = h.saveSweepResults.mock.calls[0][1];
      expect(plan.inserts).toMatchObject([{ key: 'user-rule:r1:c1', severity: 'warn' }]);
      expect(plan.updates.map(({ id }: { id: string }) => id)).not.toContain('closed');
    });

    it('still revives a finding that closed after the rule was switched on again', async () => {
      h.listRecentlyResolvedFindings.mockResolvedValue([closedFinding(new Date(NOW.getTime() - HOUR))]);
      h.listRuleFollows.mockResolvedValue([
        { customerId: config.customerId, ruleId: 'r1', follows: true, changedAt: new Date(NOW.getTime() - 2 * HOUR) },
      ]);
      await run({ fetchSources: async () => withRule('r1') });
      const { plan } = h.saveSweepResults.mock.calls[0][1];
      expect(plan.inserts).toEqual([]);
      expect(plan.updates).toMatchObject([{ id: 'closed', set: { state: 'open' } }]);
    });

    it('follows every rule on a database without the migration', async () => {
      h.listRuleFollows.mockRejectedValue(
        new Error('Failed query', { cause: Object.assign(new Error('relation "madison_rule_follows" does not exist'), { code: '42P01' }) }),
      );
      const seen: SourceContext[] = [];
      const outcome = await run({
        fetchSources: async (context) => {
          seen.push(context);
          return hourlyOk();
        },
      });
      expect(outcome.status).toBe('ok');
      expect(seen[0].unfollowedRuleIds.size).toBe(0);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('madison_rule_follows is missing'), expect.any(Object));
    });
  });
  it('first run: writes a snapshot and starts the cursor at now', async () => {
    const results = hourlyOk();
    results['change-events'] = { status: 'ok', data: [], rows: 0 };
    await run({ fetchSources: async () => results });
    expect(h.saveSnapshot).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      customerId: config.customerId,
      takenAt: NOW,
      payload: { campaigns: [campaign] },
    });
    const plan = h.saveSweepResults.mock.calls[0][1].plan;
    expect(plan.inserts).toEqual([]);
    expect(h.saveSweepResults.mock.calls[0][1].changes).toEqual({ events: [], readFrom: null, cursor: '2026-10-08 10:07:00' });
    expect(h.saveState).not.toHaveBeenCalled();
    expect(h.finishSweep.mock.calls[0][1].summary).toEqual({
      checks: expect.any(Object),
      sources: expect.any(Object),
      counts: expect.any(Object),
    });
  });
  it('saves the changes it read with the cursor moved to the newest, and keeps the cursor when activity fails', async () => {
    h.findState.mockResolvedValue(state({ changeEventCursor: '2026-10-08 09:00:00' }));
    await run();
    expect(h.saveSweepResults.mock.calls[0][1]).toMatchObject({
      sweepId: 'sweep00000000000000000001',
      changes: { events: [budgetChange], readFrom: '2026-10-08 09:00:00', cursor: '2026-10-08 09:30:00.000000' },
    });
    const results = hourlyOk();
    results['change-events'] = { status: 'failed', error: '500', rateLimited: false };
    await run({ fetchSources: async () => results });
    expect(h.saveSweepResults.mock.calls[1][1].changes).toEqual({
      events: [],
      readFrom: '2026-10-08 09:00:00',
      cursor: '2026-10-08 09:00:00',
    });
  });
  it('opens no problem for an account change: it is stored as a change, in the same call as the findings', async () => {
    await run();
    const { plan, changes } = h.saveSweepResults.mock.calls[0][1];
    expect(plan.inserts).toEqual([]);
    expect(changes.events).toEqual([budgetChange]);
    expect(h.saveSweepResults).toHaveBeenCalledTimes(1);
  });
  it('opens a status flip from a recorded status change, as info when staff changed the campaign in the last day', async () => {
    const quiet = hourlyOk();
    quiet['change-events'] = { status: 'ok', data: [], rows: 0 };
    const flip = {
      eventId: 'e1',
      at: NOW.toISOString(),
      campaignId: 'c1',
      campaignName: 'Brand',
      status: 'PAUSED',
      previousStatus: 'ELIGIBLE',
      reasons: [],
      previousReasons: [],
    };
    quiet['status-events'] = { status: 'ok', data: [flip], rows: 1 };
    await run({ fetchSources: async () => quiet });
    expect(h.saveSweepResults.mock.calls[0][1].plan.inserts[0]).toMatchObject({ key: 'status-flip:campaign:c1:e1', severity: 'warn' });
    expect(h.listStaffChangedCampaignIds).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      customerId: config.customerId,
      since: new Date(NOW.getTime() - 24 * 60 * 60 * 1000),
    });
    h.listStaffChangedCampaignIds.mockResolvedValue(['c1']);
    await run({ fetchSources: async () => quiet });
    expect(h.saveSweepResults.mock.calls[1][1].plan.inserts[0]).toMatchObject({ severity: 'info' });
  });
  it('carries the pending findings through the state, writing them only when they change', async () => {
    const pending = { 'spend-pace:campaign:c1': '2026-10-08T09:07:00.000Z' };
    h.findState.mockResolvedValue(state({ pendingFindings: pending }));
    const results = hourlyOk();
    results['rule-checks'] = { status: 'failed', error: 'boom', rateLimited: false };
    await run({ fetchSources: async () => results });
    expect(h.saveState).not.toHaveBeenCalled();
    await run({ fetchSources: async () => hourlyOk() });
    expect(h.saveState).toHaveBeenCalledWith(db, { workspaceId: 'zernio', customerId: config.customerId, state: { pendingFindings: {} } });
  });
  it('resolves a pace finding on the first sweep that finds its alert closed: the rule held it through its own band', async () => {
    const livePace = { ...liveCpaDrift, id: 'pace', key: 'spend-pace:campaign:c1', checkKey: 'spend-pace', state: 'open' };
    h.listLiveFindings.mockResolvedValue([livePace]);
    await run();
    expect(h.saveSweepResults.mock.calls[0][1].plan.updates).toEqual([
      { id: 'pace', set: { state: 'resolved', resolvedAt: NOW, snoozedUntil: null } },
    ]);
    expect(h.saveState).not.toHaveBeenCalled();
  });
  it('opens a pace finding on the first sweep that reads its alert: the rule confirmed it, the sweep adds no second wait', async () => {
    const paced = quietRules(config).map((rule) =>
      rule.checkKey === 'spend-pace' && rule.ruleId.startsWith('2 - ')
        ? {
            ...rule,
            openAlerts: [
              {
                campaignId: 'c1',
                severity: 'warning' as const,
                openedAt: NOW.toISOString(),
                campaignName: 'Brand',
                matched: true,
                conditions: [{ metric: 'spend', window: 'today_so_far', compareTo: 'usual', actual: 1.8 }],
              },
            ],
          }
        : rule,
    );
    await run({ fetchSources: async () => ({ ...hourlyOk(), 'rule-checks': { status: 'ok', data: paced, rows: paced.length } }) });
    const { plan } = h.saveSweepResults.mock.calls[0][1];
    expect(plan.inserts).toEqual([
      expect.objectContaining({
        key: 'spend-pace:campaign:c1',
        severity: 'warn',
        title: 'Brand: spending faster than usual or twice its daily budget',
      }),
    ]);
    expect(plan.pending).toEqual({});
  });
  it('resolves a keyword signal on the first weekly sweep whose rule matched nothing: a week is long enough to wait', async () => {
    h.listLiveFindings.mockResolvedValue([{ ...liveCpaDrift, id: 'kw', key: 'keyword-waste:campaign:c1', checkKey: 'keyword-waste' }]);
    const weeklyRules = madisonRules(config).flatMap(({ checkKey, body }) =>
      RULE_CHECK_KIND[checkKey] === 'weekly'
        ? [
            {
              checkKey,
              ruleId: body.name,
              lastRun: { ranAt: NOW.toISOString(), outcome: 'no_match' as const, today: null },
              openAlerts: [],
              matches: [],
            },
          ]
        : [],
    );
    await run({ kind: 'weekly', fetchSources: async () => ({ 'rule-checks': { status: 'ok', data: weeklyRules, rows: 0 } }) });
    expect(h.saveSweepResults.mock.calls[0][1].plan.updates).toEqual([
      { id: 'kw', set: { state: 'resolved', resolvedAt: NOW, snoozedUntil: null } },
    ]);
  });
  describe("Madison's own checks in Zernio", () => {
    const ranNow = { ranAt: NOW.toISOString(), outcome: 'no_match' as const, today: '2026-10-08', hourlyThrough: null };
    /** What a sweep of `kind` reads when Zernio has every rule of the account's definitions and the status automation. */
    const complete = (account: MadisonConfig, kind: 'hourly' | 'daily' | 'weekly'): SourceResults => {
      const data: RuleCheckState[] = madisonRules(account).flatMap(({ checkKey, variant, body }) =>
        RULE_CHECK_KIND[checkKey] === kind
          ? [{ checkKey, variant, ruleId: body.name, lastRun: { ...ranNow, today: '2026-10-08' }, openAlerts: [], matches: [] }]
          : [],
      );
      return { ...(kind === 'hourly' && hourlyOk()), 'rule-checks': { status: 'ok', data, rows: data.length } };
    };
    const without = (results: SourceResults, checkKey: string): SourceResults => {
      const rules = results['rule-checks'];
      if (rules?.status !== 'ok') throw new Error('no rules');
      return { ...results, 'rule-checks': { ...rules, data: rules.data.filter((rule) => rule.checkKey !== checkKey) } };
    };
    const noAutomation = {
      'status-events': { status: 'failed' as const, error: 'not on the account', rateLimited: false, notSetUp: true as const },
    };

    it.each([
      ['google', 17],
      ['meta', 9],
    ] as const)('are all there on the configured %s account with its %i rules: every sweep is ok', async (platform, total) => {
      const account = madisonAccounts().find((one) => one.platform === platform)!;
      expect(madisonRules(account).length + 1).toBe(total); // the status automation is the last one
      for (const kind of ['hourly', 'daily', 'weekly'] as const) {
        const outcome = await run({
          kind,
          config: account,
          now: new Date('2026-10-08T22:07:00Z'),
          fetchSources: async () => complete(account, kind),
        });
        expect([kind, outcome.status, outcome.notSetUp]).toEqual([kind, 'ok', undefined]);
      }
      expect(client.get).not.toHaveBeenCalled(); // nothing is missing, so nothing more is asked
    });

    it.each(['google', 'meta'] as const)(
      'are not called missing on a %s account where Zernio cannot run them: the sweep is ok and says so',
      async (platform) => {
        const account = madisonAccounts().find((one) => one.platform === platform)!;
        const possible = new Set(
          madisonRules(account)
            .filter(({ body }) => !readsHourlyWindow(body))
            .map(({ body }) => body.name),
        );
        const all = complete(account, 'hourly')['rule-checks'];
        const data = all?.status === 'ok' ? all.data.filter(({ ruleId }) => possible.has(ruleId)) : [];
        const sweepWith = (rules: RuleCheckState[]) =>
          run({
            config: account,
            fetchSources: async () => ({ ...hourlyOk(), 'rule-checks': { status: 'ok', data: rules, rows: rules.length } }),
          });
        const summaryOf = () => h.finishSweep.mock.lastCall![1].summary;
        vi.mocked(client.get).mockResolvedValue({ hourlyWindows: false } as never);

        const outcome = await sweepWith(data);
        expect(outcome).toMatchObject({ status: 'ok' });
        expect(outcome.hourlyNumbers).toBeUndefined();
        expect(client.get).toHaveBeenCalledTimes(1);
        expect(vi.mocked(client.get).mock.calls[0].slice(0, 2)).toEqual([
          '/api/v1/ads/rules/hourly-windows',
          { accountId: account.socialAccountId, adAccountId: account.customerId },
        ]);
        // On Google one spend-pace rule needs no hourly numbers, so that check still runs with it.
        expect(summaryOf().skipReasons).toEqual({
          'zero-delivery': 'not-available',
          'cpc-blowout': 'not-made',
          ...(platform === 'meta' && { 'spend-pace': 'not-available' }),
        });
        expect(summaryOf().checks['spend-pace']).toBe(platform === 'meta' ? 'skipped' : 'ran');

        if (platform === 'google') expect(await sweepWith([])).toMatchObject({ status: 'checks-not-set-up', notSetUp: ['spend-pace'] });
      },
    );

    it('still open a problem with the one spend-pace rule that Google accounts without hourly numbers have', async () => {
      const [possible, ...others] = madisonRules(config).filter(
        ({ checkKey, body }) => checkKey === 'spend-pace' && !readsHourlyWindow(body),
      );
      expect(others).toEqual([]);
      const openAlerts = [
        {
          campaignId: 'c1',
          severity: 'warning' as const,
          openedAt: NOW.toISOString(),
          campaignName: 'Brand',
          matched: true,
          conditions: [],
        },
      ];
      const rule: RuleCheckState = { checkKey: 'spend-pace', variant: possible.variant, ruleId: 'only', lastRun: ranNow, openAlerts };
      const sweepIt = () => run({ fetchSources: async () => ({ ...hourlyOk(), 'rule-checks': { status: 'ok', data: [rule], rows: 1 } }) });
      const opened = () =>
        h.saveSweepResults.mock.lastCall![1].plan.inserts.filter((insert: { checkKey: string }) => insert.checkKey === 'spend-pace');

      vi.mocked(client.get).mockResolvedValue({ hourlyWindows: false } as never);
      expect((await sweepIt()).status).toBe('ok');
      expect(opened()).toEqual([expect.objectContaining({ key: 'spend-pace:campaign:c1', severity: 'warn' })]);
      // With hourly numbers the other three rules are missing, so the check does not run.
      vi.mocked(client.get).mockResolvedValue({ hourlyWindows: true } as never);
      expect((await sweepIt()).notSetUp).toContain('spend-pace');
      expect(opened()).toEqual([]);
    });

    it('ask nothing for the click price alert that Madison does not make now, and only with no such rule say so', async () => {
      const sweepIt = async (turnedOff: string[]) => {
        vi.mocked(client.get).mockClear();
        const outcome = await run({
          fetchSources: async (context) => {
            for (const check of turnedOff) context.turnedOff?.add(check);
            return without(complete(config, 'hourly'), 'cpc-blowout');
          },
        });
        return [outcome.status, h.finishSweep.mock.lastCall![1].summary.skipReasons, vi.mocked(client.get).mock.calls.length];
      };
      expect(await sweepIt([])).toEqual(['ok', { 'cpc-blowout': 'not-made' }, 0]);
      // One is there, and a person turned it off.
      expect(await sweepIt(['cpc-blowout'])).toEqual(['checks-not-set-up', { 'cpc-blowout': 'rule-missing' }, 1]);
    });

    it('say that they come, and tell the consumer, when Zernio keeps the hourly numbers now and they were left out', async () => {
      const left = madisonRules(config).filter(({ checkKey, body }) => checkKey !== 'cpc-blowout' && readsHourlyWindow(body));
      h.checksToAdd.mockResolvedValue({ comes: new Set(left.map(checkOf)), waits: new Set() });
      const names = new Set(left.map(({ body }) => body.name));
      const all = complete(config, 'hourly')['rule-checks'];
      const data = all?.status === 'ok' ? all.data.filter(({ ruleId }) => !names.has(ruleId)) : [];
      const sweepIt = (any: boolean | null) =>
        run({
          fetchSources: async (context) => {
            context.madisonRulesHere!.any = any;
            return { ...hourlyOk(), 'rule-checks': { status: 'ok', data, rows: data.length } };
          },
        });
      expect(await sweepIt(true)).toMatchObject({ status: 'ok', hourlyNumbers: true });
      // The one spend-pace rule that needs no hourly numbers still runs.
      expect(h.finishSweep.mock.lastCall![1].summary.skipReasons).toEqual({ 'zero-delivery': 'rule-comes' });
      // None comes to a login without the other alerts.
      expect(await sweepIt(false)).toMatchObject({ status: 'checks-not-set-up' });
      expect(h.finishSweep.mock.lastCall![1].summary.skipReasons).toEqual({
        'spend-pace': 'rule-missing',
        'zero-delivery': 'rule-missing',
      });
    });

    it('do not hide that every source failed: that sweep stays parked', async () => {
      const failed = { status: 'failed' as const, error: '500', rateLimited: false };
      const outcome = await run({
        fetchSources: async () => ({
          campaigns: failed,
          'change-events': failed,
          ...noAutomation,
          'rule-checks': { status: 'ok', data: [], rows: 0 },
        }),
      });
      expect([outcome.status, outcome.notSetUp]).toEqual(['parked', undefined]);
    });

    it('count as not read when Zernio does not say if it can run them', async () => {
      vi.mocked(client.get).mockRejectedValue(new Error('503'));
      const outcome = await run({ fetchSources: async () => without(complete(config, 'hourly'), 'zero-delivery') });
      expect(outcome.status).toBe('ok');
      expect(h.finishSweep.mock.lastCall![1].summary.skipReasons).toEqual({ 'zero-delivery': 'read-failed' });
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('hourly numbers'), expect.objectContaining({ error: '503' }));
    });

    it('are named when they are missing, and the sweep is not ok: an open problem stays open and the triage still runs', async () => {
      const pace = {
        ...liveCpaDrift,
        id: 'pace',
        key: 'spend-pace:campaign:c1',
        checkKey: 'spend-pace',
        severity: 'critical',
        state: 'open',
      };
      h.listLiveFindings.mockResolvedValue([pace]);
      const requestJob = vi.fn();
      const outcome = await run({
        requestJob,
        fetchSources: async () => ({ ...complete(config, 'hourly'), ...noAutomation, 'rule-checks': { status: 'ok', data: [], rows: 0 } }),
      });

      expect(outcome.status).toBe('checks-not-set-up');
      expect([...outcome.notSetUp!].sort()).toEqual(['spend-pace', 'status-flip', 'zero-delivery']);
      expect(h.finishSweep).toHaveBeenCalledWith(
        db,
        expect.objectContaining({
          status: 'ok',
          summary: expect.objectContaining({
            skipReasons: {
              'cpc-blowout': 'not-made',
              'spend-pace': 'rule-missing',
              'zero-delivery': 'rule-missing',
              'status-flip': 'rule-missing',
            },
          }),
        }),
      );
      expect(h.saveSweepResults.mock.calls[0][1].plan.updates).toEqual([]);
      expect(requestJob).toHaveBeenCalledWith(expect.objectContaining({ kind: 'hourly-triage' }));
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('not every check is set up'),
        expect.objectContaining({ notSetUp: outcome.notSetUp }),
      );
    });

    it('make the sweep not ok when one of them is missing, the status automation too', async () => {
      expect(await run({ fetchSources: async () => without(complete(config, 'hourly'), 'zero-delivery') })).toMatchObject({
        status: 'checks-not-set-up',
        notSetUp: ['zero-delivery'],
      });
      expect(await run({ fetchSources: async () => ({ ...complete(config, 'hourly'), ...noAutomation }) })).toMatchObject({
        status: 'checks-not-set-up',
        notSetUp: ['status-flip'],
      });
    });

    it('are a warning in a hosted Madison only when Madison did not make them, and the line names no command', async () => {
      vi.stubEnv('MADISON_MODE', 'cloud');
      const sweep = () =>
        runInWorkspaceContext({ workspaceId: config.workspaceId, company: companyConfig(), zernioKey: null }, () =>
          run({ fetchSources: async () => without(complete(config, 'hourly'), 'zero-delivery') }),
        );
      const said = () => [logger.info, logger.warn].map((log) => log.mock.calls.filter(([line]) => line.startsWith('Sweep finished')));
      try {
        h.notMadeChecks.mockResolvedValue([]);
        expect((await sweep()).status).toBe('checks-not-set-up');
        expect(said()).toEqual([[['Sweep finished', expect.objectContaining({ notSetUp: ['zero-delivery'] })]], []]);
        logger.info.mockClear();
        h.notMadeChecks.mockResolvedValue(['zero-delivery']);
        await sweep();
        // Not read: then it is said, and the check itself is stored as before.
        h.notMadeChecks.mockRejectedValue(new Error('no answer'));
        expect((await sweep()).status).toBe('checks-not-set-up');
        const line = 'Sweep finished, but Madison did not make the rules of every check';
        expect(said()).toEqual([
          [],
          [
            [line, expect.objectContaining({ notMade: ['zero-delivery'] })],
            [line, expect.objectContaining({ notSetUp: ['zero-delivery'], notMade: null })],
          ],
        ]);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('are not called missing when Zernio could not be read', async () => {
      const unread = { status: 'failed' as const, error: '500', rateLimited: false };
      const outcome = await run({ fetchSources: async () => ({ ...hourlyOk(), 'rule-checks': unread, 'status-events': unread }) });
      expect([outcome.status, outcome.notSetUp]).toEqual(['ok', undefined]);
    });
  });
  it('reads the findings resolved in the last 48 hours so a returning condition revives its row', async () => {
    await run();
    expect(h.listRecentlyResolvedFindings).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      customerId: config.customerId,
      since: new Date(NOW.getTime() - 48 * 60 * 60 * 1000),
    });
  });
  it('reads the goal changes of the watch days on the hourly and the daily sweep, never the weekly', async () => {
    const since = new Date(NOW.getTime() - 14 * 24 * 60 * 60 * 1000);
    await run();
    await run({ kind: 'daily', fetchSources: async () => ({}) });
    await run({ kind: 'weekly', fetchSources: async () => ({}) });
    expect(h.listEvents.mock.calls.filter(([, filter]) => filter.since?.getTime() === since.getTime())).toHaveLength(2);
  });
  it('asks for no staff changes and prunes nothing on a daily sweep, but prunes history and logs the counts', async () => {
    await run({ kind: 'daily', fetchSources: async () => ({}) });
    expect(h.listStaffChangedCampaignIds).not.toHaveBeenCalled();
    expect(h.pruneHistory).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      customerId: config.customerId,
      now: NOW,
      retention: config.retention,
    });
    expect(h.pruneHistory.mock.invocationCallOrder[0]).toBeGreaterThan(h.saveSweepResults.mock.invocationCallOrder[0]);
    expect(logger.info).toHaveBeenCalledWith('History pruned', PRUNED);
    expect(h.finishSweep.mock.calls[0][1].summary).not.toHaveProperty('pruned');
    // The review starts before: a first clean-up can take long.
    const requestJob = vi.fn();
    h.pruneHistory.mockClear();
    await run({ kind: 'daily', fetchSources: async () => ({}), requestJob });
    expect(requestJob.mock.invocationCallOrder[0]).toBeLessThan(h.pruneHistory.mock.invocationCallOrder[0]);
    await run();
    expect(h.pruneHistory).toHaveBeenCalledTimes(1);
  });
  it('gives a daily sweep of the queue the day of its own hour, also when it waited over midnight of the ad account', async () => {
    h.takeTurn.mockResolvedValue({ state: 'taken', sweepId: 's9', died: [] });
    const dayAt = async (since: string, now: string, timeZone = 'America/Los_Angeles') => {
      const requestJob = vi.fn();
      const turn = { messageId: 'm1', again: false, since: new Date(since) };
      const account = { ...config, timeZone };
      await run({ kind: 'daily', turn, now: new Date(now), config: account, fetchSources: async () => ({}), requestJob });
      return requestJob.mock.calls.map(([request]) => request.params.date);
    };
    // Midnight in Los Angeles is 07:00 UTC in July.
    expect(await dayAt('2026-07-06T06:00:00Z', '2026-07-06T06:15:00Z')).toEqual(['2026-07-05']);
    expect(await dayAt('2026-07-06T06:00:00Z', '2026-07-06T07:40:00Z')).toEqual(['2026-07-05']);
    // A half-hour zone: a check that a person starts right after midnight has the new day.
    expect(await dayAt('2026-07-06T18:00:00Z', '2026-07-06T18:40:00Z', 'Asia/Kolkata')).toEqual(['2026-07-07']);
  });
  it('gives an hourly sweep of the queue the day of the moment it runs, also when it waited over midnight', async () => {
    h.takeTurn.mockResolvedValue({ state: 'taken', sweepId: 's9', died: [] });
    const fetchSources = vi.fn(async (_context: { clock: { date: string } }) => ({}));
    const turn = { messageId: 'm1', again: false, since: new Date('2026-07-06T06:00:00Z') };
    const account = { ...config, timeZone: 'America/Los_Angeles' };
    for (const now of ['2026-07-06T06:55:00Z', '2026-07-06T07:05:00Z'])
      await run({ turn, now: new Date(now), config: account, fetchSources });
    expect(fetchSources.mock.calls.map(([{ clock }]) => clock.date)).toEqual(['2026-07-05', '2026-07-06']);
  });
  it('keeps the results of a daily sweep whose old history cannot be removed', async () => {
    h.pruneHistory.mockRejectedValueOnce(new Error('the statement took too long'));
    expect(await run({ kind: 'daily', fetchSources: async () => ({}) })).toMatchObject({ status: 'ok' });
    expect(h.finishSweep).toHaveBeenCalledOnce();
    expect(h.finishSweep.mock.calls[0][1]).toMatchObject({ status: 'ok' });
    expect(logger.warn).toHaveBeenCalledWith('History not pruned', expect.objectContaining({ error: 'the statement took too long' }));
  });
  it('asks for a triage of an hourly sweep once it is stored, carrying what the sweep opened and what was never triaged', async () => {
    const requestJob = vi.fn();
    h.listLiveFindings.mockResolvedValue([
      liveCpaDrift,
      { ...liveCpaDrift, id: 'f2', key: 'spend-pace:campaign:c1', checkKey: 'spend-pace', evidence: { ratio: 2 } },
    ]);
    h.listSweepFindingChanges.mockResolvedValue([{ findingId: 'f2', type: 'opened' }]);
    h.listRecentJobs.mockResolvedValue([triagedCpaDrift]);
    const quiet = hourlyOk();
    quiet['change-events'] = { status: 'ok', data: [], rows: 0 };
    await run({ requestJob, fetchSources: async () => quiet });
    expect(requestJob).toHaveBeenCalledWith({
      kind: 'hourly-triage',
      params: { sweepId: 'sweep00000000000000000001' },
      sweepId: 'sweep00000000000000000001',
      reason: 'opened',
      candidates: [{ findingId: 'f2', severity: 'warn', evidence: { ratio: 2 }, why: 'opened' }],
    });
    expect(h.finishSweep.mock.invocationCallOrder[0]).toBeLessThan(requestJob.mock.invocationCallOrder[0]);
    expect(h.listRecentJobs).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      customerId: config.customerId,
      since: new Date(NOW.getTime() - config.triage.staleAfterMs),
      limit: 30,
      kind: 'hourly-triage',
    });
  });
  it('asks for no triage over signals: a search term, an ad or an info-level finding never earns a job', async () => {
    const requestJob = vi.fn();
    h.listLiveFindings.mockResolvedValue([
      { ...liveCpaDrift, id: 'w1', key: 'search-term-waste:x', checkKey: 'search-term-waste' },
      { ...liveCpaDrift, id: 'a1', key: 'off-brand:campaign:1', checkKey: 'off-brand', severity: 'info' },
      { ...liveCpaDrift, id: 'p1', key: 'spend-pace:campaign:c2', checkKey: 'spend-pace', severity: 'info' },
    ]);
    await run({ requestJob });
    expect(requestJob).not.toHaveBeenCalled();
  });
  it('carries at most the configured candidates, the critical one first', async () => {
    const requestJob = vi.fn();
    const many = Array.from({ length: 45 }, (_, index) => ({
      ...liveCpaDrift,
      id: `b${index}`,
      key: `budget-limited:campaign:c${index}`,
      checkKey: 'budget-limited',
      evidence: { lostToBudget: 0.3 },
    }));
    h.listLiveFindings.mockResolvedValue([
      ...many,
      {
        ...liveCpaDrift,
        id: 'crit',
        key: 'spend-pace:campaign:c9',
        checkKey: 'spend-pace',
        severity: 'critical',
        evidence: { ratio: 2.5 },
      },
    ]);
    await run({ requestJob });
    const request = requestJob.mock.calls[0][0];
    const { maxCandidates } = config.triage;
    expect(request.candidates).toHaveLength(maxCandidates);
    // The first review of the account: the row keeps the problems that did not fit as looked at, and the job does not show them.
    h.hadHourlyReview.mockResolvedValue(false);
    await run({ requestJob });
    expect(h.hadHourlyReview).toHaveBeenCalledWith(db, { workspaceId: config.workspaceId, customerId: config.customerId });
    expect(requestJob.mock.calls[1][0].candidates.map(({ leftOut }: { leftOut?: true }) => leftOut ?? false)).toEqual(
      Array.from({ length: 46 }, (_, index) => index >= maxCandidates),
    );
    expect(request.candidates[0]).toMatchObject({ findingId: 'crit', severity: 'critical' });
    expect(request).not.toHaveProperty('omitted');
  });
  it('asks for no triage when every live problem was looked at recently and nothing moved, nor when nothing is live', async () => {
    const requestJob = vi.fn();
    await run({ requestJob });
    h.listLiveFindings.mockResolvedValue([liveCpaDrift]);
    h.listRecentJobs.mockResolvedValue([triagedCpaDrift]);
    await run({ requestJob });
    expect(logger.info).toHaveBeenCalledWith('No triage needed', { sweepId: 'sweep00000000000000000001' });
    expect(requestJob).not.toHaveBeenCalled();
    expect(h.listRecentJobs).toHaveBeenCalledTimes(2);
  });
  it('asks for the daily review only on the daily sweep: the proposals job is gone', async () => {
    const requestJob = vi.fn();
    await run({ requestJob, kind: 'daily', fetchSources: async () => ({}) });
    expect(requestJob.mock.calls.map(([request]) => request.kind)).toEqual(['daily-review']);
    expect(h.listRecentJobs).not.toHaveBeenCalledWith(db, expect.objectContaining({ kind: 'proposals' }));
  });
  it('asks for the daily review of the day once the daily sweep is stored, and the weekly review of the week ending on the last final day', async () => {
    const requestJob = vi.fn();
    await run({ requestJob, kind: 'daily', fetchSources: async () => ({}) });
    expect(requestJob).toHaveBeenCalledWith({
      kind: 'daily-review',
      params: { date: '2026-10-08' },
      sweepId: 'sweep00000000000000000001',
      reason: 'scheduled',
      candidates: [],
    });
    expect(h.finishSweep.mock.invocationCallOrder[0]).toBeLessThan(requestJob.mock.invocationCallOrder[0]);
    await run({ requestJob, kind: 'weekly', fetchSources: async () => ({}) });
    expect(requestJob).toHaveBeenLastCalledWith({
      kind: 'weekly-review',
      params: { weekEnding: '2026-10-06' },
      sweepId: 'sweep00000000000000000001',
      reason: 'scheduled',
      candidates: [],
    });
    expect(h.listRecentJobs).not.toHaveBeenCalledWith(db, expect.objectContaining({ kind: 'hourly-triage' }));
    expect(h.replaceAudit).not.toHaveBeenCalled();
  });
  it('stores the keyword audit once the weekly sweep read the keywords and the search terms, and asks for its review before the weekly one', async () => {
    const requestJob = vi.fn();
    h.replaceAudit.mockResolvedValue('audit0000000000000000001');
    const ok = <T>(data: T) => ({ status: 'ok' as const, data, rows: 0 });
    await run({ requestJob, kind: 'weekly', fetchSources: async () => ({ 'search-terms': ok([]), negatives: ok([]), keywords: ok([]) }) });
    expect(h.replaceAudit.mock.calls[0][1].audit).toMatchObject({
      workspaceId: 'zernio',
      customerId: config.customerId,
      sweepId: 'sweep00000000000000000001',
      weekEnding: '2026-10-06',
      fromDate: '2026-09-09',
    });
    expect(requestJob.mock.calls.map(([request]) => request.kind)).toEqual(['keyword-audit', 'weekly-review']);
    expect(requestJob).toHaveBeenCalledWith({
      kind: 'keyword-audit',
      params: { auditId: 'audit0000000000000000001' },
      sweepId: 'sweep00000000000000000001',
      reason: 'scheduled',
      candidates: [],
    });
  });
  it("asks the classifier about the audit's texts, biggest spender first, before the checks run and the audit is stored with its verdicts", async () => {
    h.replaceAudit.mockResolvedValue('audit0000000000000000001');
    h.askSearchIntents.mockResolvedValue(new Map([['free bike parts', { intent: 'off-intent', confidence: 0.95 }]]));
    const ok = <T>(data: T) => ({ status: 'ok' as const, data, rows: 0 });
    const keywords = [
      keyword({ criterionId: 'k1', text: 'city bike', costMicros: 10_000_000, adGroupName: 'Rival: Tailspin [North]' }),
      keyword({ criterionId: 'k2', text: 'Free Bike Parts', costMicros: 90_000_000 }),
    ];
    const classifier = { apiKey: 'key', log: logger };
    await run({
      classifier,
      kind: 'weekly',
      fetchSources: async () => ({ 'search-terms': ok([]), negatives: ok([]), keywords: ok(keywords) }),
    });
    expect(h.askSearchIntents).toHaveBeenCalledWith({
      db,
      workspaceId: 'zernio',
      settings: companyConfig().searchIntents,
      texts: ['Free Bike Parts', 'city bike'],
      competitors: ['Tailspin', ...config.knownCompetitors],
      maxAsks: config.classifierAsksPerSweep,
      classifier,
    });
    expect(h.replaceAudit.mock.calls[0][1].items.find((item: { text: string }) => item.text === 'Free Bike Parts')).toMatchObject({
      signals: expect.arrayContaining(['off-brand']),
      verdict: 'mistake',
      verdictSource: 'classifier',
    });
  });
  it('stores the audit on the off-brand words alone when asking the classifier fails', async () => {
    h.replaceAudit.mockResolvedValue('audit0000000000000000001');
    h.askSearchIntents.mockRejectedValue(new Error('relation "madison_search_intents" does not exist'));
    const ok = <T>(data: T) => ({ status: 'ok' as const, data, rows: 0 });
    const outcome = await run({
      classifier: { apiKey: 'key', log: logger },
      kind: 'weekly',
      fetchSources: async () => ({ 'search-terms': ok([]), negatives: ok([]), keywords: ok([keyword()]) }),
    });
    expect(outcome.status).toBe('ok');
    expect(h.replaceAudit.mock.calls[0][1].items.every((item: { verdictSource: string | null }) => item.verdictSource === null)).toBe(true);
  });
  describe('the irrelevant search words', () => {
    const ok = <T>(data: T) => ({ status: 'ok' as const, data, rows: 0 });
    const list = (...words: string[]) => `### Irrelevant search words\n\n${words.map((word) => `- ${word}`).join('\n')}\n`;
    const google = { ...config, checks: { ...config.checks, 'off-brand': { ...config.checks['off-brand'], words: ['stickers'] } } };
    const texts = ['free stickers', 'bike jobs', 'plain search'];
    /** The keywords that the check flags, with this brain. */
    async function flagged(readBrainFile: ReadBrainFile | undefined, extra: object = {}) {
      h.replaceAudit.mockReset().mockResolvedValue('audit0000000000000000001');
      const outcome = await run({
        config: google,
        kind: 'weekly',
        readBrainFile,
        fetchSources: async () => ({
          'search-terms': ok([]),
          negatives: ok([]),
          keywords: ok(texts.map((text, index) => keyword({ criterionId: `k${index}`, text, conversions: 0 }))),
        }),
        ...extra,
      });
      expect(outcome.status).toBe('ok');
      const { items } = h.replaceAudit.mock.calls[0][1] as { items: { text: string; signals: string[] }[] };
      return items.filter(({ signals }) => signals.includes('off-brand')).map(({ text }) => text);
    }

    it('come from the brain of the workspace', async () => {
      const read = vi.fn(async (_workspaceId: string, path: string) => (path.endsWith('icp.md') ? list('jobs') : null));
      expect(await flagged(read)).toEqual(['bike jobs']);
      expect(read).toHaveBeenCalledWith(google.workspaceId, 'knowledge/business/icp.md');
    });
    it('come from the settings while the brain lists none', async () => {
      expect(await flagged(async () => list())).toEqual(['free stickers']);
      expect(await flagged(async () => null)).toEqual(['free stickers']);
      expect(await flagged(async () => '# Who buys')).toEqual(['free stickers']);
      expect(await flagged(undefined)).toEqual(['free stickers']);
    });
    it('are none when the brain cannot be read, and the check still runs', async () => {
      expect(
        await flagged(async () => {
          throw new Error('storage is down');
        }),
      ).toEqual([]);
    });
    it('never hold a product of the company', async () => {
      const products = '| product | file |\n| --- | --- |\n| Jobs board | `jobs.md` |';
      expect(await flagged(async (_id, path) => (path.endsWith('icp.md') ? list('jobs', 'free') : products))).toEqual(['free stickers']);
    });
  });
  it('gives the usual spend that the daily sweep read, and none when the numbers do not say it', async () => {
    const ok = <T>(data: T) => ({ status: 'ok' as const, data, rows: 0 });
    const daily = Array.from({ length: 30 }, (_, index) => ({
      campaignId: 'c1',
      campaignName: null,
      date: new Date(NOW.getTime() - (index + 1) * 86_400_000).toISOString().slice(0, 10),
      spend: 40,
      impressions: 1,
      clicks: 1,
      conversions: 0,
    }));
    const inventory = [{ platformCampaignId: 'c1', name: null, status: 'active', channelType: null, spendInWindow: 1200 }];
    const fetchSources = async () => ({ 'campaign-economics': ok({ daily }), 'campaign-inventory': ok(inventory) });
    expect(await run({ kind: 'daily', fetchSources })).toMatchObject({ usualSpend: 40 });
    expect(await run({ kind: 'daily', fetchSources: async () => ({ 'campaign-economics': ok({ daily }) }) })).not.toHaveProperty(
      'usualSpend',
    );
    expect(await run({ kind: 'hourly', fetchSources })).not.toHaveProperty('usualSpend');
  });
  it('asks the classifier nothing outside the weekly sweep or without a key', async () => {
    await run({ classifier: { apiKey: 'key', log: logger }, kind: 'daily', fetchSources: async () => ({}) });
    const ok = <T>(data: T) => ({ status: 'ok' as const, data, rows: 0 });
    await run({
      classifier: { apiKey: undefined, log: logger },
      kind: 'weekly',
      fetchSources: async () => ({ 'search-terms': ok([]), negatives: ok([]), keywords: ok([keyword()]) }),
    });
    expect(h.askSearchIntents).not.toHaveBeenCalled();
  });
  it('asks the classifier nothing when the company names no products to ask about, and stores the audit on the off-brand words', async () => {
    h.noSearchIntents = true;
    try {
      h.replaceAudit.mockResolvedValue('audit0000000000000000001');
      const ok = <T>(data: T) => ({ status: 'ok' as const, data, rows: 0 });
      const outcome = await run({
        classifier: { apiKey: 'key', log: logger },
        kind: 'weekly',
        fetchSources: async () => ({ 'search-terms': ok([]), negatives: ok([]), keywords: ok([keyword()]) }),
      });
      expect(outcome.status).toBe('ok');
      expect(h.askSearchIntents).not.toHaveBeenCalled();
      expect(h.replaceAudit).toHaveBeenCalled();
    } finally {
      h.noSearchIntents = false;
    }
  });
  it('still asks for the weekly review when the keyword audit request throws', async () => {
    h.replaceAudit.mockResolvedValue('audit0000000000000000001');
    const ok = <T>(data: T) => ({ status: 'ok' as const, data, rows: 0 });
    const requestJob = vi.fn(async (request: { kind: string }) => {
      if (request.kind === 'keyword-audit') throw new Error('refused');
    });
    const outcome = await run({
      requestJob,
      kind: 'weekly',
      fetchSources: async () => ({ 'search-terms': ok([]), negatives: ok([]), keywords: ok([]) }),
    });
    expect(outcome.status).toBe('ok');
    expect(requestJob.mock.calls.map(([request]) => request.kind)).toEqual(['keyword-audit', 'weekly-review']);
  });
  it('asks for no triage of a sweep that failed or parked', async () => {
    const requestJob = vi.fn();
    h.listLiveFindings.mockRejectedValueOnce(new Error('db down'));
    await run({ requestJob });
    h.listLiveFindings.mockResolvedValue([liveCpaDrift]);
    await run({ requestJob, fetchSources: async () => ({ campaigns: { status: 'failed', error: '429', rateLimited: true } }) });
    expect(requestJob).not.toHaveBeenCalled();
    expect(h.listRecentJobs).not.toHaveBeenCalled();
  });
  it('keeps the sweep ok when asking for the job throws', async () => {
    h.listLiveFindings.mockResolvedValue([liveCpaDrift]);
    const outcome = await run({
      requestJob: async () => {
        throw new Error('agent down');
      },
    });
    expect(outcome.status).toBe('ok');
    expect(h.finishSweep).toHaveBeenCalledTimes(1);
    expect(h.finishSweep).toHaveBeenCalledWith(db, expect.objectContaining({ status: 'ok' }));
    expect(logger.warn).toHaveBeenCalledWith(
      'Agent job request failed',
      expect.objectContaining({ kind: 'hourly-triage', error: 'agent down' }),
    );
  });
  it('records failed with the error when something throws', async () => {
    h.listLiveFindings.mockRejectedValue(new Error('db down'));
    const outcome = await run();
    expect(outcome).toEqual({
      sweepId: 'sweep00000000000000000001',
      status: 'failed',
      counts: null,
      error: expect.stringMatching(CHECK_FAILED),
    });
    expect(h.finishSweep).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ status: 'failed', error: expect.stringMatching(CHECK_FAILED), summary: null }),
    );
    expect(h.recordRunFailure).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        sweepId: 'sweep00000000000000000001',
        kind: 'hourly',
        status: 'failed',
        error: expect.stringMatching(CHECK_FAILED),
      }),
    );
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('db down'), expect.anything());
  });
  it('names the day the daily report covers and stores no state of its own', async () => {
    const outcome = await run({
      kind: 'daily',
      fetchSources: async () => ({
        'campaign-economics': {
          status: 'ok',
          data: {
            daily: [
              { campaignId: 'c1', campaignName: 'Brand', date: '2026-10-06', spend: 12.5, impressions: 10, clicks: 5, conversions: 1 },
            ],
          },
          rows: 1,
        },
      }),
    });
    expect(outcome.status).toBe('ok');
    expect(h.finishSweep.mock.calls[0][1].report).toEqual({ kind: 'daily', date: '2026-10-06' });
    expect(h.saveState).not.toHaveBeenCalled();
    expect(h.saveSweepResults.mock.calls[0][1].changes).toBeNull();
    expect(h.saveSnapshot).not.toHaveBeenCalled();
  });
  it('stores a scorecard per delivering campaign once the economics and the impression share both came back', async () => {
    const row = (campaignId: string, date: string) => ({
      campaignId,
      campaignName: campaignId,
      date,
      spend: 10,
      impressions: 100,
      clicks: 5,
      conversions: 1,
    });
    const economics = { status: 'ok' as const, data: { daily: [row('c1', '2026-10-06'), row('c2', '2026-10-05')] }, rows: 2 };
    const shareWeek = {
      status: 'ok' as const,
      data: [
        {
          campaignId: 'c1',
          campaignName: 'c1',
          channelType: 'SEARCH',
          impressions: 100,
          spend: 10,
          searchImpressionShare: 0.5,
          budgetLostShare: 0.2,
          rankLostShare: 0.1,
        },
      ],
      rows: 1,
    };
    await run({ kind: 'daily', fetchSources: async () => ({ 'campaign-economics': economics, 'impression-share-week': shareWeek }) });
    const rows = h.upsertScorecards.mock.calls[0][1];
    expect(rows.map((card: { campaignId: string; date: string }) => [card.campaignId, card.date])).toEqual([
      ['c1', '2026-10-06'],
      ['c2', '2026-10-06'],
    ]);
    expect(rows[0]).toMatchObject({
      workspaceId: 'zernio',
      customerId: config.customerId,
      impressionShare: { share: 0.5 },
      adStrength: { GOOD: 0 },
    });
    // The last seven full days end yesterday on the account's clock, two days after the settled day the scorecard is dated.
    expect(rows[0].windows.recent).toMatchObject({ from: '2026-10-01', to: '2026-10-07' });
    expect(h.upsertScorecards.mock.invocationCallOrder[0]).toBeGreaterThan(h.saveSweepResults.mock.invocationCallOrder[0]);
  });
  it('stores no scorecard when the impression share failed, or on an hourly sweep', async () => {
    const economics = {
      status: 'ok' as const,
      data: {
        daily: [{ campaignId: 'c1', campaignName: 'c1', date: '2026-10-06', spend: 10, impressions: 100, clicks: 5, conversions: 1 }],
      },
      rows: 1,
    };
    await run({
      kind: 'daily',
      fetchSources: async () => ({
        'campaign-economics': economics,
        'impression-share-week': { status: 'failed', error: 'boom', rateLimited: false },
      }),
    });
    expect(h.upsertScorecards).not.toHaveBeenCalled();
    await run();
    expect(h.upsertScorecards).not.toHaveBeenCalled();
  });
  it('names the week the weekly report covers and stores nothing of its own', async () => {
    await run({
      kind: 'weekly',
      fetchSources: async () => ({ 'search-terms': { status: 'ok', data: [], rows: 0 }, negatives: { status: 'ok', data: [], rows: 0 } }),
    });
    expect(h.finishSweep.mock.calls[0][1].report).toEqual({ kind: 'weekly', weekEnding: '2026-10-06' });
    expect(h.saveState).not.toHaveBeenCalled();
  });
});

describe('runSweep on the Meta account', () => {
  const meta = { ...madisonAccount('act_1234567890'), timeZone: 'UTC' };
  const metaHourly = (): SourceResults => ({
    campaigns: {
      status: 'ok',
      data: { campaigns: [{ ...campaign, channelType: null, servingStatus: null, primaryStatus: 'ACTIVE' }], timeZone: null },
      rows: 1,
    },
    'change-events': { status: 'ok', data: [], rows: 0 },
    'rule-checks': { status: 'ok', data: quietRules(meta), rows: 0 },
    'user-rules': { status: 'ok', data: [], rows: 0 },
  });

  it('keeps everything under the Meta ad account and lists only the checks Meta runs', async () => {
    await run({ config: meta, fetchSources: async () => metaHourly() });
    expect(h.insertRunningSweep).toHaveBeenCalledWith(db, expect.objectContaining({ workspaceId: 'zernio', customerId: 'act_1234567890' }));
    expect(h.saveSweepResults).toHaveBeenCalledWith(db, expect.objectContaining({ customerId: 'act_1234567890' }));
    expect(h.saveSnapshot).toHaveBeenCalledWith(db, expect.objectContaining({ customerId: 'act_1234567890' }));
    const { summary } = h.finishSweep.mock.calls[0][1];
    expect(Object.keys(summary.checks).sort()).toEqual(['cpc-blowout', 'spend-pace', 'status-flip', 'user-rule', 'zero-delivery']);
  });

  it('asks for only the daily review of the account on the daily sweep', async () => {
    const requestJob = vi.fn();
    await run({ config: meta, kind: 'daily', requestJob, fetchSources: async () => ({}) });
    expect(requestJob.mock.calls.map(([request]) => request.kind)).toEqual(['daily-review']);
    expect(requestJob).toHaveBeenCalledWith(expect.objectContaining({ params: { date: '2026-10-08', customerId: 'act_1234567890' } }));
    const { summary } = h.finishSweep.mock.calls[0][1];
    expect(Object.keys(summary.checks).sort()).toEqual(['conversion-health', 'cpc-drift', 'frequency']);
  });
});

describe('runSweep scopes the madison database by workspace', () => {
  it("names the account's workspace on every read and write, never another one", async () => {
    const other = { ...config, workspaceId: 'other-workspace' };
    h.findState.mockResolvedValue(null);
    await run({ config: other, requestJob: vi.fn() });
    await run({ config: other, kind: 'daily', fetchSources: async () => ({}) });
    const scoped = [
      h.markAbandonedSweeps,
      h.insertRunningSweep,
      h.findState,
      h.listLiveFindings,
      h.listRecentlyResolvedFindings,
      h.listStaffChangedCampaignIds,
      h.listEvents,
      h.saveSweepResults,
      h.saveSnapshot,
      h.finishSweep,
      h.listSweepFindingChanges,
      h.listRecentJobs,
      h.pruneHistory,
    ];
    for (const repository of scoped) {
      expect(repository).toHaveBeenCalled();
      for (const [, args] of repository.mock.calls) expect(args).toMatchObject({ workspaceId: 'other-workspace' });
    }
  });
});

describe('runSweep reads the Meta objects from Zernio', () => {
  afterEach(() => setZernioReads(undefined));
  it("fails only the change source when Zernio's API fails: the cursor stays and no change is stored without its campaign", async () => {
    const meta = { ...madisonAccount('act_1234567890'), timeZone: 'UTC' };
    setZernioReads({
      findMetaObjects: async () => {
        throw new Error('GET /api/v1/ads: no answer in 30000 ms');
      },
    } as unknown as ZernioReads);
    h.findState.mockResolvedValue(state({ customerId: meta.customerId, changeEventCursor: '2026-10-01 00:00:00' }));
    const get = vi.fn(async (path: string, params: Record<string, unknown>) => {
      if (path === '/api/v1/ads/activity') return ACTIVITY;
      if (path === '/api/v1/ads/accounts/live' && params.level === 'campaign') return LIVE_CAMPAIGNS;
      throw new Error(`not served: ${path}`);
    });
    const metaClient = {
      get: async (path: string, params: Record<string, unknown>, schema: { parse: (value: unknown) => unknown }) =>
        schema.parse(await get(path, params)),
    } as unknown as ZernioClient;
    const outcome = await run({ config: meta, client: metaClient, fetchSources });
    expect(outcome.status).toBe('ok');
    expect(get).not.toHaveBeenCalledWith('/api/v1/ads/accounts/live', expect.objectContaining({ level: 'adSet' }));
    expect(h.saveSweepResults.mock.calls[0][1].changes).toEqual({
      events: [],
      readFrom: '2026-10-01 00:00:00',
      cursor: '2026-10-01 00:00:00',
    });
    const { summary } = h.finishSweep.mock.calls[0][1];
    expect(summary.sources['change-events']).toEqual({
      status: 'failed',
      error: expect.stringMatching(/^Madison could not read this\. \(Error ID: [A-Z0-9]{8}\)$/),
    });
    expect(summary.sources.campaigns.status).toBe('ok');
    expect(logger.warn).toHaveBeenCalledWith(
      'Meta objects not read from Zernio: the changes wait for the next sweep',
      expect.objectContaining({ customerId: 'act_1234567890' }),
    );
  });
});

describe('runSweep asks for the weekly review of the Meta account', () => {
  it('names the account and the week ending on its last final day', async () => {
    const requestJob = vi.fn();
    await run({
      config: { ...madisonAccount('act_1234567890'), timeZone: 'UTC' },
      kind: 'weekly',
      requestJob,
      fetchSources: async () => ({}),
    });
    expect(requestJob.mock.calls.map(([request]) => [request.kind, request.params])).toEqual([
      ['weekly-review', { weekEnding: '2026-10-07', customerId: 'act_1234567890' }],
    ]);
  });
});

describe('runSweep stores Meta scorecards', () => {
  it('scores the Meta campaigns off the economics alone: there is no impression share to wait for', async () => {
    const meta = { ...madisonAccount('act_1234567890'), timeZone: 'UTC' };
    const daily = Array.from({ length: 7 }, (_, index) => ({
      campaignId: 'm1',
      campaignName: 'Prospecting A',
      date: `2026-10-0${index + 1}`,
      spend: 120,
      impressions: 1000,
      clicks: 50,
      conversions: 5,
    }));
    await run({
      config: meta,
      kind: 'daily',
      fetchSources: async () => ({ 'campaign-economics': { status: 'ok', data: { daily }, rows: 1 } }),
    });
    const [rows] = h.upsertScorecards.mock.calls[0].slice(1);
    expect(rows).toEqual([
      expect.objectContaining({
        customerId: 'act_1234567890',
        campaignId: 'm1',
        date: '2026-10-07',
        impressionShare: null,
        adStrength: null,
        cpa: expect.not.objectContaining({ target: expect.anything() }),
      }),
    ]);
  });
});

describe('runSweeps', () => {
  it('sweeps both accounts in one tick: a Google 429 parks Google and Meta still sweeps', async () => {
    h.insertRunningSweep.mockResolvedValueOnce('google0000000000000000001').mockResolvedValueOnce('meta000000000000000000001');
    const meta = { ...madisonAccount('act_1234567890'), timeZone: 'UTC' };
    const seen: string[] = [];
    const fetchSources = async (context: SourceContext): Promise<SourceResults> => {
      seen.push(context.config.platform);
      return context.config.platform === 'google'
        ? {
            campaigns: { status: 'failed', error: 'rate limited', rateLimited: true },
            'change-events': { status: 'skipped', error: 'rate limited earlier in this sweep' },
          }
        : { campaigns: { status: 'ok', data: { campaigns: [campaign], timeZone: null }, rows: 1 } };
    };
    const outcomes = await runSweeps({
      kind: 'hourly',
      accounts: [config, meta],
      logger,
      sweepAccount: (account) => run({ config: account, fetchSources }),
    });
    expect(seen).toEqual(['google', 'meta']);
    expect(outcomes.map(({ customerId, status, sweepId }) => [customerId, status, sweepId])).toEqual([
      ['1234567890', 'parked', 'google0000000000000000001'],
      ['act_1234567890', 'ok', 'meta000000000000000000001'],
    ]);
  });

  it('records an account whose sweep throws as failed and still sweeps the next one', async () => {
    const meta = madisonAccount('act_1234567890');
    const sweepAccount = vi
      .fn()
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValueOnce({ sweepId: 'm1', status: 'ok', counts: null });
    const outcomes = await runSweeps({ kind: 'daily', accounts: [config, meta], logger, sweepAccount });
    expect(outcomes).toEqual([
      {
        customerId: '1234567890',
        platform: 'google',
        sweepId: null,
        status: 'failed',
        counts: null,
        error: expect.stringMatching(CHECK_FAILED),
      },
      { customerId: 'act_1234567890', platform: 'meta', sweepId: 'm1', status: 'ok', counts: null },
    ]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('connection lost'),
      expect.objectContaining({ customerId: '1234567890' }),
    );
  });
});
