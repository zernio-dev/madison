import { isWorkspaceDeleted } from '@madison/core/db/workspace-deleted';
import type { ClassifierTransport } from '@madison/core/classifier/worker-safe';
import {
  PRODUCTS_FILE,
  readProductNames,
  readSearchWords,
  SEARCH_WORDS_FILE,
  usableSearchWords,
} from '@madison/core/madison/brain/search-words';
import { askSearchIntents } from '@madison/core/madison/ask-search-intents';
import { buildKeywordAudit, type KeywordAuditDraft } from '@madison/core/madison/build-keyword-audit';
import { findCompetitors } from '@madison/core/madison/find-competitors';
import { buildReport } from '@madison/core/madison/build-report';
import { buildScorecards } from '@madison/core/madison/build-scorecards';
import { RULE_CHECK_KIND, type MadisonConfig } from '@madison/core/madison/config';
import { runDetectors } from '@madison/core/madison/detectors';
import { USER_RULE_CHECK } from '@madison/core/madison/detectors/detect-user-rules';
import { pricedOutCampaignIds } from '@madison/core/madison/find-priced-out-campaigns';
import { reconcileFindings, type PendingFindings, type ReconcilePlan } from '@madison/core/madison/reconcile-findings';
import { changeOrigin } from '@madison/core/madison/classify-change';
import { activeCompanyConfig } from '@madison/core/madison/active-workspace';
import { findGoalChangedCampaigns } from '@madison/core/madison/find-goal-changed-campaigns';
import { decideTriage, type TriageDecision } from '@madison/core/madison/decide-triage';
import { hadHourlyReview, listRecentJobs } from '@madison/core/madison/repositories/agent-jobs.repository';
import { readCheckSave } from '@madison/core/madison/repositories/check-save.repository';
import {
  listEvents,
  listStaffChangedCampaignIds,
  listSweepFindingChanges,
  recordRunFailure,
} from '@madison/core/madison/repositories/events.repository';
import { CHANGE_CHECK_KEY, listLiveFindings, listRecentlyResolvedFindings } from '@madison/core/madison/repositories/findings.repository';
import { replaceAudit } from '@madison/core/madison/repositories/keyword-audits.repository';
import { zernioReads } from '@madison/core/ads/zernio-reads';
import type { MetaObjects } from '@madison/core/madison/meta-activity';
import { checkOf, madisonRules, type MadisonRuleDefinition, makesNow, readsHourlyWindow } from '@madison/core/madison/rules/definitions';
import { readHourlyWindows } from '@madison/core/madison/services/read-hourly-windows';
import { cloudMode } from '@madison/core/madison/install-mode';
import { checksToAdd } from '@madison/core/madison/setup/left-out-rules';
import { noteCheckOfLogin } from '@madison/core/madison/setup/login-rules';
import { notMadeChecks } from '@madison/core/madison/setup/not-made-checks';
import { ownRuleIdsForSweep } from '@madison/core/madison/services/read-own-rules';
import { isMissingTable } from '@madison/core/madison/repositories/own-rules.repository';
import { followedAgain, listRuleFollows, type RuleFollow } from '@madison/core/madison/repositories/rule-follows.repository';
import { saveSnapshot } from '@madison/core/madison/repositories/snapshots.repository';
import { pruneHistory } from '@madison/core/madison/repositories/retention.repository';
import { SweepOverError, type SweepTurn, takeSweepTurn, whileSweepRuns } from '@madison/core/madison/repositories/sweep-turns.repository';
import { upsertScorecards } from '@madison/core/madison/repositories/scorecards.repository';
import { findState, saveState } from '@madison/core/madison/repositories/state.repository';
import { saveSweepResults, type ChangesRead } from '@madison/core/madison/repositories/sweep-results.repository';
import {
  findRunningSweep,
  finishSweep,
  insertRunningSweep,
  markAbandonedSweeps,
} from '@madison/core/madison/repositories/sweeps.repository';
import { NOTHING_READ, storedCheckError } from '@madison/core/madison/stored-errors';
import { accountClock, accountDateTime, economicsWindow, lastFullDays, searchTermWindow, shiftDate } from '@madison/core/madison/schedule';
import type {
  AccountClock,
  CheckKey,
  ChangeEvent,
  MadisonDb,
  RuleCheckState,
  SearchIntents,
  SourceData,
  SourceKey,
  SweepKind,
  SweepSummary,
  SweepTrigger,
} from '@madison/core/madison/types';
import { planSecondCheck } from '@madison/core/madison/second-check';
import { usualSpendOf } from '@madison/core/madison/usual-spend';
import type { JobRequest } from './request-agent-job';
import type { SourceContext, SourceLogger, SourceResults } from './sources';
import { allPassing } from './sources/passing-reason';
import { sleepUntil } from './time-limit';
import type { ZernioClient } from './zernio-client';

export interface SweepLogger extends SourceLogger {
  error(message: string, context?: Record<string, unknown>): void;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface SweepOutcome {
  sweepId: string | null;
  /** `checks-not-set-up`: the sweep did the rest of its work, but Zernio misses what some checks need. Its row is stored as `ok`, with the checks in `summary.skipReasons`. */
  status: 'ok' | 'checks-not-set-up' | 'skipped' | 'parked' | 'failed';
  counts: ReconcilePlan['counts'] | null;
  /** What the account usually spends a day, in its currency, as the daily sweep read it (usual-spend.ts). Absent when its numbers do not say it. */
  usualSpend?: number;
  /** Zernio keeps hourly numbers for the ad account, and a rule that reads them is missing: the hourly sweep asked. */
  hourlyNumbers?: true;
  /** The checks that cannot run until a person sets them up. */
  notSetUp?: CheckKey[];
  /** With `skipped`: a sweep of the kind ended meanwhile, so the message of this one has nothing left to do. */
  ended?: true;
  /** With `skipped`: the message lost its process too often (`takeSweepTurn`), so it must not come again. */
  gaveUp?: true;
  error?: string;
}

function okInputs(results: SourceResults): Partial<SourceData> {
  const inputs: Partial<SourceData> = {};
  for (const key of Object.keys(results) as SourceKey[]) {
    const result = results[key];
    if (result?.status === 'ok') Object.assign(inputs, { [key]: result.data });
  }
  return inputs;
}

function sourceSummary(results: SourceResults): SweepSummary['sources'] {
  const summary: SweepSummary['sources'] = {};
  for (const [key, result] of Object.entries(results)) {
    if (!result) continue;
    summary[key] = result.status === 'ok' ? { status: result.status, rows: result.rows } : { status: result.status, error: result.error };
  }
  return summary;
}

function latestEventTime(events: Array<{ eventTime: string }>, fallback: string): string {
  return events.reduce((max, event) => (event.eventTime > max ? event.eventTime : max), fallback);
}

const STAFF_CHANGE_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** The finding of a rule, Madison's or a person's, follows its rule's alert, which the rule already confirmed and held through its own bands: it resolves at the first miss. */
const missesToResolveOf = (config: MadisonConfig): Partial<Record<CheckKey, number>> =>
  Object.fromEntries([...config.ruleChecks, USER_RULE_CHECK].map((key) => [key, 1]));

/** Checks whose new findings wait one sweep for a second detection. Never a rule check: its rule's `confirmChecks` already waited. */
function confirmChecksOf(config: MadisonConfig): CheckKey[] {
  return (Object.keys(config.checks) as Array<keyof MadisonConfig['checks']>).filter((key) => {
    const check: Record<string, unknown> = config.checks[key];
    return check.confirm === true && !config.ruleChecks.some((ruled) => ruled === key);
  });
}

const STATUS_FLIP_CHECK: CheckKey = 'status-flip';

const GOAL_CHANGE_READ_LIMIT = 1000;

/** When each campaign's conversion goals last changed within the watch days: the stored changes plus the ones this sweep just read. */
async function recentGoalChanges(
  db: MadisonDb,
  {
    kind,
    now,
    events,
    config,
  }: {
    kind: SweepKind;
    now: Date;
    events: ChangeEvent[];
    config: MadisonConfig;
  },
): Promise<Record<string, string>> {
  if (kind === 'weekly') return {};
  const since = new Date(now.getTime() - config.goalChangeWatchDays * 24 * 60 * 60 * 1000);
  const stored = await listEvents(db, {
    workspaceId: config.workspaceId,
    customerId: config.customerId,
    since,
    type: 'change',
    limit: GOAL_CHANGE_READ_LIMIT,
  });
  return findGoalChangedCampaigns([
    ...stored.map((event) => ({ campaignId: event.campaignId, at: event.at, change: event.details?.change })),
    ...events.map((event) => ({ campaignId: event.campaignId, at: event.at, change: event.change, changedFields: event.changedFields })),
  ]);
}

/** The campaigns staff changed in the last day: the stored changes plus the ones this sweep just read, which are not stored yet. */
async function recentStaffChangedCampaignIds(
  db: MadisonDb,
  { kind, config, now, events }: { kind: SweepKind; config: MadisonConfig; now: Date; events: ChangeEvent[] },
): Promise<string[]> {
  if (kind !== 'hourly') return [];
  const stored = await listStaffChangedCampaignIds(db, {
    workspaceId: config.workspaceId,
    customerId: config.customerId,
    since: new Date(now.getTime() - STAFF_CHANGE_LOOKBACK_MS),
  });
  const fresh = events.flatMap((event) =>
    event.campaignId &&
    changeOrigin({ actor: event.actor, client: event.change.client, automated: event.change.activity?.automated }) === 'staff'
      ? [event.campaignId]
      : [],
  );
  return [...new Set([...stored, ...fresh])];
}

/**
 * The daily sweep scores every delivering campaign once both the economics and, on Google, the week's impression share came back.
 * Meta has no impression share to wait for.
 */
async function storeScorecards(
  db: MadisonDb,
  { kind, inputs, config, clock }: { kind: SweepKind; inputs: Partial<SourceData>; config: MadisonConfig; clock: AccountClock },
): Promise<number> {
  const economics = inputs['campaign-economics'];
  const impressionShareWeek = config.platform === 'google' ? inputs['impression-share-week'] : [];
  if (kind !== 'daily' || !economics || !impressionShareWeek) return 0;
  const { scoredDate } = economicsWindow({ today: clock.date, lagDays: config.conversionLagDays, weeks: config.baselineWeeks });
  return upsertScorecards(
    db,
    buildScorecards({
      economics,
      impressionShareWeek,
      adStrength: inputs['ad-strength'] ?? [],
      scoredDate,
      recentWindow: lastFullDays({ today: clock.date, days: 7 }),
      config,
    }),
  );
}

/** The weekly sweep's keyword audit, once it has the keywords and the search terms. */
function draftKeywordAudit({
  kind,
  sweepId,
  inputs,
  intents,
  config,
  clock,
}: {
  kind: SweepKind;
  sweepId: string;
  inputs: Partial<SourceData>;
  intents: SearchIntents;
  config: MadisonConfig;
  clock: AccountClock;
}): KeywordAuditDraft | null {
  const keywords = inputs.keywords;
  const searchTerms = inputs['search-terms'];
  if (kind !== 'weekly' || !keywords || !searchTerms) return null;
  const window = searchTermWindow({ today: clock.date, lagDays: config.conversionLagDays, days: config.checks['search-term-waste'].days });
  return buildKeywordAudit({
    customerId: config.customerId,
    sweepId,
    window,
    keywords,
    searchTerms,
    negatives: inputs.negatives ?? [],
    settings: { campaigns: [], adGroups: [] },
    combinations: [],
    intents,
    config,
  });
}

/**
 * The classifier's read of what each keyword and search term of the audit wants, asked before the checks and the audit read it. The texts are
 * the ones the audit holds without the classifier's answers, biggest spenders first. Optional: on any failure the sweep runs on the off-brand
 * words alone.
 */
async function readSearchIntents(
  db: MadisonDb,
  {
    kind,
    sweepId,
    inputs,
    config,
    clock,
    classifier,
    stop,
  }: {
    kind: SweepKind;
    sweepId: string;
    inputs: Partial<SourceData>;
    config: MadisonConfig;
    clock: AccountClock;
    classifier: ClassifierTransport | undefined;
    stop: AbortSignal | undefined;
  },
): Promise<SearchIntents> {
  // The classifier can tell what a search wants only from the company's own products: with no `searchIntents`, it is not asked.
  const settings = activeCompanyConfig().searchIntents;
  if (!classifier?.apiKey || !settings) return new Map();
  const draft = draftKeywordAudit({ kind, sweepId, inputs, intents: new Map(), config, clock });
  if (!draft) return new Map();
  const texts = [...draft.items].sort((a, b) => b.costMicros - a.costMicros).map((item) => item.text);
  const competitors = findCompetitors({
    keywords: inputs.keywords ?? [],
    known: config.knownCompetitors,
    adGroupPattern: config.competitorAdGroupPattern,
  });
  return askSearchIntents({
    db,
    workspaceId: config.workspaceId,
    settings,
    texts,
    competitors,
    maxAsks: config.classifierAsksPerSweep,
    classifier,
    stop,
  }).catch((error: unknown) => {
    classifier.log.warn('Search intents failed, the sweep goes on without them', {
      sweepId,
      error: error instanceof Error ? error.message : String(error),
    });
    return new Map();
  });
}

/** A file of the workspace's brain as text, by its path; null when it is not there. */
export type ReadBrainFile = (workspaceId: string, path: string) => Promise<string | null>;

const BRAIN_READ_MS = 10_000;

/**
 * The account's settings with the words of the brain for `off-brand` (brain/search-words.ts). While the brain lists none, the words of the
 * settings stay: a self-hosted madison.yaml may still have some. A brain that cannot be read means no words, and the check still runs.
 */
async function withSearchWords({
  kind,
  config,
  inputs,
  readBrainFile,
  logger,
}: {
  kind: SweepKind;
  config: MadisonConfig;
  inputs: Partial<SourceData>;
  readBrainFile: ReadBrainFile | undefined;
  logger: SweepLogger;
}): Promise<MadisonConfig> {
  if (kind !== 'weekly' || config.platform !== 'google' || !readBrainFile) return config;
  const { workspaceId, customerId } = config;
  const withWords = (words: readonly string[]): MadisonConfig => ({
    ...config,
    checks: { ...config.checks, 'off-brand': { ...config.checks['off-brand'], words } },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const [icp, products] = await Promise.race([
      Promise.all([readBrainFile(workspaceId, SEARCH_WORDS_FILE), readBrainFile(workspaceId, PRODUCTS_FILE)]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the brain did not answer in time')), BRAIN_READ_MS);
      }),
    ]);
    const { words, notRead } = readSearchWords(icp ?? '');
    if (notRead > 0) logger.warn('Some lines of the list of search words are no word, so they are not used', { customerId, notRead });
    if (words.length === 0) return config;
    const company = activeCompanyConfig().workspace.name;
    const usable = usableSearchWords({
      words,
      names: [...(company ? [company] : []), ...readProductNames(products ?? '')],
      searches: (inputs['search-terms'] ?? []).map(({ searchTerm }) => searchTerm),
    });
    // The numbers only: the words are the company's.
    logger.info('Search words read from the brain', { customerId, words: usable.length, leftOut: words.length - usable.length });
    return withWords(usable);
  } catch (error) {
    logger.warn('The search words of the brain were not read: this check runs without them', {
      customerId,
      error: error instanceof Error ? error.message : String(error),
    });
    return withWords([]);
  } finally {
    clearTimeout(timer);
  }
}

const samePending = (a: PendingFindings, b: PendingFindings) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/** The newest hourly-triage jobs the gate reads; anything older than `staleAfterMs` reads as stale whatever it carried. */
const TRIAGE_JOBS_READ = 30;

/** `requestJob` runs once the sweep is stored and finished; what it asks for is already on record, so it must not throw for the agent. */
export async function runSweep({
  kind,
  trigger,
  now,
  config,
  db,
  client,
  fetchSources,
  logger,
  stop,
  slowReadsEnd,
  sleep = stop ? sleepUntil(stop) : realSleep,
  requestJob,
  classifier,
  readBrainFile,
  turn,
}: {
  kind: SweepKind;
  trigger: SweepTrigger;
  now: Date;
  config: MadisonConfig;
  db: MadisonDb;
  client: ZernioClient;
  fetchSources: (context: SourceContext) => Promise<SourceResults>;
  logger: SweepLogger;
  /** Set once the sweep has no time left: it then ends with what it read. */
  stop?: AbortSignal;
  slowReadsEnd?: Date;
  sleep?: (ms: number) => Promise<void>;
  requestJob?: (request: JobRequest) => Promise<void>;
  classifier?: ClassifierTransport;
  readBrainFile?: ReadBrainFile;
  /** The queue message of the sweep, where several run at the same time (cloud/consume.ts). Absent: only the lock of the kind. */
  turn?: SweepTurn;
}): Promise<SweepOutcome> {
  const { workspaceId, customerId } = config;
  const olderThan = new Date(now.getTime() - config.staleRunningSweepMs);
  const taken = turn && (await takeSweepTurn(db, { workspaceId, customerId, kind, trigger, now, olderThan, turn }));
  const abandoned = taken ? taken.died : await markAbandonedSweeps(db, { workspaceId, customerId, olderThan, now });
  for (const sweep of abandoned) {
    const error = storedCheckError({
      where: `check ${sweep.id} (${sweep.kind}) never finished`,
      error: sweep.error,
      log: (line) => logger.error(line),
    });
    await recordRunFailure(db, {
      workspaceId,
      customerId,
      sweepId: sweep.id,
      kind: sweep.kind,
      status: 'failed',
      error,
      at: now,
    });
  }
  if (taken?.state === 'gave-up') return { sweepId: null, status: 'skipped', counts: null, gaveUp: true };
  if (taken?.state === 'ended') return { sweepId: null, status: 'skipped', counts: null, ended: true };
  if (taken?.state === 'busy') {
    logger.info('Sweep waits: another one runs on the ad account', { kind, runningSweepId: taken.runningId });
    return { sweepId: taken.runningId, status: 'skipped', counts: null };
  }
  // The insert is the lock: it returns no id while a sweep of this kind on this account runs.
  const sweepId = taken?.sweepId ?? (await insertRunningSweep(db, { workspaceId, kind, trigger, customerId, startedAt: now }));
  if (!sweepId) {
    const running = await findRunningSweep(db, { workspaceId, kind, customerId });
    logger.warn('Sweep skipped: another one is running', { kind, runningSweepId: running?.id ?? null });
    return { sweepId: running?.id ?? null, status: 'skipped', counts: null };
  }
  // All that a sweep stores: in its turn it is one transaction, and only while the sweep still has its row.
  const store: StoreSweep = turn ? (write) => whileSweepRuns(db, { workspaceId, sweepId }, write) : (write) => write(db);
  const ended = await execute({
    sweepId,
    store,
    turn,
    kind,
    now,
    config,
    db,
    client,
    fetchSources,
    logger,
    stop,
    slowReadsEnd,
    sleep,
    classifier,
    readBrainFile,
  })
    .catch(async (error: unknown) => {
      // Its row goes with the workspace. And a sweep that has no row any more has no failure to tell.
      if (isWorkspaceDeleted(error) || error instanceof SweepOverError) throw error;
      const message = storedCheckError({
        where: `check ${sweepId} (${kind}) failed`,
        error,
        log: (line) => logger.error(line, { kind, sweepId }),
      });
      await store(async (tx) => {
        const failed = { status: 'failed' as const, error: message };
        await finishSweep(tx, { workspaceId, sweepId, finishedAt: new Date(), summary: null, report: null, ...failed });
        // The first check of the day has its line in the history already.
        if (!turn?.second) await recordRunFailure(tx, { workspaceId, customerId, sweepId, kind, at: new Date(), ...failed });
      });
      return { outcome: { sweepId, status: 'failed' as const, counts: null, error: message }, requests: [] };
    })
    .catch((error: unknown) => {
      if (!(error instanceof SweepOverError)) throw error;
      return null;
    });
  if (!ended) {
    logger.warn('Sweep stopped: its row is closed. It stores nothing more', { kind, sweepId });
    return { sweepId, status: 'skipped', counts: null };
  }
  const { outcome, requests } = ended;
  if (outcome.status === 'checks-not-set-up') await tellNotSetUp({ db, config, kind, outcome, logger });
  else if (outcome.status !== 'failed') logger.info('Sweep finished', { kind, customerId, ...outcome });
  if (outcome.status === 'ok' || outcome.status === 'checks-not-set-up') {
    if (kind === 'hourly' && requests.length === 0) logger.info('No triage needed', { sweepId });
    for (const request of requests) await handOffJob({ request, requestJob, logger });
  }
  // Last, because it can take long the first time: the review has started, and old rows are not a reason to lose the results.
  if (kind === 'daily' && outcome.status !== 'failed')
    await pruneHistory(db, { workspaceId, customerId, now, retention: config.retention }).then(
      (pruned) => logger.info('History pruned', pruned),
      (cause: unknown) => logger.warn('History not pruned', { error: cause instanceof Error ? cause.message : String(cause) }),
    );
  return outcome;
}

/**
 * Nobody can run a command in a hosted Madison: there the line is a warning only when Madison itself did not make a rule, or when that could
 * not be read. `notSetUp` names every check that misses something, in both.
 */
async function tellNotSetUp({
  db,
  config,
  kind,
  outcome,
  logger,
}: {
  db: MadisonDb;
  config: MadisonConfig;
  kind: SweepKind;
  outcome: SweepOutcome;
  logger: SweepLogger;
}): Promise<void> {
  const line = { kind, customerId: config.customerId, ...outcome };
  if (!cloudMode()) return logger.warn('Sweep finished, but not every check is set up: run pnpm sync-rules --apply', line);
  const notMade = await notMadeChecks(db, { config, checks: outcome.notSetUp ?? [] }).catch((error: unknown) => {
    if (isWorkspaceDeleted(error)) throw error;
    return null;
  });
  if (notMade?.length === 0) return logger.info('Sweep finished', line);
  logger.warn('Sweep finished, but Madison did not make the rules of every check', { ...line, notMade });
}

/** Each request is its own hand-off: one that agentd refuses, or that throws, never keeps the next from going out. */
async function handOffJob({
  request,
  requestJob,
  logger,
}: {
  request: JobRequest;
  requestJob?: (request: JobRequest) => Promise<void>;
  logger: SweepLogger;
}): Promise<void> {
  try {
    await requestJob?.(request);
  } catch (error) {
    logger.warn('Agent job request failed', {
      kind: request.kind,
      sweepId: request.sweepId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Reads the findings as the sweep left them, so the candidates carry the evidence the next gate measures against. */
async function hourlyTriage(
  db: MadisonDb,
  { sweepId, now, config }: { sweepId: string; now: Date; config: MadisonConfig },
): Promise<TriageDecision> {
  const { workspaceId, customerId } = config;
  const since = new Date(now.getTime() - config.triage.staleAfterMs);
  // One after the other: they share the connection of the transaction that stores the sweep.
  const live = await listLiveFindings(db, { workspaceId, customerId });
  const changed = await listSweepFindingChanges(db, { workspaceId, sweepId, customerId });
  const jobs = await listRecentJobs(db, { workspaceId, customerId, since, limit: TRIAGE_JOBS_READ, kind: 'hourly-triage' });
  const choice = { live: live.filter((finding) => finding.checkKey !== CHANGE_CHECK_KEY), changed, jobs, now, config };
  const decision = decideTriage(choice);
  // Only an account with so many problems needs to know it.
  if (decision.omitted.count === 0 || (await hadHourlyReview(db, { workspaceId, customerId }))) return decision;
  return decideTriage({ ...choice, firstReview: true });
}

/**
 * What the sweep asks Madison for once it is stored: the hourly sweep only when the gate says a problem earned a look, the daily
 * sweep its review of the day, the weekly sweep the keyword audit it just stored and then its review of the week that ended on
 * the last final day.
 */
async function jobRequestsOf(
  db: MadisonDb,
  {
    sweepId,
    kind,
    clock,
    now,
    config,
    auditId,
  }: { sweepId: string; kind: SweepKind; clock: AccountClock; now: Date; config: MadisonConfig; auditId: string | null },
): Promise<JobRequest[]> {
  const customerId = config.customerId;
  const scheduled = (request: Pick<JobRequest, 'kind' | 'params'>): JobRequest => ({
    ...request,
    sweepId,
    reason: 'scheduled',
    candidates: [],
  });
  // A review is of one account: Google's carries no customerId (as before there were several), any other account names its own.
  const account: Record<string, string> = config.platform === 'google' ? {} : { customerId };
  if (kind === 'daily') {
    return [scheduled({ kind: 'daily-review', params: { date: clock.date, ...account } })];
  }
  if (kind === 'weekly') {
    return [
      ...(auditId ? [scheduled({ kind: 'keyword-audit', params: { auditId } })] : []),
      scheduled({ kind: 'weekly-review', params: { weekEnding: shiftDate(clock.date, -config.conversionLagDays), ...account } }),
    ];
  }
  const triage = await hourlyTriage(db, { sweepId, now, config });
  return triage.reason
    ? [
        {
          kind: 'hourly-triage',
          params: { sweepId },
          sweepId,
          reason: triage.reason,
          candidates: [...triage.candidates, ...triage.leftOut],
        },
      ]
    : [];
}

/**
 * The switches people turned on the account's rules. A database whose `madison_rule_follows` migration has not run yet follows every
 * rule, as before the switch.
 */
async function ruleFollowsForSweep({
  db,
  config,
  logger,
}: {
  db: MadisonDb;
  config: MadisonConfig;
  logger: SweepLogger;
}): Promise<RuleFollow[]> {
  return listRuleFollows(db, { workspaceId: config.workspaceId, customerId: config.customerId }).catch((error: unknown) => {
    if (!isMissingTable(error)) throw error;
    logger.warn('The table madison_rule_follows is missing: this sweep follows every rule. Run the database migration 0013_rule-follows', {
      customerId: config.customerId,
    });
    return [];
  });
}

const HOUR_MS = 3_600_000;
type StoreSweep = <T>(write: (tx: MadisonDb) => Promise<T>) => Promise<T>;

async function execute({
  sweepId,
  store,
  turn,
  kind,
  now,
  config: settings,
  db,
  client,
  fetchSources,
  logger,
  stop,
  slowReadsEnd,
  sleep,
  classifier,
  readBrainFile,
}: {
  sweepId: string;
  store: StoreSweep;
  turn: SweepTurn | undefined;
  kind: SweepKind;
  now: Date;
  config: MadisonConfig;
  db: MadisonDb;
  client: ZernioClient;
  fetchSources: (context: SourceContext) => Promise<SourceResults>;
  logger: SweepLogger;
  stop: AbortSignal | undefined;
  slowReadsEnd: Date | undefined;
  sleep: (ms: number) => Promise<void>;
  classifier: ClassifierTransport | undefined;
  readBrainFile: ReadBrainFile | undefined;
}): Promise<{ outcome: SweepOutcome; requests: JobRequest[] }> {
  const { workspaceId, customerId } = settings;
  // A daily or weekly sweep of the queue can wait for hours. It keeps the day of its own hour, so that a wait over midnight does not leave
  // out a day and count another one twice.
  const lastOfHour = turn && kind !== 'hourly' ? turn.since.getTime() + HOUR_MS - 1 : Infinity;
  const clock = accountClock({ now: new Date(Math.min(now.getTime(), lastOfHour)), timeZone: settings.timeZone });
  const [state, live, resolved, follows] = await Promise.all([
    findState(db, { workspaceId, customerId }),
    listLiveFindings(db, { workspaceId, customerId }),
    listRecentlyResolvedFindings(db, { workspaceId, customerId, since: new Date(now.getTime() - settings.reviveWithinMs) }),
    ruleFollowsForSweep({ db, config: settings, logger }),
  ]);
  // A finding of a person's rule that closed before a person last turned the rule's switch stays closed: switched on again, it starts fresh.
  const recentlyResolved = resolved.filter((finding) => !followedAgain({ finding, follows }));
  const carriedCursor = state?.changeEventCursor ?? null;
  const turnedOff = new Set<string>();
  const madisonRulesHere: { any: boolean | null } = { any: null };
  const context: SourceContext = {
    kind,
    client,
    config: settings,
    now,
    clock,
    logger,
    sleep,
    stop,
    slowReadsEnd,
    changeEventCursor: carriedCursor,
    readOwnRuleIds: ownRuleIdsForSweep({ db, config: settings, client, logger }),
    readWrittenMarks: async () => (await readCheckSave(db, workspaceId)).written,
    turnedOff,
    madisonRulesHere,
    unfollowedRuleIds: new Set(follows.flatMap(({ ruleId, follows: on }) => (on ? [] : [ruleId]))),
    findMetaObjects: (ids) => findMetaObjectsOrThrow({ customerId, ids, logger }),
  };
  const results = await fetchSources(context);
  const inputs = okInputs(results);
  const config = await withSearchWords({ kind, config: settings, inputs, readBrainFile, logger });
  const attempted = Object.entries(results).flatMap(([key, r]) =>
    key !== 'rule-checks' && key !== 'user-rules' && r && r.status !== 'skipped' ? [r] : [],
  );
  const parked = attempted.length > 0 && attempted.every((r) => r?.status === 'failed');
  if (inputs.campaigns?.timeZone) logger.info('Account time zone', { reported: inputs.campaigns.timeZone, configured: config.timeZone });

  const events = inputs['change-events'] ?? [];
  const [staffChanged, goalChangedAt] = await Promise.all([
    recentStaffChangedCampaignIds(db, { kind, config, now, events }),
    recentGoalChanges(db, { kind, now, events, config }),
  ]);
  const searchIntents = await readSearchIntents(db, { kind, sweepId, inputs, config, clock, classifier, stop });
  const missing = missingRulesOf({ kind, config, rules: inputs['rule-checks'] });
  // A rule that is there and turned off is another thing: a person can turn it on.
  const notMade = new Set(missing.flatMap((rule) => (makesNow(rule.checkKey) || turnedOff.has(checkOf(rule)) ? [] : [checkOf(rule)])));
  const hourlyWindows = await hourlyWindowsOf({ config, client, missing: missing.filter((rule) => !notMade.has(checkOf(rule))), logger });
  // Madison adds none to a login without its other alerts.
  const adds = hourlyWindows && madisonRulesHere.any !== false;
  const toAdd = adds ? await checksToAdd(db, config) : { comes: new Set<string>(), waits: new Set<string>() };
  const detection = runDetectors({
    kind,
    inputs,
    context: {
      hourlyWindows,
      noRuleYet: { notMade, ...toAdd },
      now,
      clock,
      config,
      recentStaffChangedCampaignIds: staffChanged,
      pricedOutCampaignIds: pricedOutCampaignIds(live),
      goalChangedAt,
      searchIntents,
      liveStatusFlipKeys: live.flatMap(({ checkKey, key }) => (checkKey === STATUS_FLIP_CHECK ? [key] : [])),
    },
  });
  const pending = state?.pendingFindings ?? {};
  const plan = reconcileFindings({
    detected: detection.findings,
    live,
    ranChecks: detection.ran,
    now,
    eventTtlMs: config.eventFindingTtlMs,
    infoEventTtlMs: config.infoEventFindingTtlMs,
    resolveAfterMisses: config.resolveAfterMisses,
    missesToResolve: missesToResolveOf(config),
    recentlyResolved,
    pending,
    confirmChecks: confirmChecksOf(config),
  });
  const audit = draftKeywordAudit({ kind, sweepId, inputs, intents: searchIntents, config, clock });
  const skipReasons = skipReasonsOf({ detection, results });
  const why = parked && kind === 'daily' && turn?.planned ? allPassing(attempted) : null;
  const second = why && turn ? planSecondCheck({ now, of: turn.since, timeZone: settings.timeZone, why }) : null;
  const summary: SweepSummary = {
    checks: Object.fromEntries([...detection.ran.map((k) => [k, 'ran']), ...detection.skipped.map((k) => [k, 'skipped'])]),
    ...(Object.keys(skipReasons).length > 0 && { skipReasons }),
    sources: sourceSummary(results),
    counts: plan.counts,
    ...(second && { second }),
  };
  const report = kind === 'hourly' ? null : buildReport({ kind, today: clock.date, config });
  const status = parked ? 'parked' : 'ok';
  const error = parked ? NOTHING_READ : null;
  const requests = await store(async (tx) => {
    await saveSweepResults(tx, {
      workspaceId,
      plan,
      changes: kind === 'hourly' ? changesRead({ events: inputs['change-events'] ?? [], readFrom: carriedCursor, now, config }) : null,
      sweepId,
      customerId,
      now,
    });
    await storeScorecards(tx, { kind, inputs, config, clock });
    const auditId = audit ? await replaceAudit(tx, audit) : null;
    if (kind === 'hourly' && inputs.campaigns)
      await saveSnapshot(tx, { workspaceId, customerId, takenAt: now, payload: { campaigns: inputs.campaigns.campaigns } });
    if (!samePending(pending, plan.pending)) await saveState(tx, { workspaceId, customerId, state: { pendingFindings: plan.pending } });
    await finishSweep(tx, { workspaceId, sweepId, status, finishedAt: new Date(), summary, report, error });
    if (parked && !turn?.second)
      await recordRunFailure(tx, { workspaceId, customerId, sweepId, kind, status: 'parked', error, at: new Date() });
    // In the same step: with results that are stored and a review that nobody knows of, a problem that is said only once would be lost.
    return parked ? [] : jobRequestsOf(tx, { sweepId, kind, clock, now, config, auditId });
  });
  // A check that could read nothing says nothing of the alerts either.
  if (kind === 'hourly' && !parked)
    await noteCheckOfLogin(db, settings, { any: madisonRulesHere.any, now }).catch((error: unknown) =>
      logger.warn('Whether the login has alerts of Madison is not noted', {
        customerId,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  const notSetUp = detection.skipped.filter((key) => skipReasons[key] === 'rule-missing');
  const outcome: SweepOutcome =
    !parked && notSetUp.length > 0
      ? { sweepId, status: 'checks-not-set-up', counts: plan.counts, notSetUp }
      : { sweepId, status, counts: plan.counts };
  const spend =
    kind === 'daily' && inputs['campaign-economics'] && inputs['campaign-inventory']
      ? usualSpendOf({ economics: inputs['campaign-economics'], inventory: inputs['campaign-inventory'], today: clock.date })
      : null;
  return {
    outcome: {
      ...outcome,
      ...(spend !== null && { usualSpend: spend }),
      ...(!parked && hourlyWindows && { hourlyNumbers: true as const }),
    },
    requests,
  };
}

/**
 * Where Zernio's ads sync places the ads and ad sets a Meta change names, read over Zernio's API. A failed read is logged
 * and thrown: the change source fails, the cursor stays and the next sweep reads the same changes again, as v1 did.
 * Storing them without their campaigns would lose those campaigns for good.
 */
async function findMetaObjectsOrThrow({
  customerId,
  ids,
  logger,
}: {
  customerId: string;
  ids: { adIds: string[]; adSetIds: string[] };
  logger: SweepLogger;
}): Promise<MetaObjects> {
  try {
    return await zernioReads().findMetaObjects({ customerId, ...ids });
  } catch (error) {
    logger.warn('Meta objects not read from Zernio: the changes wait for the next sweep', {
      customerId,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/** Madison's rules of the sweep's kind that are not there, or are turned off. None when the rules were not read. */
const missingRulesOf = ({ kind, config, rules }: { kind: SweepKind; config: MadisonConfig; rules: RuleCheckState[] | undefined }) =>
  madisonRules(config).filter(
    ({ checkKey, variant }) =>
      rules !== undefined &&
      RULE_CHECK_KIND[checkKey] === kind &&
      !rules.some((rule) => rule.checkKey === checkKey && (rule.variant ?? null) === variant),
  );

/** Asked only when an hourly rule is missing, so an account with all its rules costs no extra call. A failed read is null: the check then counts as not read. */
async function hourlyWindowsOf({
  config,
  client,
  missing,
  logger,
}: {
  config: MadisonConfig;
  client: ZernioClient;
  missing: MadisonRuleDefinition[];
  logger: SweepLogger;
}): Promise<boolean | null | undefined> {
  if (!missing.some(({ body }) => readsHourlyWindow(body))) return undefined;
  try {
    return await readHourlyWindows({ config, client });
  } catch (error) {
    logger.warn('Could not read whether Zernio keeps hourly numbers for the ad account', {
      customerId: config.customerId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** The rule checks have their reasons. The status check gets one when the automation it reads is not set up. */
function skipReasonsOf({
  detection,
  results,
}: {
  detection: ReturnType<typeof runDetectors>;
  results: SourceResults;
}): NonNullable<SweepSummary['skipReasons']> {
  const statusEvents = results['status-events'];
  const missing = statusEvents?.status === 'failed' && statusEvents.notSetUp && detection.skipped.includes(STATUS_FLIP_CHECK);
  return { ...detection.skipReasons, ...(missing && { [STATUS_FLIP_CHECK]: 'rule-missing' as const }) };
}

/** With no cursor yet the first sweep read from now, so that is where the cursor starts even when nothing changed. */
function changesRead({
  events,
  readFrom,
  now,
  config,
}: {
  events: ChangesRead['events'];
  readFrom: string | null;
  now: Date;
  config: MadisonConfig;
}): ChangesRead {
  return { events, readFrom, cursor: latestEventTime(events, readFrom ?? accountDateTime({ now, timeZone: config.timeZone })) };
}
