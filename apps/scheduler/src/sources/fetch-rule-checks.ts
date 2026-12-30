import { z } from 'zod';
import { RULE_CHECK_KIND } from '@madison/core/madison/config';
import { checkOf, madisonRules, readEveryRule, ruleOfCheck } from '@madison/core/madison/rules/definitions';
import { judgesSearchObjects } from '@madison/core/madison/rules/group-search-matches';
import { sameJson } from '@madison/core/madison/rules/plan-rule-sync';
import { isEventCheck } from '@madison/core/madison/rules/read-rule-findings';
import { storedRuleSchema } from '@madison/core/madison/services/sync-rules';
import { hasAlertsOf } from '@madison/core/madison/setup/login-rules';
import { markOf } from '@madison/core/madison/rules/plan-rule-sync';
import type { RuleCheckState, RuleMatch } from '@madison/core/madison/types';
import { loginRunOf } from '../ended-login';
import type { Source, SourceContext } from './types';

const rulesSchema = z.object({
  rules: z.array(
    // The mark of a rule is made from all of it.
    z.looseObject({
      id: z.string(),
      name: z.string(),
      enabled: z.boolean(),
      createdAt: z.string(),
      filters: z.unknown().optional(),
      conditions: z.unknown().optional(),
      lifecycle: z.unknown().optional(),
      schedule: z
        .looseObject({ times: z.array(z.looseObject({ at: z.string().regex(/^\d\d:\d\d$/) })).nullish() })
        .optional()
        .catch(undefined),
    }),
  ),
});

const objectSchema = z.object({
  id: z.string(),
  name: z.string(),
  campaignId: z.string().nullable().optional(),
  campaignName: z.string().nullable().optional(),
  conditions: z.array(
    z.object({
      metric: z.string(),
      window: z.string(),
      of: z.string().optional(),
      compareTo: z.unknown().optional(),
      actual: z.number().nullable(),
      met: z.boolean().optional().catch(undefined),
    }),
  ),
  readings: z.array(z.object({ metric: z.string(), window: z.string(), actual: z.number().nullable() })).optional(),
});

// A run that did not happen (`paused`) reads as failed, and one stopped by the daily cap as held back.
const OUTCOME_OF_RUN = {
  triggered: 'triggered',
  cooldown: 'cooldown',
  daily_limit: 'cooldown',
  no_match: 'no_match',
  failed: 'failed',
  paused: 'failed',
} as const;

const runsSchema = z.object({
  runs: z.array(
    z.object({
      ranAt: z.string(),
      outcome: z.enum(['triggered', 'cooldown', 'daily_limit', 'no_match', 'failed', 'paused']),
      objectsEvaluated: z.number().int().optional(),
      error: z.string().nullish().catch(undefined),
      evaluation: z
        .object({
          today: z.string(),
          hourlyThrough: z.string().nullable().optional(),
          matched: z.array(objectSchema),
          matchedTotal: z.number().int().optional(),
        })
        .nullable(),
    }),
  ),
});

const alertsSchema = z.object({
  alerts: z.array(
    z.object({
      ruleId: z.string(),
      objectId: z.string(),
      severity: z.enum(['warning', 'critical']).nullable(),
      openedAt: z.string().nullable(),
      lastEvaluatedAt: z.string(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

const HOUR_MS = 60 * 60 * 1000;
const ALERTS_PAGE_SIZE = '100';
// An ad account's rules hold one alert per campaign: more pages than this is a response that never ends, not an account.
const MAX_ALERT_PAGES = 20;

type MatchedObject = z.infer<typeof objectSchema>;
type Run = z.infer<typeof runsSchema>['runs'][number];
export type Alert = z.infer<typeof alertsSchema>['alerts'][number];
type MadisonRule = Pick<RuleCheckState, 'checkKey' | 'variant' | 'ruleId' | 'runsAt' | 'madeAt' | 'asMade'>;
type RecentMatches = NonNullable<RuleCheckState['recentMatches']>;

export const conditionsOf = (object: MatchedObject | undefined) => [...(object?.conditions ?? []), ...(object?.readings ?? [])];

const matchOf = (object: MatchedObject): RuleMatch => ({
  id: object.id,
  name: object.name,
  campaignId: object.campaignId ?? null,
  campaignName: object.campaignName ?? null,
  conditions: conditionsOf(object),
});

const lastRunOf = (run: Run | null): RuleCheckState['lastRun'] =>
  run && {
    ranAt: run.ranAt,
    outcome: OUTCOME_OF_RUN[run.outcome],
    today: run.evaluation?.today ?? null,
    hourlyThrough: run.evaluation?.hourlyThrough ?? null,
    ...(run.objectsEvaluated !== undefined && { judged: run.objectsEvaluated }),
  };

export const readRuns = async ({ context, ruleId, limit }: { context: SourceContext; ruleId: string; limit: number }) =>
  (await context.client.get(`/api/v1/ads/rules/${ruleId}/runs`, { limit: String(limit) }, runsSchema)).runs;

/** A keyword or search-term rule is read from its last run's matches alone: its alerts are one per keyword or term, never a campaign. */
async function readSearchRuleState({ context, rule }: { context: SourceContext; rule: MadisonRule }): Promise<RuleCheckState> {
  const [run = null] = await readRuns({ context, ruleId: rule.ruleId, limit: 1 });
  const matched = run?.evaluation?.matched ?? [];
  const lastRun = lastRunOf(run);
  return {
    ...rule,
    openAlerts: [],
    matches: matched.map(matchOf),
    lastRun: lastRun && { ...lastRun, matchedTotal: run?.evaluation?.matchedTotal ?? matched.length },
  };
}

/** An event rule runs every hour, so its lookback is that many runs; the page may reach further back, the time bound cuts it. */
function recentMatchesOf({ runs, context }: { runs: Run[]; context: SourceContext }): RecentMatches {
  const since = context.now.getTime() - context.config.eventRuleRunLookbackMs;
  return runs.flatMap(({ ranAt, evaluation }) => {
    if (!evaluation || Date.parse(ranAt) < since) return [];
    return evaluation.matched.map((object) => ({
      ...matchOf(object),
      today: evaluation.today,
      hourlyThrough: evaluation.hourlyThrough ?? null,
    }));
  });
}

async function readRuleState({
  context,
  rule,
  alerts,
  asksMeta,
}: {
  context: SourceContext;
  rule: MadisonRule;
  alerts: Alert[];
  /** A run of the rule asks Meta itself. */
  asksMeta: boolean;
}): Promise<RuleCheckState> {
  if (judgesSearchObjects(rule.checkKey)) return readSearchRuleState({ context, rule });
  const isEvent = isEventCheck(rule.checkKey);
  const runs = await readRuns({
    context,
    ruleId: rule.ruleId,
    limit: isEvent ? Math.ceil(context.config.eventRuleRunLookbackMs / HOUR_MS) : 1,
  });
  const lastRun = runs[0] ?? null;
  const loginRun = asksMeta && lastRun ? loginRunOf(lastRun) : null;
  if (loginRun) context.loginRuns?.push(loginRun);
  const matched = new Map((lastRun?.evaluation?.matched ?? []).map((object) => [object.id, object]));
  return {
    ...rule,
    lastRun: lastRunOf(lastRun),
    ...(isEvent && { recentMatches: recentMatchesOf({ runs, context }) }),
    openAlerts: alerts.map((alert) => {
      const object = matched.get(alert.objectId);
      return {
        campaignId: alert.objectId,
        severity: alert.severity,
        openedAt: alert.openedAt,
        lastEvaluatedAt: alert.lastEvaluatedAt,
        campaignName: object?.name ?? null,
        matched: object !== undefined,
        conditions: conditionsOf(object),
      };
    }),
  };
}

/** The open alerts of every rule of the ad account, in one read a page. */
export async function readOpenAlerts(context: SourceContext): Promise<Alert[]> {
  const { socialAccountId: accountId, customerId: adAccountId } = context.config;
  const alerts: Alert[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_ALERT_PAGES; page++) {
    const read = await context.client.get(
      '/api/v1/ads/rules/alerts',
      { accountId, adAccountId, limit: ALERTS_PAGE_SIZE, cursor },
      alertsSchema,
    );
    alerts.push(...read.alerts);
    if (!read.nextCursor) return alerts;
    cursor = read.nextCursor;
  }
  throw new Error(`More than ${MAX_ALERT_PAGES} pages of open alerts on the ad account: reading on would leave some out`);
}

type Judged = Pick<z.infer<typeof rulesSchema>['rules'][number], 'filters' | 'conditions' | 'lifecycle'>;
const judged = ({ filters, conditions, lifecycle }: Judged) => ({ filters: filters ?? [], conditions, lifecycle: lifecycle ?? {} });

/**
 * Whether Madison itself wrote this version of the rule. Its definition can be a newer one: after a new usual daily spend, a rule with an
 * open alert keeps its old limits until the alert closes (setup/follow-spend.ts).
 */
function isWritten(rule: { id: string }, marks: Record<string, string[]>): boolean {
  const { data } = storedRuleSchema.safeParse(rule);
  return data !== undefined && Object.hasOwn(marks, rule.id) && marks[rule.id]!.includes(markOf(data));
}

/** Zernio reads the history of the changes from the ad platform for such a rule. All the rest that a rule judges are numbers that Zernio keeps. */
const filtersOnChanges = ({ filters }: { filters?: unknown }): boolean =>
  z
    .array(z.looseObject({ field: z.unknown() }))
    .safeParse(filters)
    .data?.some(({ field }) => field === 'days_since_change') ?? false;

const oldestFirst = (a: { createdAt: string; id: string }, b: { createdAt: string; id: string }) =>
  a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/**
 * Madison's own enabled rules, known by id, that stand for a check of the sweep's kind. Two syncs at once can leave the same rule twice until the next sync
 * disables the newer copy: the oldest is the one the sync keeps, so it is the one read.
 */
async function readMadisonRules(context: SourceContext): Promise<Array<{ rule: MadisonRule; asksMeta: boolean }>> {
  const { config } = context;
  const ownIds = await context.readOwnRuleIds('rules');
  const rules = await readEveryRule(
    async ({ limit, skip }) =>
      (
        await context.client.get(
          '/api/v1/ads/rules',
          { accountId: config.socialAccountId, adAccountId: config.customerId, limit: String(limit), skip: String(skip) },
          rulesSchema,
        )
      ).rules,
  );
  if (context.madisonRulesHere && Object.keys(ownIds).length > 0)
    context.madisonRulesHere.any = hasAlertsOf(config, { rules, own: ownIds });
  for (const { id, enabled } of rules) if (!enabled && Object.hasOwn(ownIds, id)) context.turnedOff?.add(ownIds[id]!);
  const byCheck = new Map<string, { rule: MadisonRule; asksMeta: boolean }>();
  const written = new Map(madisonRules(config).map((definition) => [checkOf(definition), definition.body]));
  let marks: Record<string, string[]> | undefined;
  for (const rule of rules.filter(({ id, enabled }) => enabled && Object.hasOwn(ownIds, id)).sort(oldestFirst)) {
    const check = ruleOfCheck({ check: ownIds[rule.id], config });
    if (!check || RULE_CHECK_KIND[check.checkKey] !== context.kind) continue;
    const key = `${check.checkKey}:${check.variant ?? ''}`;
    const [runsAt] = (rule.schedule?.times ?? []).map(({ at }) => at).sort();
    if (byCheck.has(key)) continue;
    const body = written.get(ownIds[rule.id]!);
    const asMade =
      body !== undefined &&
      (sameJson(judged(rule), judged(body)) || isWritten(rule, (marks ??= (await context.readWrittenMarks?.()) ?? {})));
    byCheck.set(key, {
      rule: { ruleId: rule.id, ...check, madeAt: rule.createdAt, asMade, ...(runsAt && { runsAt }) },
      asksMeta: config.platform === 'meta' && filtersOnChanges(rule),
    });
  }
  return [...byCheck.values()];
}

/** Madison's ad rules of the sweep's kind on the account (kept by `pnpm sync-rules`), each with its last run and open alerts. */
export const fetchRuleChecks: Source<'rule-checks'> = {
  key: 'rule-checks',
  async fetch(context): Promise<RuleCheckState[]> {
    const rules = await readMadisonRules(context);
    const alerts = rules.some(({ rule: { checkKey } }) => !judgesSearchObjects(checkKey)) ? await readOpenAlerts(context) : [];
    return Promise.all(
      rules.map(({ rule, asksMeta }) =>
        readRuleState({ context, rule, asksMeta, alerts: alerts.filter(({ ruleId }) => ruleId === rule.ruleId) }),
      ),
    );
  },
};
