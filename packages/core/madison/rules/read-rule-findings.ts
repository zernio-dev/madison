import { RULE_CHECK_KIND, type RuleCheckKey } from '../config';
import { campaignFinding, round2 } from '../detectors/campaign-finding';
import { pricedOutCampaignIds } from '../find-priced-out-campaigns';
import { costPerClick } from '../measure-cpc';
import { accountClock, accountDateTime, shiftDate } from '../schedule';
import {
  BUDGET_LIMITED_RANK,
  budgetLimitedWindow,
  checkOf,
  CPC_BLOWOUT_WINDOW,
  madisonRules,
  readsHourlyWindow,
  rulesPerCheck,
  ruleSaysOf,
  SPEND_PACE_UNDER,
  SPEND_PACE_WINDOW,
  ZERO_DELIVERY_DAY_WINDOW,
  ZERO_DELIVERY_HOURS,
  ZERO_DELIVERY_WINDOW,
  zeroDayWindows,
} from './definitions';
import { groupSearchMatches, judgesSearchObjects, type SearchCheck } from './group-search-matches';
import { readConditions, type Read } from './read-condition';
import type {
  CheckKey,
  DetectedFinding,
  DetectorContext,
  FindingEvidence,
  MadisonConfig,
  RuleCheckState,
  RuleSkipReason,
  Severity,
  SourceData,
  SweepKind,
} from '../types';

const HOUR_MS = 60 * 60 * 1000;
// An hourly rule runs every hour: a last run older than this missed its slot, and its alerts are not current.
const FRESH_HOURLY_RUN_MS = 2 * HOUR_MS;

type OpenAlert = RuleCheckState['openAlerts'][number];
type LastRun = NonNullable<RuleCheckState['lastRun']>;

const dateOf = ({ at, config }: { at: string; config: MadisonConfig }) =>
  accountClock({ now: new Date(at), timeZone: config.timeZone }).date;

/** A run that matched nothing records no evaluation, so its account day is read from when it ran. */
const judgedDayOf = ({ lastRun, config }: { lastRun: LastRun; config: MadisonConfig }) =>
  lastRun.today ?? dateOf({ at: lastRun.ranAt, config });

/** A rule that starts now has no run to read yet: until then its run of the day before counts, for a sweep in the same minutes. */
const RUN_TAKES_MINUTES = 15;
const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/**
 * The account day a daily rule last came due: today once its time has passed, yesterday before it. The time is the rule's own in
 * Zernio, because a person may have changed it there. From now, not from the day of the sweep: one that waited over midnight has the day before.
 */
function dueDayOf({ state, context: { now, config } }: { state: RuleCheckState; context: DetectorContext }): string {
  const at = accountDateTime({ now, timeZone: config.timeZone });
  const due = minutesOf(at.slice(11, 16)) >= minutesOf(state.runsAt ?? config.rulesRunAt) + RUN_TAKES_MINUTES;
  return due ? at.slice(0, 10) : shiftDate(at.slice(0, 10), -1);
}

/** A daily or weekly rule (both run each day) is current only when it ran on the day it last came due: an older run judged other days. */
function isStale({ state, lastRun, context }: { state: RuleCheckState; lastRun: LastRun; context: DetectorContext }): boolean {
  if (RULE_CHECK_KIND[state.checkKey] !== 'hourly') return judgedDayOf({ lastRun, config: context.config }) < dueDayOf({ state, context });
  return context.now.getTime() - Date.parse(lastRun.ranAt) > FRESH_HOURLY_RUN_MS;
}

/** A new rule runs for the first time within its hour, and a daily one within its day. */
function waitsForFirstRun({ checkKey, lastRun, madeAt }: RuleCheckState, now: Date): boolean {
  if (lastRun !== null || !madeAt) return false;
  return now.getTime() - Date.parse(madeAt) < (RULE_CHECK_KIND[checkKey] === 'hourly' ? FRESH_HOURLY_RUN_MS : 24 * HOUR_MS);
}

function runSkipReason({ state, context }: { state: RuleCheckState; context: DetectorContext }): RuleSkipReason | null {
  const { lastRun } = state;
  if (waitsForFirstRun(state, context.now)) return 'first-run';
  if (lastRun?.outcome === 'failed') return 'run-failed';
  return lastRun === null || isStale({ state, lastRun, context }) ? 'run-stale' : null;
}

/** Why a check with fewer rules than its definitions cannot run; null when it has every rule that Zernio takes on this ad account. */
function gapReasonOf({
  checkKey,
  states,
  context: { config, hourlyWindows, noRuleYet },
}: {
  checkKey: RuleCheckKey;
  states: RuleCheckState[];
  context: DetectorContext;
}): RuleSkipReason | null {
  const missing = madisonRules(config).filter(
    (rule) => rule.checkKey === checkKey && !states.some((state) => (state.variant ?? null) === rule.variant),
  );
  const allIn = (checks: ReadonlySet<string> | undefined) =>
    checks !== undefined && missing.length > 0 && missing.every((rule) => checks.has(checkOf(rule)));
  if (allIn(noRuleYet?.notMade)) return 'not-made';
  if (allIn(noRuleYet?.comes)) return states.length === 0 ? 'rule-comes' : null;
  if (allIn(noRuleYet?.waits)) return states.length === 0 ? 'rule-waits' : null;
  const hourlyInDoubt = hourlyWindows === false || hourlyWindows === null;
  if (!hourlyInDoubt || missing.some(({ body }) => !readsHourlyWindow(body))) return 'rule-missing';
  if (hourlyWindows === null) return 'read-failed';
  return states.length === 0 ? 'not-available' : null;
}

const SKIP_REASON_ORDER: RuleSkipReason[] = ['run-failed', 'run-stale', 'first-run'];

function skipReasonOf({
  checkKey,
  states,
  expectedRules,
  inputs,
  context,
}: {
  checkKey: RuleCheckKey;
  states: RuleCheckState[];
  expectedRules: number | undefined;
  inputs: Partial<SourceData>;
  context: DetectorContext;
}): RuleSkipReason | null {
  if (inputs['rule-checks'] === undefined) return 'read-failed';
  if (states.length !== expectedRules) {
    const gap = gapReasonOf({ checkKey, states, context });
    if (gap) return gap;
  }
  const reasons = states.map((state) => runSkipReason({ state, context }));
  return SKIP_REASON_ORDER.find((candidate) => reasons.includes(candidate)) ?? null;
}

function windowDates({ window, today }: { window: string; today: string }): { from: string; to: string } {
  const [, from, to] = /^(\d+)_to_(\d+)_days_ago$/.exec(window) ?? [];
  return { from: shiftDate(today, -Number(from)), to: shiftDate(today, -Number(to)) };
}

const ratioOf = (numerator: number | null, denominator: number | null) =>
  numerator === null || !denominator ? null : round2(numerator / denominator);

/** The account hour that ended where the run's hourly windows did: the last hour a spend-pace reading counts. */
function lastHourOf({ through, config }: { through: string | null; config: MadisonConfig }): { date: string; hour: number } | null {
  return through === null ? null : accountClock({ now: new Date(Date.parse(through) - 1), timeZone: config.timeZone });
}

function spendPaceEvidence({
  read,
  hourlyThrough,
  config,
}: {
  read: Read;
  hourlyThrough: string | null;
  config: MadisonConfig;
}): FindingEvidence {
  const ratio = read('spend', SPEND_PACE_WINDOW);
  const usual = read('spend', SPEND_PACE_WINDOW, 'usual');
  const budgetUsed = read('budget_used', 'today');
  const { budgetMultiple } = config.checks['spend-pace'];
  const spent = ratio === null || usual === null ? null : round2(ratio * usual);
  const clicks = read('clicks', SPEND_PACE_WINDOW);
  return {
    hour: lastHourOf({ through: hourlyThrough, config })?.hour ?? null,
    spentSoFar: spent,
    baselineSoFar: usual === null ? null : round2(usual),
    ratio: ratio === null ? null : round2(ratio),
    dailyBudget: read('daily_budget', 'today'),
    overBudget: budgetUsed !== null && budgetMultiple !== null && budgetUsed >= budgetMultiple * 100,
    clicksSoFar: clicks,
    cpcSoFar: spent === null || clicks === null ? null : round2(costPerClick({ spend: spent, clicks })),
  };
}

const share = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);

function budgetLimitedEvidence({ read, config }: { read: Read; config: MadisonConfig }): FindingEvidence {
  const window = budgetLimitedWindow(config);
  return {
    days: config.checks['budget-limited'].days,
    impressions: read('impressions', window),
    spend: read('spend', window),
    searchImpressionShare: share(read('search_impression_share', window)),
    lostToBudget: share(read('search_budget_lost_impression_share', window)),
    lostToRank: share(read('search_rank_lost_impression_share', window)),
  };
}

/**
 * More budget is only worth asking for on a campaign whose clicks are not overpriced (an open CPC finding: the budget runs out on
 * price, not demand); otherwise it is info. Rank is info.
 */
function judgeBudgetLimited({ finding, pricedOut }: { finding: DetectedFinding; pricedOut: Set<string> }): DetectedFinding {
  if (finding.key.endsWith(':rank')) return { ...finding, severity: 'info' };
  const isPricedOut = pricedOut.has(finding.scope.campaignId ?? '');
  return { ...finding, severity: isPricedOut ? 'info' : 'warn', evidence: { ...finding.evidence, pricedOut: isPricedOut } };
}

interface EvidenceArgs {
  read: Read;
  openedAt: string | null;
  today: string;
  ranAt: string | null;
  config: MadisonConfig;
  goalChangedAt: string | null;
  hourlyThrough: string | null;
}

const wholeHoursBetween = ({ from, to }: { from: string; to: string }) =>
  Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / HOUR_MS));

/**
 * Which branch of the rule fired, as `window`. The 3-hour branch counts the outage from the alert: it opened on 3 silent hours and
 * every run since found the campaign still silent. The yesterday branch knows only that the whole day was silent.
 */
function zeroDeliveryEvidence({ read, openedAt, ranAt, config }: EvidenceArgs): FindingEvidence {
  const usualLastHours = read('impressions', ZERO_DELIVERY_WINDOW, 'usual');
  const lastHoursSilent =
    read('impressions', ZERO_DELIVERY_WINDOW) === 0 &&
    usualLastHours !== null &&
    usualLastHours >= config.checks['zero-delivery'].minExpectedImpressions;
  const expected = lastHoursSilent ? usualLastHours : read('impressions', ZERO_DELIVERY_DAY_WINDOW, 'usual');
  const sinceOpened = openedAt && ranAt ? wholeHoursBetween({ from: openedAt, to: ranAt }) : 0;
  return {
    window: lastHoursSilent ? ZERO_DELIVERY_WINDOW : ZERO_DELIVERY_DAY_WINDOW,
    hoursWithoutImpressions: lastHoursSilent ? ZERO_DELIVERY_HOURS + sinceOpened : null,
    expectedImpressions: expected === null ? null : Math.round(expected),
  };
}

type AlertCheckKey = Exclude<RuleCheckKey, SearchCheck>;

/** The evidence each check's feed description reads, rebuilt from what the rule measured on the account day `today`. */
const EVIDENCE_OF: Record<AlertCheckKey, (args: EvidenceArgs) => FindingEvidence> = {
  'cpc-drift': ({ read, today, goalChangedAt }) => {
    const spend = read('spend', 'yesterday');
    const clicks = read('clicks', 'yesterday');
    const ratio = read('cpc', 'yesterday');
    const cpc = ratioOf(spend, clicks);
    return {
      date: shiftDate(today, -1),
      spend,
      clicks,
      cpc,
      ratio: ratio === null ? null : round2(ratio),
      usualCpc: ratioOf(cpc, ratio),
      goalChangedAt,
    };
  },
  'conversion-health': ({ read, today, config }) => {
    const windows = zeroDayWindows(config);
    return {
      days: windows.map((window) => windowDates({ window, today }).to).join(', '),
      clicks: windows.reduce((sum, window) => sum + (read('clicks', window) ?? 0), 0),
      conversions: 0,
    };
  },
  frequency: ({ read, config }) => ({
    averageFrequency: read('frequency', 'last_7d'),
    cap: config.checks.frequency.max,
    impressions: read('impressions', 'last_7d'),
  }),
  'zero-delivery': zeroDeliveryEvidence,
  // An hour that spent without a click has a price (the old detector's: all of it for one click) but no ratio to its usual.
  'cpc-blowout': ({ read, today, goalChangedAt, hourlyThrough, config }) => {
    const spend = read('spend', CPC_BLOWOUT_WINDOW);
    const clicks = read('clicks', CPC_BLOWOUT_WINDOW);
    const ratio = read('cpc', CPC_BLOWOUT_WINDOW);
    const cpc = spend === null || clicks === null ? null : round2(costPerClick({ spend, clicks }));
    const budgetUsed = read('budget_used', CPC_BLOWOUT_WINDOW);
    const dailyBudget = budgetUsed ? ratioOf(spend, budgetUsed / 100) : null;
    const date = lastHourOf({ through: hourlyThrough, config })?.date ?? today;
    return {
      date,
      spend,
      clicks,
      cpc,
      ratio: ratio === null ? null : round2(ratio),
      usualCpc: ratioOf(cpc, ratio),
      dailyBudget,
      goalChangedAt,
    };
  },
  'spend-pace': spendPaceEvidence,
  'budget-limited': budgetLimitedEvidence,
};

// A blowout is an event, one per campaign and day like the detector it replaced: later hours of the same day update it. The day is
// the judged hour's, in the evidence, so an alert that stays open over several hours reads as one event, not one per run. Its rule's
// critical group is its conditions, so every match is critical, also one whose alert closed before the sweep read it.
const EVENT_SEVERITY: Partial<Record<AlertCheckKey, Severity>> = { 'cpc-blowout': 'critical' };

/**
 * Whether the check's rule is read from its recent runs' matches (`recentMatches`): each is an event, whatever its alert did since.
 * @lintignore Read by apps/scheduler/, which knip does not scan.
 */
export const isEventCheck = (checkKey: RuleCheckKey) => checkKey in EVENT_SEVERITY;

const titleOf = ({ name, state, config }: { name: string; state: RuleCheckState; config: MadisonConfig }) =>
  `${name}: ${ruleSaysOf({ config, checkKey: state.checkKey, variant: state.variant })}`;

/**
 * A campaign the last run matched is an open finding with what the rule measured; one whose alert the rule holds open without
 * matching it only keeps a live finding alive, with the reading it already has.
 */
function findingOf({
  state,
  checkKey,
  alert,
  context,
}: {
  state: RuleCheckState;
  checkKey: AlertCheckKey;
  alert: OpenAlert;
  context: DetectorContext;
}): DetectedFinding {
  const finding = campaignFinding({
    checkKey,
    campaignId: alert.campaignId,
    campaignName: alert.campaignName,
    severity: alert.severity === 'critical' ? 'critical' : 'warn',
    title: titleOf({ name: alert.campaignName ?? alert.campaignId, state, config: context.config }),
    evidence: {
      ruleId: state.ruleId,
      openedAt: alert.openedAt,
      ...EVIDENCE_OF[checkKey]({
        read: readConditions(alert.conditions),
        openedAt: alert.openedAt,
        today: state.lastRun?.today ?? context.clock.date,
        ranAt: state.lastRun?.ranAt ?? null,
        config: context.config,
        goalChangedAt: context.goalChangedAt?.[alert.campaignId] ?? null,
        hourlyThrough: state.lastRun?.hourlyThrough ?? null,
      }),
    },
  });
  if (state.checkKey === 'budget-limited') finding.key += state.variant === BUDGET_LIMITED_RANK ? ':rank' : ':budget';
  return alert.matched ? finding : { ...finding, strength: 'hold', keepsReading: true };
}

function eventFindings({
  state,
  checkKey,
  severity,
  context,
}: {
  state: RuleCheckState;
  checkKey: AlertCheckKey;
  severity: Severity;
  context: DetectorContext;
}): DetectedFinding[] {
  const openedAt = new Map(state.openAlerts.map((alert) => [alert.campaignId, alert.openedAt]));
  return (state.recentMatches ?? []).map((match): DetectedFinding => {
    const finding = campaignFinding({
      checkKey,
      campaignId: match.id,
      campaignName: match.name,
      severity,
      title: titleOf({ name: match.name, state, config: context.config }),
      evidence: {
        ruleId: state.ruleId,
        openedAt: openedAt.get(match.id) ?? null,
        ...EVIDENCE_OF[checkKey]({
          read: readConditions(match.conditions),
          openedAt: openedAt.get(match.id) ?? null,
          today: match.today,
          ranAt: state.lastRun?.ranAt ?? null,
          config: context.config,
          goalChangedAt: context.goalChangedAt?.[match.id] ?? null,
          hourlyThrough: match.hourlyThrough,
        }),
      },
    });
    return { ...finding, key: `${finding.key}:${String(finding.evidence.date)}`, lifecycle: 'event' };
  });
}

const SEVERITY_RANK: Record<DetectedFinding['severity'], number> = { info: 0, warn: 1, critical: 2 };
const rankOf = (finding: DetectedFinding) => (finding.keepsReading ? 0 : 10) + SEVERITY_RANK[finding.severity];

/** A campaign whose goals just changed can still have an alert open on the check's other rule: the reading that matched wins. Of an event's matches, the newest. */
function onePerKey(findings: DetectedFinding[]): DetectedFinding[] {
  const byKey = new Map<string, DetectedFinding>();
  for (const finding of findings) {
    const kept = byKey.get(finding.key);
    if (!kept || rankOf(finding) > rankOf(kept)) byKey.set(finding.key, finding);
  }
  return [...byKey.values()];
}

// These read the findings of the checks before them: a pace the campaigns that stopped, and budget-limited the prices.
const JUDGED_LAST: readonly RuleCheckKey[] = ['spend-pace', 'budget-limited'];
const judgedInOrder = (checks: readonly RuleCheckKey[]) => [...checks].sort((a, b) => JUDGED_LAST.indexOf(a) - JUDGED_LAST.indexOf(b));

// The hourly rule a campaign moves to opens its own alert on its second match: until then the alert left behind holds the finding.
const HANDOVER_MS = 3 * HOUR_MS;

/**
 * An open alert the rule's last run did not evaluate: a filter moved its campaign to the check's other rule, which judges it now.
 * `handover` while that rule may still be confirming its own alert.
 */
function leftBehind({ state: { lastRun, checkKey }, alert }: { state: RuleCheckState; alert: OpenAlert }): 'no' | 'handover' | 'yes' {
  if (!alert.lastEvaluatedAt || !lastRun) return 'no';
  const unreadFor = Date.parse(lastRun.ranAt) - Date.parse(alert.lastEvaluatedAt);
  if (unreadFor <= 0) return 'no';
  return RULE_CHECK_KIND[checkKey] === 'hourly' && unreadFor <= HANDOVER_MS ? 'handover' : 'yes';
}

function findingsOfState({
  state,
  inputs,
  context,
}: {
  state: RuleCheckState;
  inputs: Partial<SourceData>;
  context: DetectorContext;
}): DetectedFinding[] {
  const { checkKey } = state;
  if (judgesSearchObjects(checkKey)) return groupSearchMatches({ state, config: context.config, negatives: inputs.negatives ?? [] });
  const eventSeverity = EVENT_SEVERITY[checkKey];
  if (eventSeverity) return eventFindings({ state, checkKey, severity: eventSeverity, context });
  return state.openAlerts.flatMap((alert) => {
    const left = leftBehind({ state, alert });
    if (left === 'yes') return [];
    return findingOf({ state, checkKey, alert: left === 'handover' ? { ...alert, matched: false } : alert, context });
  });
}

/**
 * A campaign that stopped also spends less than usual: that is one problem. While the check of the impressions tells it, the slower pace
 * tells nothing, and one that was open before closes. A pace that is still slow when the impressions are back opens then. An alert of the
 * impressions without a match takes nothing away, and a rule of the pace that a person changed always tells what it finds.
 */
function onePerStop({
  found,
  states,
  before,
}: {
  found: DetectedFinding[];
  states: RuleCheckState[];
  before: DetectedFinding[];
}): DetectedFinding[] {
  const slower = new Set(states.flatMap(({ variant, asMade, ruleId }) => (variant === SPEND_PACE_UNDER && asMade ? [ruleId] : [])));
  const stopped = new Set(
    before.flatMap(({ checkKey, strength, scope }) => (checkKey === 'zero-delivery' && strength === 'open' ? [scope.campaignId] : [])),
  );
  return found.filter(({ evidence, scope }) => !(slower.has(String(evidence.ruleId)) && stopped.has(scope.campaignId)));
}

export interface RuleFindings {
  findings: DetectedFinding[];
  ran: CheckKey[];
  skipped: CheckKey[];
  skipReasons: Partial<Record<CheckKey, RuleSkipReason>>;
}

/**
 * The findings of the checks the account runs as ad rules, from each rule's open alerts. A check whose rules could not be read or are
 * not all there, one of which failed or missed its slot, or that cannot be judged yet is skipped with its reason, so it resolves nothing.
 */
export function readRuleFindings({
  kind,
  inputs,
  context,
}: {
  kind: SweepKind;
  inputs: Partial<SourceData>;
  context: DetectorContext;
}): RuleFindings {
  const result: RuleFindings = { findings: [], ran: [], skipped: [], skipReasons: {} };
  const expectedRules = rulesPerCheck(context.config);
  for (const checkKey of judgedInOrder(context.config.ruleChecks.filter((key) => RULE_CHECK_KIND[key] === kind))) {
    const states = (inputs['rule-checks'] ?? []).filter((state) => state.checkKey === checkKey);
    const skipReason = skipReasonOf({ checkKey, states, expectedRules: expectedRules.get(checkKey), inputs, context });
    if (skipReason) {
      result.skipped.push(checkKey);
      result.skipReasons[checkKey] = skipReason;
      continue;
    }
    const found = states.flatMap((state) => findingsOfState({ state, inputs, context }));
    const findings = onePerKey(checkKey === 'spend-pace' ? onePerStop({ found, states, before: result.findings }) : found);
    const pricedOut = new Set([...(context.pricedOutCampaignIds ?? []), ...pricedOutCampaignIds(result.findings)]);
    result.findings.push(
      ...(checkKey === 'budget-limited' ? findings.map((finding) => judgeBudgetLimited({ finding, pricedOut })) : findings),
    );
    result.ran.push(checkKey);
  }
  return result;
}
