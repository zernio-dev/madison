import { listAdSetNames } from '@madison/core/ads';
import { getDb } from '@madison/core/db';
import { activeCompanyConfig } from '../active-workspace';
import { madisonAccountsOf, type MadisonConfig, type MadisonPlatform } from '../config';
import { listEventScopes } from '../repositories/events.repository';
import { listFindingScopes } from '../repositories/findings.repository';
import { findLatestSnapshot } from '../repositories/snapshots.repository';
import { findOwnRuleIds, findOwnRules, isMissingTable } from '../repositories/own-rules.repository';
import { findRulesSetup } from '../repositories/rules-setup.repository';
import { cloudMode } from '../install-mode';
import { orderKey, readFirstOrders, readSweepOrders, sweepTurn } from '../repositories/sweep-orders';
import { findFirstGoodSweeps, findLatestSweepsPerKind, hasJudgedDaily } from '../repositories/sweeps.repository';
import { checkOf, madisonRules, makesNow } from '../rules/definitions';
import { SWEEP_KINDS } from '../schedule';
import { secondCheckStands } from '../second-check';
import { checksToAdd, withReasonsOfNow } from '../setup/left-out-rules';
import { nextRunsNow, waitingSince } from '../setup/next-runs';
import { HOURLY_WAITS_MS, isOnTheWay } from '../setup/stuck-setup';
import type { CheckStatus, FeedSweep, JobsStatus, SourceFailure, SweepKind, SweepReviewJob, SweepRow } from '../types';
import { describeChecks, describeFailedSources } from './describe-checks';
import { describeScopes, type FeedScopes } from './describe-scopes';
import { readJobsStatus, readLastSweepReviews } from './list-jobs';
import { toFeedSweep } from './map-rows';

/**
 * How the first check of a new workspace goes, until one of any kind has ended well: `none` ran yet, it is `running` (or waits for its turn),
 * or it `failed`. `done`: one has ended well.
 */
export type FirstCheck = 'none' | 'running' | 'failed' | 'done';

/**
 * The ad accounts in view that none of Madison's own checks watches, because what they need in Zernio is not there. `missing`: not made.
 * `making`: a run makes it now. `made`: it is there, and no check has read it yet.
 */
export interface Unwatched {
  state: 'missing' | 'making' | 'made';
  platforms: MadisonPlatform[];
  /** The platforms in view whose checks run, and have ended well at some time. */
  checked: MadisonPlatform[];
  /** Why the last try to make it failed, for a person. */
  problem: string | null;
  /** `missing`, and it was made before: it is deleted or turned off in Zernio since. */
  gone?: true;
  /** `made`, and the check that reads it did not come. */
  late?: true;
}

export interface FeedResponse {
  status: {
    campaignsWatched: number | null;
    checks: CheckStatus[];
    failedSources: SourceFailure[];
    firstCheck: FirstCheck;
    /** The person has had results for more than an hour, of these ad accounts or of earlier ones: nothing is their first check. */
    hadResults: boolean;
    /** Null: at least one of Madison's own checks works on each ad account in view, or none has run yet. */
    unwatched: Unwatched | null;
    /**
     * `running`: it runs, or waits for its turn on the cloud's queue, on one of the accounts in view. `lastJob` is Madison's latest review of that kind of sweep, the step
     * after the checks. `nextAt` is null when its schedule is off, and in the past while the sweep waits for its turn.
     */
    kinds: Record<SweepKind, { last: FeedSweep | null; nextAt: string | null; running: boolean; lastJob: SweepReviewJob | null }>;
    jobs: JobsStatus;
  };
  scopes: FeedScopes;
  /**
   * The accounts in view. `timeZone`, `currency` and `customerId` are the first one's (Google when both are), and so is `status`, but for what
   * runs now, for the first check and for `unwatched`: these look at all of them.
   */
  accounts: Array<{
    platform: MadisonPlatform;
    customerId: string;
    currency: string;
    timeZone: string;
    campaignsWatched: number | null;
    /** How the first check of this one goes; `off`: its checks are switched off, so none comes. */
    firstCheck: FirstCheck | 'off';
    /** The kinds of check that run, or wait for their turn, on this one. */
    running: SweepKind[];
    /** Its daily alerts are made, and no daily check has judged one of them yet: with no problem found, that is only so far. */
    dailyWaits?: true;
    /** How many of its checks did not run on their last run. Absent: none, or its checks are switched off. */
    checksNotRun?: number;
  }>;
  timeZone: string;
  currency: string;
  customerId: string;
  generatedAt: string;
}

type RulesSetupRow = NonNullable<Awaited<ReturnType<typeof findRulesSetup>>>;

/** A self-hosted Madison whose update did not finish can miss a table: Monitoring opens then with nothing from it. */
const orNoTable = <T>(read: Promise<T>): Promise<T | null> =>
  read.catch((error: unknown) => {
    if (isMissingTable(error)) return null;
    throw error;
  });

const readRulesSetup = (db: ReturnType<typeof getDb>, account: { workspaceId: string; customerId: string }) =>
  orNoTable(findRulesSetup(db, account));

/** Madison made its alerts after the start of this run, so the run could not find them. */
const madeAfter = ({ row, run }: { row: RulesSetupRow | null; run: SweepRow | undefined }) =>
  row?.state === 'ready' && run !== undefined && row.updatedAt > run.startedAt;

const HOUR_MS = 3_600_000;
/** In the cloud the checks of all workspaces take turns, so one can wait this long after its time. Later than this, it does not come. */
const CLOUD_WAITS_MS: Record<SweepKind, number> = { hourly: HOURLY_WAITS_MS, daily: 12 * HOUR_MS, weekly: 12 * HOUR_MS };

/** The next run of this kind after Madison made its alerts did not come. */
const isLate = ({ row, kind, now }: { row: RulesSetupRow; kind: SweepKind; now: Date }) =>
  now.getTime() > new Date(nextRunsNow(row.updatedAt)[kind] ?? row.updatedAt).getTime() + (cloudMode() ? CLOUD_WAITS_MS[kind] : HOUR_MS);

/**
 * Whether what Madison's checks need in Zernio is missing on the whole ad account. One check that works is enough to say that Madison
 * watches it, and one that Zernio has no numbers for says nothing. The rules that people made are not Madison's checks. A weekly check
 * does not count: its good run can be older than the alerts that are gone.
 */
async function unwatchedOf({
  db,
  workspaceId,
  account,
  checks,
  finished,
  row,
  now,
}: {
  db: ReturnType<typeof getDb>;
  workspaceId: string;
  account: MadisonConfig;
  checks: CheckStatus[];
  finished: Partial<Record<SweepKind, SweepRow>>;
  row: RulesSetupRow | null;
  now: Date;
}): Promise<Omit<Unwatched, 'platforms' | 'checked'> | null> {
  if (!account.enabled) return null;
  const own = checks.filter(
    ({ key, kind }) => kind !== 'weekly' && (key === 'status-flip' || account.ruleChecks.some((check) => check === key)),
  );
  const gaps = own.filter(({ state }) => state === 'not-set-up');
  if (gaps.length === 0 || own.some(({ state }) => state === 'ok')) return null;
  if (row && isOnTheWay({ row, now })) return { state: 'making', problem: null };
  // Made after the start of each check that missed it.
  if (row && gaps.every(({ kind }) => madeAfter({ row, run: finished[kind] })))
    return { state: 'made', problem: null, ...(gaps.some(({ kind }) => isLate({ row, kind, now })) ? { late: true } : {}) };
  // A check that was cut short, or whose alert did not run (yet), does not say that nothing is there. Only a try that failed does.
  const isOpen = ({ key, kind, state }: CheckStatus) => state === 'skipped' || finished[kind]?.summary?.skipReasons?.[key] === 'first-run';
  if ((!row || row.state === 'ready') && own.some(isOpen)) return null;
  // The id of an alert stays when the alert is deleted, so it also tells of alerts that a failed try did not make again.
  const ids = row?.state === 'ready' ? null : await orNoTable(findOwnRuleIds(db, { workspaceId, customerId: account.customerId }));
  const hadAlerts = row?.state === 'ready' || Object.keys(ids ?? {}).length > 0;
  return { state: 'missing', problem: row?.problem ?? null, ...(hadAlerts ? { gone: true } : {}) };
}

/**
 * Says of a check that is not set up when its alerts were there before the run that missed them. The stored ids tell it: an id stays when
 * its rule is deleted. Alerts that were made after that run were missing in it because nobody had made them yet. Zernio answers an empty
 * list to a key that cannot see the rules: only another alert that worked in the same run says that it could.
 */
async function withGoneAlerts({
  db,
  account,
  checks,
  finished,
}: {
  db: ReturnType<typeof getDb>;
  account: MadisonConfig;
  checks: CheckStatus[];
  finished: Partial<Record<SweepKind, SweepRow>>;
}): Promise<CheckStatus[]> {
  if (!checks.some(({ state }) => state === 'not-set-up')) return checks;
  const stored = await orNoTable(findOwnRules(db, account));
  if (!stored) return checks;
  const made = new Set(Object.values(stored.ruleChecks));
  // Rules that Madison never made here and adds itself: a check that misses more than these misses one that was made.
  const added = await orNoTable(checksToAdd(db, account));
  const comes = (check: string) => Boolean(added?.comes.has(check) || added?.waits.has(check));
  const rules = madisonRules(account);
  const sees = (kind: SweepKind) =>
    checks.some((other) => other.kind === kind && other.state === 'ok' && rules.some(({ checkKey }) => checkKey === other.key));
  return checks.map((check) => {
    if (check.state !== 'not-set-up') return check;
    const own = rules.filter(({ checkKey }) => checkKey === check.key);
    const run = finished[check.kind];
    const isGone =
      run &&
      sees(check.kind) &&
      stored.updatedAt < run.startedAt &&
      own.some((rule) => made.has(checkOf(rule))) &&
      own.every((rule) => made.has(checkOf(rule)) || comes(checkOf(rule)));
    if (isGone) return { ...check, reason: 'Turned off or deleted in Zernio.', gone: true };
    // Nobody can set it up: the page does not ask for it.
    const isOffered = own.length === 0 || own.some(({ checkKey }) => makesNow(checkKey));
    return isOffered ? check : { ...check, state: 'not-used', reason: 'Madison does not make this alert now.' };
  });
}

/**
 * The checks whose alerts were made after the run that missed them, and that no run has read since: nobody has to set them up. When the
 * next run does not come in time, they are missing again, so that a check that never runs does not look fine for ever.
 */
async function withNewAlerts({
  db,
  account,
  checks,
  finished,
  row,
  now,
}: {
  db: ReturnType<typeof getDb>;
  account: MadisonConfig;
  checks: CheckStatus[];
  finished: Partial<Record<SweepKind, SweepRow>>;
  row: RulesSetupRow | null;
  now: Date;
}): Promise<CheckStatus[]> {
  // No check comes for an ad account that is switched off.
  if (row?.state !== 'ready' || !account.enabled) return checks;
  const stored = await orNoTable(findOwnRules(db, account));
  if (!stored) return checks;
  const made = new Set(Object.values(stored.ruleChecks));
  const rules = madisonRules(account);
  return checks.map((check) => {
    const { key, kind, state, gone } = check;
    if (state !== 'not-set-up' || gone || !madeAfter({ row, run: finished[kind] })) return check;
    const own = rules.filter(({ checkKey }) => checkKey === key && makesNow(checkKey)).map(checkOf);
    const isMade = (own.length > 0 ? own : [key]).every((one) => made.has(one));
    if (!isMade || isLate({ row, kind, now })) return check;
    return { ...check, state: 'not-run', reason: 'This alert is new. The next check reads it.', lastRunAt: null };
  });
}

/**
 * Whether the daily alerts of the ad account wait to be judged for the first time: no daily check has ended, the last one found only new
 * alerts, or it could not judge any and none before it did. Without a daily alert that Madison made, as without the right to make alerts,
 * none waits: only the stored ids tell that, but for an alert that a check found new.
 */
async function waitsForDaily({
  db,
  account,
  checks,
  hasEnded,
}: {
  db: ReturnType<typeof getDb>;
  account: MadisonConfig;
  checks: CheckStatus[];
  /** A daily check has ended, well or not. */
  hasEnded: boolean;
}): Promise<boolean> {
  const daily = checks.filter(({ kind }) => kind === 'daily');
  const has = (wanted: CheckStatus['state']) => daily.some(({ state }) => state === wanted);
  if (has('ok') || !(has('not-run') || has('skipped'))) return false;
  if (has('skipped') && (await hasJudgedDaily(db, account))) return false;
  if (hasEnded && !has('skipped')) return true;
  const made = new Set(Object.values((await orNoTable(findOwnRuleIds(db, account))) ?? {}));
  return madisonRules(account).some((rule) => made.has(checkOf(rule)) && daily.some(({ key }) => key === rule.checkKey));
}

async function readAccount({
  db,
  workspaceId,
  account,
  orders,
  checkedBefore,
  hadResults,
  now,
}: {
  db: ReturnType<typeof getDb>;
  workspaceId: string;
  account: MadisonConfig;
  /** The checks that were ordered, and may wait for their turn. */
  orders: Record<string, unknown>;
  /** A check of the account has ended well at some time. */
  checkedBefore: boolean;
  hadResults: boolean;
  now: Date;
}) {
  const { customerId } = account;
  const [findingScopes, eventScopes, sweepsPerKind, snapshot, jobs, reviews] = await Promise.all([
    listFindingScopes(db, { workspaceId, customerId }),
    listEventScopes(db, { workspaceId, customerId }),
    findLatestSweepsPerKind(db, { workspaceId, customerId }),
    findLatestSnapshot(db, { workspaceId, customerId }),
    readJobsStatus(db, { workspaceId, customerId, now }),
    readLastSweepReviews(db, { workspaceId, customerId }),
  ]);
  const scopeRows = [...findingScopes, ...eventScopes];
  const named = new Set(scopeRows.flatMap((row) => (row.adGroupId && row.adGroupName ? [row.adGroupId] : [])));
  const unnamedAdGroupIds = [...new Set(scopeRows.flatMap((row) => (row.adGroupId && !named.has(row.adGroupId) ? [row.adGroupId] : [])))];
  const adSetNames = await listAdSetNames({
    accountId: account.socialAccountId,
    platformAdAccountId: customerId,
    platformAdSetIds: unnamedAdGroupIds,
  });
  const campaignNames = new Map(snapshot?.payload.campaigns.map((campaign) => [campaign.id, campaign.name]));
  const nextRuns = nextRunsNow(now);
  const kinds = Object.fromEntries(
    SWEEP_KINDS.map((kind) => {
      const last = sweepsPerKind.latest[kind];
      return [
        kind,
        {
          last: last ? toFeedSweep(last) : null,
          // The planned checks leave out an ad account that is switched off. `waitingSince`: one that still waits for its turn.
          nextAt: account.enabled
            ? (kind !== 'hourly' && waitingSince(kind, { last: last?.startedAt ?? null, now })) || nextRuns[kind]
            : null,
          running: sweepTurn({ last, order: orders[orderKey(kind, customerId)], now }).state === 'busy',
          lastJob: reviews[kind],
        },
      ];
    }),
  ) as FeedResponse['status']['kinds'];
  const busy = Object.values(kinds).some(({ running }) => running);
  const ended = Object.values(sweepsPerKind.finished);
  // The first good check can end between the two reads.
  const checked = checkedBefore || ended.some((sweep) => sweep?.status === 'ok');
  const { hourly } = sweepsPerKind.finished;
  const hourlyNow = hourly && (await withReasonsOfNow(db, account, hourly));
  const second = sweepsPerKind.finished.daily?.summary?.second;
  const described = describeChecks({
    latestFinished: { ...sweepsPerKind.finished, ...(hourlyNow && { hourly: hourlyNow }) },
    config: account,
    // As the cron sends it (scheduler cloud/dispatch.ts): not on an account that is off, or when the daily checks are.
    triesAgain: Boolean(second && account.enabled && nextRuns.daily && secondCheckStands(second, { now, timeZone: account.timeZone })),
  });
  const { finished } = sweepsPerKind;
  const found = await withGoneAlerts({ db, account, checks: described, finished });
  const row = found.some(({ state }) => state === 'not-set-up') ? await readRulesSetup(db, { workspaceId, customerId }) : null;
  const unwatched = await unwatchedOf({ db, workspaceId, account, checks: found, finished, row, now });
  const checks = await withNewAlerts({ db, account, checks: found, finished, row, now });
  // No daily check comes for an ad account that is switched off, or while the schedule of the daily checks is off.
  const planned = account.enabled && nextRuns.daily !== null;
  const dailyWaits = planned && (await waitsForDaily({ db, account, checks, hasEnded: finished.daily !== undefined }));
  const { platform } = account;
  const status: FeedResponse['status'] = {
    campaignsWatched: snapshot ? snapshot.payload.campaigns.filter((campaign) => campaign.status === 'ENABLED').length : null,
    checks,
    failedSources: describeFailedSources(sweepsPerKind.finished),
    firstCheck: checked ? 'done' : busy ? 'running' : ended.length > 0 ? 'failed' : 'none',
    hadResults,
    unwatched: unwatched && { ...unwatched, platforms: [platform], checked: [] },
    kinds,
    jobs,
  };
  return { status, scopeRows, campaignNames, adSetNames, dailyWaits };
}

/** Two ad accounts that a person chose in the set-up have their first checks in the same hour. */
const FIRST_CHECKS_MS = HOUR_MS;

/** What needs a person first: an ad account with nothing made, then one where it is being made. */
function unwatchedInView(all: ReadonlyArray<{ platform: MadisonPlatform; status: FeedResponse['status'] }>): Unwatched | null {
  const checked = all.flatMap(({ platform, status }) => (status.unwatched || status.firstCheck !== 'done' ? [] : [platform]));
  for (const state of ['missing', 'making', 'made'] as const) {
    const found = all.flatMap(({ status: { unwatched } }) => (unwatched?.state === state ? [unwatched] : []));
    if (found.length > 0)
      return {
        state,
        platforms: found.flatMap(({ platforms }) => platforms),
        checked,
        problem: found.find(({ problem }) => problem !== null)?.problem ?? null,
        ...(found.every(({ gone }) => gone) ? { gone: true } : {}),
        ...(found.some(({ late }) => late) ? { late: true } : {}),
      };
  }
  return null;
}

/**
 * The first account's status, with what runs on any of them, the ones that nothing watches, and the first check of the ads in view. For a person who has had results
 * for longer (`hadResults`), one ad account with results is enough: the first check of one that came later is no news for the whole view.
 * An account that is switched off (`on`) says nothing of the first check while another one is on.
 */
function statusInView(
  accounts: ReadonlyArray<{ platform: MadisonPlatform; on: boolean; status: FeedResponse['status'] }>,
): FeedResponse['status'] {
  const all = accounts.map(({ status }) => status);
  const [first] = all;
  const on = accounts.filter((account) => account.on);
  const looked = on.length > 0 ? on.map(({ status }) => status) : all;
  const order: FirstCheck[] = first.hadResults ? ['done', 'running', 'failed'] : ['running', 'done', 'failed'];
  const runs = (kind: SweepKind) => ({
    ...first.kinds[kind],
    nextAt: looked[0].kinds[kind].nextAt,
    running: all.some(({ kinds }) => kinds[kind].running),
  });
  return {
    ...first,
    firstCheck: order.find((state) => looked.some(({ firstCheck }) => firstCheck === state)) ?? 'none',
    unwatched: unwatchedInView(accounts),
    kinds: { hourly: runs('hourly'), daily: runs('daily'), weekly: runs('weekly') },
  };
}

/** `platform` narrows to one platform's accounts; absent covers every account Madison watches. */
export async function listFeed({
  workspaceId,
  platform,
  now = new Date(),
}: {
  workspaceId: string;
  platform?: MadisonPlatform;
  now?: Date;
}): Promise<FeedResponse> {
  const db = getDb();
  const accounts = madisonAccountsOf(platform);
  // The accounts of config.ts stand for none that a person chose: no check starts for them.
  const isChosen = (id: string) => activeCompanyConfig().accounts?.some(({ customerId }) => customerId === id);
  // The end of the set-up starts no check of one that is switched off.
  const chosen = accounts.flatMap(({ customerId, enabled }) => (enabled && isChosen(customerId) ? [customerId] : []));
  const [orders, firstGood] = await Promise.all([
    cloudMode() ? readSweepOrders(db, workspaceId) : readFirstOrders(db, { workspaceId, customerIds: chosen, now }),
    findFirstGoodSweeps(db, { workspaceId }),
  ]);
  const hadResults = [...firstGood.values()].some((at) => now.getTime() - at.getTime() > FIRST_CHECKS_MS);
  const reads = await Promise.all(
    accounts.map((account) =>
      readAccount({ db, workspaceId, account, orders, checkedBefore: firstGood.has(account.customerId), hadResults, now }),
    ),
  );
  const [first] = accounts;
  const notRun = reads.map(({ status }, index) =>
    accounts[index].enabled ? status.checks.filter(({ state }) => state === 'skipped').length : 0,
  );
  return {
    status: statusInView(accounts.map(({ platform: of, enabled: on }, index) => ({ platform: of, on, status: reads[index].status }))),
    scopes: describeScopes({
      rows: reads.flatMap((read) => read.scopeRows),
      campaignNames: new Map(reads.flatMap((read) => [...read.campaignNames])),
      adSetNames: new Map(reads.flatMap((read) => [...read.adSetNames])),
    }),
    accounts: accounts.map((account, index) => ({
      platform: account.platform,
      customerId: account.customerId,
      currency: account.currency,
      timeZone: account.timeZone,
      campaignsWatched: reads[index].status.campaignsWatched,
      firstCheck: account.enabled ? reads[index].status.firstCheck : 'off',
      running: SWEEP_KINDS.filter((kind) => reads[index].status.kinds[kind].running),
      ...(reads[index].dailyWaits ? { dailyWaits: true } : {}),
      ...(notRun[index] > 0 ? { checksNotRun: notRun[index] } : {}),
    })),
    timeZone: first.timeZone,
    currency: first.currency,
    customerId: first.customerId,
    generatedAt: now.toISOString(),
  };
}
