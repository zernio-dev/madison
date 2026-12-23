/**
 * Copied from Zernio's app: the bodies Zernio's `/v1/ads/rules` routes parse. Madison's rule
 * tests check its rule definitions against them, so keep this file in step with Zernio's when the rules API changes.
 * Three imports from the rest of Zernio are inlined below.
 */
import { z } from 'zod';

/** The attribution models Zernio accepts. */
const ATTRIBUTION_MODELS = ['last_click', 'first_touch', 'last_non_direct', 'linear', 'position_based', 'time_decay', 'w_shaped'] as const;
/** The kinds of campaign change Zernio tells apart. */
type CampaignChangeKind = 'budget' | 'bidding' | 'status' | 'goal';
/** The longest ad account id Zernio takes. */
const MAX_AD_ACCOUNT_ID_LENGTH = 64;

export const AD_RULE_LEVELS = ['campaign', 'adset', 'ad', 'keyword', 'search_term'] as const;
// Google Search keywords and search terms are read from their own daily history, not built from the synced ads.
const SEARCH_LEVELS = ['keyword', 'search_term'] as const;
// Summed daily reach counts a person once per day and per ad, so these two need the platform's de-duplicated reach.
export const REACH_METRICS = ['reach', 'frequency'] as const;
// Read from the object's synced budget, not from the metric sums.
export const BUDGET_METRICS = ['daily_budget', 'budget_used'] as const;
// Read from the ad account's calendar, the same for every object: their window is always `today`.
const CALENDAR_METRICS = ['day_of_month', 'working_day_of_month'] as const;
// Read live from Google per campaign, in percent: a share over a window is Google's own ratio, which daily rows cannot be summed into.
export const GOOGLE_CAMPAIGN_METRICS = [
  'search_impression_share',
  'search_budget_lost_impression_share',
  'search_rank_lost_impression_share',
] as const;
export const AD_RULE_METRICS = [
  'spend',
  'impressions',
  'clicks',
  'conversions',
  'ctr',
  'cpc',
  'cpm',
  'cpa',
  'roas',
  ...REACH_METRICS,
  ...BUDGET_METRICS,
  ...CALENDAR_METRICS,
  ...GOOGLE_CAMPAIGN_METRICS,
] as const;
export const AD_RULE_WINDOWS = ['today', 'yesterday', 'last_3d', 'last_7d', 'last_14d', 'last_30d', 'this_month', 'last_month'] as const;
// Read from the hourly campaign rows: they end at the latest hour the sync has settled, not at now.
export const AD_RULE_HOURLY_WINDOWS = ['last_complete_hour', 'last_3h', 'today_so_far'] as const;
// The hourly rows carry no conversions, and reach and frequency do not add up across hours. `budget_used` is against today's budget.
const AD_RULE_HOURLY_METRICS = ['spend', 'impressions', 'clicks', 'ctr', 'cpc', 'cpm', 'budget_used'] as const;
/**
 * `compareTo: "usual"` and `of: "usual"`: the median of the same window on the 4 previous weeks. For an hourly window, the same
 * hours on the 4 previous same weekdays; for a daily window of up to a week, the same days moved back 1 to 4 weeks.
 */
export const USUAL_BASELINE = 'usual';
/**
 * `compareTo: "usual_deviation"`: how far the window is from its usual, either way, in median absolute deviations of the same
 * previous weeks, at least 5% of their median. Unknown when those weeks all read 0, which leaves no spread to measure by.
 */
export const USUAL_DEVIATION = 'usual_deviation';
/** `compareTo: "campaign"`: the object's value over the window divided by its campaign's over the same window. */
export const CAMPAIGN_BASELINE = 'campaign';
// A daily window's usual moves it back a week at a time, so it must fit in a week and have ended (`today` is still running).
const MAX_USUAL_WINDOW_DAYS = 7;
// Prices of hourly windows may compare with days of the same hourly rows, which are kept 6 weeks: a price is the same unit over an
// hour as over a day, a count is not.
const HOURLY_PRICE_METRICS = ['ctr', 'cpc', 'cpm'] as const;
const MAX_HOURLY_COMPARE_DAYS_AGO = 35;
const MAX_DAYS_AGO = 90;
const CUSTOM_WINDOW = /^(\d{1,2})_to_(\d{1,2})_days_ago$/;

/** `8_to_2_days_ago`: the days from 8 days ago through 2 days ago, both included, in the ad account's timezone. */
export function customWindowDays(window: string): { from: number; to: number } | null {
  const match = CUSTOM_WINDOW.exec(window);
  if (!match) return null;
  const from = Number(match[1]);
  const to = Number(match[2]);
  return from >= to && from <= MAX_DAYS_AGO ? { from, to } : null;
}

const PRESET_DAYS_BACK: Record<string, { from: number; to: number }> = {
  today: { from: 0, to: 0 },
  yesterday: { from: 1, to: 1 },
  last_3d: { from: 3, to: 1 },
  last_7d: { from: 7, to: 1 },
  last_14d: { from: 14, to: 1 },
  last_30d: { from: 30, to: 1 },
};

/** The days a day-counted window covers, back from today (both included); null for the month windows and anything else. */
export function windowDaysBack(window: string): { from: number; to: number } | null {
  return PRESET_DAYS_BACK[window] ?? customWindowDays(window);
}

const customWindowSchema = z
  .string()
  .refine((window) => customWindowDays(window) !== null, {
    error: `A custom window is "<from>_to_<to>_days_ago", with from at least to and at most ${MAX_DAYS_AGO}`,
  })
  .transform((window) => window as CustomWindow);
type CustomWindow = `${number}_to_${number}_days_ago`;
export const AD_RULE_OPERATORS = ['>', '>=', '<', '<=', 'top', 'bottom'] as const;
// `top` and `bottom` rank the rule's objects by the metric: `value` is how many, highest first for `top`.
const RANK_OPERATORS = ['top', 'bottom'] as const;
export const MAX_RANK = 100;
const isRankCondition = (condition: { op: string }) => (RANK_OPERATORS as readonly string[]).includes(condition.op);

export const MAX_CONDITIONS = 10;
export const MAX_GROUP_DEPTH = 3;
const MAX_BUDGET_INCREASE_PERCENT = 100;
const MAX_BUDGET_DECREASE_PERCENT = 90;
const MAX_CHANGES_PER_DAY = 100;
const MAX_COOLDOWN_MINUTES = 30 * 24 * 60;

/** The customer's own results (uploaded or a formula over them), by metric key: campaign rules only. */
export const RESULT_METRIC_PREFIX = 'result:';
const resultMetricSchema = z
  .string()
  .regex(/^result:[a-z][a-z0-9_]{0,39}$/, { error: 'A result metric is "result:" followed by a metric key' })
  .transform((metric) => metric as `result:${string}`);

const windowSchema = z.union([z.enum(AD_RULE_WINDOWS), customWindowSchema]);

export const adRuleConditionSchema = z
  .object({
    metric: z.union([z.enum(AD_RULE_METRICS), resultMetricSchema]),
    window: z.union([windowSchema, z.enum(AD_RULE_HOURLY_WINDOWS)]),
    op: z.enum(AD_RULE_OPERATORS),
    value: z.number().min(0),
    /** With it, `value` is a ratio: the metric over `window` divided by the same metric over this window (per day for counts), by its usual value, or by its campaign's over `window`; with `usual_deviation`, a number of deviations. */
    compareTo: z
      .union([
        z.literal('previous_period'),
        z.literal(USUAL_BASELINE),
        z.literal(USUAL_DEVIATION),
        z.literal(CAMPAIGN_BASELINE),
        windowSchema,
      ])
      .optional(),
    /** `usual`: the condition reads the window's usual value instead of its current one, e.g. "usually at least 50 impressions in these hours". */
    of: z.literal(USUAL_BASELINE).optional(),
    /** With a `result:` metric: the attribution model stored sales and leads count under, last click when absent. Other metrics ignore it. */
    model: z.enum(ATTRIBUTION_MODELS).optional(),
  })
  .strict();

type AdRuleCondition = z.infer<typeof adRuleConditionSchema>;
type AdRuleConditionItem = AdRuleCondition | AdRuleConditionGroup;
export type AdRuleConditionGroup = { all: AdRuleConditionItem[] } | { any: AdRuleConditionItem[] };

const conditionItemSchema: z.ZodType<AdRuleConditionItem> = z.lazy(() => z.union([adRuleConditionSchema, conditionGroupSchema]));
const conditionGroupSchema: z.ZodType<AdRuleConditionGroup> = z.lazy(() =>
  z.union([
    z.object({ all: z.array(conditionItemSchema).min(1) }).strict(),
    z.object({ any: z.array(conditionItemSchema).min(1) }).strict(),
  ]),
);

export const isConditionGroup = (item: AdRuleConditionItem): item is AdRuleConditionGroup => 'all' in item || 'any' in item;
export const groupItems = (group: AdRuleConditionGroup): AdRuleConditionItem[] => ('all' in group ? group.all : group.any);

/** Every condition of the rule, depth first, in the order the evaluator reports them. */
function conditionLeaves(group: AdRuleConditionGroup): AdRuleCondition[] {
  return groupItems(group).flatMap((item) => (isConditionGroup(item) ? conditionLeaves(item) : [item]));
}

function groupDepth(group: AdRuleConditionGroup): number {
  return 1 + Math.max(0, ...groupItems(group).filter(isConditionGroup).map(groupDepth));
}

/** `all` (every condition holds) or `any` (one is enough), nested up to three levels. */
const validRank = (condition: AdRuleCondition) =>
  !isRankCondition(condition) ||
  (Number.isInteger(condition.value) && condition.value >= 1 && condition.value <= MAX_RANK && !condition.compareTo);
const validCalendar = (condition: AdRuleCondition) =>
  !isCalendarMetric(condition.metric) || (condition.window === 'today' && !condition.compareTo && !isRankCondition(condition));
const includes = (list: readonly string[], value: string) => list.includes(value);
export const comparesWithUsual = (compareTo: AdRuleCondition['compareTo']): compareTo is typeof USUAL_BASELINE | typeof USUAL_DEVIATION =>
  compareTo === USUAL_BASELINE || compareTo === USUAL_DEVIATION;
const readsUsual = (condition: AdRuleCondition) => condition.of === USUAL_BASELINE || comparesWithUsual(condition.compareTo);

function validHourly(condition: AdRuleCondition): boolean {
  if (!isHourlyWindow(condition.window)) return true;
  if (!includes(AD_RULE_HOURLY_METRICS, condition.metric) || isRankCondition(condition)) return false;
  if (!condition.compareTo || comparesWithUsual(condition.compareTo)) return true;
  if (condition.compareTo === CAMPAIGN_BASELINE) return false;
  const days = windowDaysBack(condition.compareTo);
  return includes(HOURLY_PRICE_METRICS, condition.metric) && days !== null && days.to >= 1 && days.from <= MAX_HOURLY_COMPARE_DAYS_AGO;
}

function validUsual(condition: AdRuleCondition): boolean {
  if (condition.of && condition.compareTo) return false;
  if (!readsUsual(condition)) return true;
  if (isRankCondition(condition)) return false;
  if (isHourlyWindow(condition.window)) return true;
  const days = windowDaysBack(condition.window);
  const { metric } = condition;
  return (
    days !== null &&
    days.to >= 1 &&
    days.from - days.to + 1 <= MAX_USUAL_WINDOW_DAYS &&
    !isReachMetric(metric) &&
    !includes(BUDGET_METRICS, metric) &&
    !isCalendarMetric(metric) &&
    !isGoogleCampaignMetric(metric)
  );
}

/** Whether the metric, window, operator and comparison go together, the per-condition checks the conditions schema runs. */
export const isValidConditionShape = (condition: AdRuleCondition) =>
  validRank(condition) && validCalendar(condition) && validHourly(condition) && validUsual(condition);

export const adRuleConditionsSchema = conditionGroupSchema
  .refine((group) => conditionLeaves(group).every(validRank), {
    error: `A top or bottom condition takes a whole number from 1 to ${MAX_RANK} and no compareTo`,
  })
  .refine((group) => conditionLeaves(group).every(validCalendar), {
    error: `${CALENDAR_METRICS.join(' and ')} take window "today", no compareTo, and no top or bottom`,
  })
  .refine((group) => conditionLeaves(group).every(validHourly), {
    error: `Hourly windows (${AD_RULE_HOURLY_WINDOWS.join(', ')}) take ${AD_RULE_HOURLY_METRICS.join(', ')} and no top or bottom; their compareTo is "${USUAL_BASELINE}" or "${USUAL_DEVIATION}", or for ${HOURLY_PRICE_METRICS.join(', ')} a window of whole days ending by yesterday and starting at most ${MAX_HOURLY_COMPARE_DAYS_AGO} days ago`,
  })
  .refine((group) => conditionLeaves(group).every(validUsual), {
    error: `"${USUAL_BASELINE}" (in compareTo or of) and "${USUAL_DEVIATION}" need an hourly window or a window of at most ${MAX_USUAL_WINDOW_DAYS} whole days ending by yesterday, no top or bottom, and no reach, frequency, budget, calendar or Google impression share metric; of and compareTo do not go together`,
  })
  .refine((group) => conditionLeaves(group).length <= MAX_CONDITIONS, { error: `A rule has at most ${MAX_CONDITIONS} conditions` })
  .refine((group) => groupDepth(group) <= MAX_GROUP_DEPTH, { error: `Condition groups nest at most ${MAX_GROUP_DEPTH} levels deep` });

export const MAX_CONFIRM_CHECKS = 5;

/**
 * Matches become alerts: an object acts and notifies only after `confirmChecks` matching checks in a row, its alert
 * stays open while it matches or `hold` holds, and turns critical when `critical` holds.
 */
export const adRuleLifecycleSchema = z
  .object({
    confirmChecks: z.number().int().min(1).max(MAX_CONFIRM_CHECKS).optional(),
    hold: adRuleConditionsSchema.optional(),
    critical: adRuleConditionsSchema.optional(),
  })
  .strict();

/** Every condition the rule reads: its own, then its lifecycle's hold and critical groups. */
export function ruleConditionLeaves({
  conditions,
  lifecycle,
}: {
  conditions: AdRuleConditionGroup;
  lifecycle?: AdRuleLifecycle | null;
}): AdRuleCondition[] {
  return [conditions, lifecycle?.hold, lifecycle?.critical].flatMap((group) => (group ? conditionLeaves(group) : []));
}

// Over the last 24 hours, across every run of the rule: a cap on how much a misjudged threshold can change.
const maxChangesPerDaySchema = z.number().int().min(1).max(MAX_CHANGES_PER_DAY).optional();
const MAX_CHANGES_PER_OBJECT = 100;
// Per object, over the engine's action history (400 days): how often one rule may change the same campaign, ad set or ad.
const maxChangesPerObjectSchema = z.number().int().min(1).max(MAX_CHANGES_PER_OBJECT).optional();

type AmountChangeFields = { amount?: number; direction?: 'increase' | 'decrease'; percent?: number; limit?: number };

/** Either a step (`direction`, `percent`, `limit`) or an exact `amount`, never both: budgets and bids alike. */
function refineAmountChange(noun: string) {
  return (action: AmountChangeFields, ctx: z.RefinementCtx) => {
    const step = action.direction !== undefined || action.percent !== undefined || action.limit !== undefined;
    if (action.amount !== undefined && step) {
      ctx.addIssue({ code: 'custom', message: 'Set either amount, or direction, percent and limit', path: ['amount'] });
    } else if (
      action.amount === undefined &&
      (action.direction === undefined || action.percent === undefined || action.limit === undefined)
    ) {
      ctx.addIssue({ code: 'custom', message: `A ${noun} change needs amount, or direction, percent and limit`, path: ['direction'] });
    } else if (action.direction === 'decrease' && (action.percent ?? 0) > MAX_BUDGET_DECREASE_PERCENT) {
      ctx.addIssue({ code: 'custom', message: `A ${noun} decrease is at most ${MAX_BUDGET_DECREASE_PERCENT} percent`, path: ['percent'] });
    }
  };
}

const amountChangeFields = {
  maxChangesPerDay: maxChangesPerDaySchema,
  maxChangesPerObject: maxChangesPerObjectSchema,
  direction: z.enum(['increase', 'decrease']).optional(),
  percent: z.number().int().min(1).max(MAX_BUDGET_INCREASE_PERCENT).optional(),
  limit: z.number().positive().optional(),
  amount: z.number().positive().optional(),
};

const adjustBudgetActionSchema = z
  .object({ type: z.literal('adjust_budget'), ...amountChangeFields })
  .superRefine(refineAmountChange('budget'));

/** A Meta ad set's bid cap or cost cap, in the ad account currency: an ad set without one is skipped. */
const adjustBidActionSchema = z.object({ type: z.literal('adjust_bid'), ...amountChangeFields }).superRefine(refineAmountChange('bid'));

export const AD_RULE_BID_TARGETS = ['cpa', 'roas'] as const;

/** A Google campaign's target CPA (ad account currency) or target ROAS (a ratio, 3 is 300%). */
const adjustTargetActionSchema = z
  .object({ type: z.literal('adjust_target'), target: z.enum(AD_RULE_BID_TARGETS), ...amountChangeFields })
  .superRefine(refineAmountChange('target'));

// Every objective sits on one side or the other of its metric: a lower cost is better, a higher return is better.
const LOWER_IS_BETTER: readonly string[] = ['cpa', 'cpc', 'cpm', 'frequency'];
const MAX_REALLOCATION_SIDE = 10;
const reallocationSideSchema = z.object({ count: z.number().int().min(1).max(MAX_REALLOCATION_SIDE) }).strict();

/**
 * Moves budget from the objects ranked worst by `metric` to those ranked best, among the objects the rule matched:
 * `percent` of each giver's daily budget, or `amount` in all, split evenly. The total stays the same.
 */
const reallocateBudgetActionSchema = z
  .object({
    type: z.literal('reallocate_budget'),
    maxChangesPerDay: maxChangesPerDaySchema,
    maxChangesPerObject: maxChangesPerObjectSchema,
    metric: z.union([
      z.enum(AD_RULE_METRICS).refine((metric) => !isCalendarMetric(metric) && !isGoogleCampaignMetric(metric), {
        error: `Budget moves rank by a metric, not by ${[...CALENDAR_METRICS, ...GOOGLE_CAMPAIGN_METRICS].join(', ')}`,
      }),
      resultMetricSchema,
    ]),
    window: windowSchema,
    /** Which end of the metric is best; defaults to lowest for cpa, cpc, cpm, frequency and cost-type results, highest otherwise. */
    best: z.enum(['highest', 'lowest']).optional(),
    from: reallocationSideSchema,
    to: reallocationSideSchema,
    percent: z.number().int().min(1).max(MAX_BUDGET_DECREASE_PERCENT).optional(),
    amount: z.number().positive().optional(),
    /** A giver's daily budget never goes below this. */
    minBudget: z.number().positive().optional(),
    /** A receiver's daily budget never goes above this. */
    maxBudget: z.number().positive().optional(),
  })
  .refine((action) => (action.percent === undefined) !== (action.amount === undefined), {
    error: 'Set either percent or amount',
    path: ['percent'],
  })
  .refine((action) => action.minBudget === undefined || action.maxBudget === undefined || action.minBudget <= action.maxBudget, {
    error: 'minBudget is at most maxBudget',
    path: ['minBudget'],
  });

/** `costResult`: the metric is a result that grows with spend (cost per sale, %CAC), known only from its definition. */
export function bestIsHighest({
  action,
  costResult,
}: {
  action: Pick<ReallocateBudgetAction, 'metric' | 'best'>;
  costResult: boolean;
}): boolean {
  if (action.best) return action.best === 'highest';
  return isResultMetric(action.metric) ? !costResult : !LOWER_IS_BETTER.includes(action.metric);
}

export const AD_RULE_FILTER_FIELDS = ['name', 'campaign_name', 'adset_name', 'goal'] as const;
export const AD_RULE_FILTER_OPERATORS = ['contains', 'not_contains', 'equals', 'not_equals', 'starts_with'] as const;
export const AD_RULE_ID_FILTER_FIELDS = ['campaign_id', 'adset_id', 'ad_id'] as const;
export const AD_RULE_ID_FILTER_OPERATORS = ['in', 'not_in'] as const;
export const AD_RULE_AGE_FILTER_OPERATORS = ['>=', '<'] as const;
export const MAX_FILTERS = 10;
const MAX_FILTER_IDS = 100;
// Platform object ids and Slack channel ids are far shorter; the bound only keeps a stored rule small.
const MAX_PLATFORM_ID_LENGTH = MAX_AD_ACCOUNT_ID_LENGTH;
const MAX_DAYS_LIVE = 3650;

const textFilterSchema = z
  .object({
    field: z.enum(AD_RULE_FILTER_FIELDS),
    op: z.enum(AD_RULE_FILTER_OPERATORS),
    value: z.string().trim().min(1).max(200),
  })
  .strict();

/** Picks or leaves out campaigns, ad sets or ads by their platform ids. */
const idFilterSchema = z
  .object({
    field: z.enum(AD_RULE_ID_FILTER_FIELDS),
    op: z.enum(AD_RULE_ID_FILTER_OPERATORS),
    values: z.array(z.string().trim().min(1).max(MAX_PLATFORM_ID_LENGTH)).min(1).max(MAX_FILTER_IDS),
  })
  .strict();

/** Days since the object's first ad was created on the platform, so new ads get time to learn before a rule judges them. */
const ageFilterSchema = z
  .object({
    field: z.literal('days_live'),
    op: z.enum(AD_RULE_AGE_FILTER_OPERATORS),
    value: z.number().int().min(0).max(MAX_DAYS_LIVE),
  })
  .strict();

export const AD_RULE_CHANGE_KINDS = ['budget', 'bidding', 'status', 'goal'] as const satisfies readonly CampaignChangeKind[];
// Google keeps 30 days of change history and is read from the start of the account's day 28 days back: a day more would
// reach past what a read made late in that day covers, and the filter would pass or drop a campaign by the hour of the check.
export const MAX_DAYS_SINCE_CHANGE = 27;

/**
 * Days since the campaign's budget, bidding, status or conversion goal last changed, on the campaign or (Meta) one of its ad sets. A campaign
 * with no such change in the history reads as changed longer ago than any value.
 */
const changeFilterSchema = z
  .object({
    field: z.literal('days_since_change'),
    change: z.enum(AD_RULE_CHANGE_KINDS),
    op: z.enum(AD_RULE_AGE_FILTER_OPERATORS),
    value: z.number().int().min(1).max(MAX_DAYS_SINCE_CHANGE),
  })
  .strict();

const AD_RULE_BUDGET_LEVELS = ['campaign', 'adset'] as const;

/** Where the budget sits: on the campaign (Meta CBO, every Google campaign) or on each ad set (ABO). */
const budgetLevelFilterSchema = z
  .object({
    field: z.literal('budget_level'),
    op: z.literal('equals'),
    value: z.enum(AD_RULE_BUDGET_LEVELS),
  })
  .strict();

export const AD_RULE_CHANNEL_TYPES = [
  'SEARCH',
  'DISPLAY',
  'SHOPPING',
  'HOTEL',
  'VIDEO',
  'MULTI_CHANNEL',
  'LOCAL',
  'SMART',
  'PERFORMANCE_MAX',
  'LOCAL_SERVICES',
  'TRAVEL',
  'DEMAND_GEN',
] as const;

/** The Google campaign type of the object's campaign. */
const channelTypeFilterSchema = z
  .object({
    field: z.literal('channel_type'),
    op: z.enum(AD_RULE_ID_FILTER_OPERATORS),
    values: z.array(z.enum(AD_RULE_CHANNEL_TYPES)).min(1).max(AD_RULE_CHANNEL_TYPES.length),
  })
  .strict();

export const AD_RULE_MATCH_TYPES = ['EXACT', 'PHRASE', 'BROAD'] as const;

/** The match type of a Google keyword, or of the keyword a search term matched. */
const matchTypeFilterSchema = z
  .object({
    field: z.literal('match_type'),
    op: z.enum(AD_RULE_ID_FILTER_OPERATORS),
    values: z.array(z.enum(AD_RULE_MATCH_TYPES)).min(1).max(AD_RULE_MATCH_TYPES.length),
  })
  .strict();

export const AD_RULE_SEARCH_TERM_STATUSES = ['ADDED', 'EXCLUDED', 'ADDED_EXCLUDED', 'NONE'] as const;

/** Google's status of a search term: added as a keyword, excluded as a negative, both, or neither. */
const searchTermStatusFilterSchema = z
  .object({
    field: z.literal('search_term_status'),
    op: z.enum(AD_RULE_ID_FILTER_OPERATORS),
    values: z.array(z.enum(AD_RULE_SEARCH_TERM_STATUSES)).min(1).max(AD_RULE_SEARCH_TERM_STATUSES.length),
  })
  .strict();

/** Whether a negative keyword of the account (ad group, campaign or a shared list on the campaign) now stops the keyword or search term. */
const blockedByNegativeFilterSchema = z
  .object({
    field: z.literal('blocked_by_negative'),
    op: z.literal('equals'),
    value: z.boolean(),
  })
  .strict();

/** Narrows the objects a rule checks: names (ignoring case), ids, age, recent changes, budget level, campaign type or search fields; all must hold. */
export const adRuleFiltersSchema = z
  .array(
    z.discriminatedUnion('field', [
      textFilterSchema,
      idFilterSchema,
      ageFilterSchema,
      changeFilterSchema,
      budgetLevelFilterSchema,
      channelTypeFilterSchema,
      matchTypeFilterSchema,
      searchTermStatusFilterSchema,
      blockedByNegativeFilterSchema,
    ]),
  )
  .max(MAX_FILTERS);

export const MAX_GROUPS = 20;
const MAX_GROUP_NAME_LENGTH = 60;

/**
 * Campaigns judged together: each group's numbers and results are summed and its rates computed on the totals, and a
 * matching group acts on each of its campaigns. A group with no filters holds every campaign the rule checks.
 */
export const adRuleGroupsSchema = z
  .array(
    z
      .object({
        name: z.string().trim().min(1).max(MAX_GROUP_NAME_LENGTH),
        filters: adRuleFiltersSchema,
      })
      .strict(),
  )
  .min(1)
  .max(MAX_GROUPS)
  .refine((groups) => new Set(groups.map(({ name }) => name.toLowerCase())).size === groups.length, {
    error: 'Each group needs its own name',
  });

const MAX_NAME_TAG_LENGTH = 50;

/** Tags an object by its name: `add` puts the text at the start (or the end), `remove` takes every copy of it out. */
const editNameActionSchema = z
  .object({
    type: z.literal('edit_name'),
    maxChangesPerDay: maxChangesPerDaySchema,
    maxChangesPerObject: maxChangesPerObjectSchema,
    add: z.string().trim().min(1).max(MAX_NAME_TAG_LENGTH).optional(),
    remove: z.string().trim().min(1).max(MAX_NAME_TAG_LENGTH).optional(),
    at: z.enum(['start', 'end']).optional(),
  })
  .refine((action) => (action.add === undefined) !== (action.remove === undefined), { error: 'Set either add or remove', path: ['add'] });

export const MAX_NOTIFY_DESTINATIONS = 5;
const accountIdSchema = z.string().regex(/^[0-9a-f]{24}$/, { error: 'Invalid accountId format' });

/** Where a notify action also sends its summary: a Slack channel of a connected Slack account, or an address from a connected Gmail or Outlook mailbox. */
const notifyDestinationSchema = z.union([
  z.object({ accountId: accountIdSchema, to: z.email() }).strict(),
  z.object({ accountId: accountIdSchema, channelId: z.string().min(1).max(MAX_PLATFORM_ID_LENGTH).optional() }).strict(),
]);

const adRuleActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('notify'), send: z.array(notifyDestinationSchema).min(1).max(MAX_NOTIFY_DESTINATIONS).optional() }),
  z.object({ type: z.literal('pause'), maxChangesPerDay: maxChangesPerDaySchema, maxChangesPerObject: maxChangesPerObjectSchema }),
  z.object({
    type: z.literal('activate'),
    maxChangesPerDay: maxChangesPerDaySchema,
    maxChangesPerObject: maxChangesPerObjectSchema,
    /** Also objects a person paused; without it only what a rule paused is turned back on. */
    includeManuallyPaused: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('duplicate'),
    maxChangesPerDay: maxChangesPerDaySchema,
    maxChangesPerObject: maxChangesPerObjectSchema,
    /** The copy starts paused unless `active`. */
    status: z.enum(['paused', 'active']).optional(),
    renameSuffix: z.string().min(1).max(50).optional(),
  }),
  adjustBudgetActionSchema,
  adjustBidActionSchema,
  adjustTargetActionSchema,
  reallocateBudgetActionSchema,
  editNameActionSchema,
]);

export const MUTATING_ACTION_TYPES = [
  'pause',
  'activate',
  'adjust_budget',
  'adjust_bid',
  'adjust_target',
  'reallocate_budget',
  'duplicate',
  'edit_name',
] as const;

export const adRuleActionsSchema = z
  .array(adRuleActionSchema)
  .min(1)
  .refine((actions) => new Set(actions.map(({ type }) => type)).size === actions.length, { error: 'Each action type can appear once' })
  .refine((actions) => actions.filter(({ type }) => type !== 'notify').length <= 1, {
    error: `A rule can take only one of ${MUTATING_ACTION_TYPES.join(', ')}`,
  });

export const adRuleCooldownMinutesSchema = z.number().int().min(0).max(MAX_COOLDOWN_MINUTES);

export const adRulePlatformCampaignIdsSchema = z.array(z.string().min(1).max(MAX_PLATFORM_ID_LENGTH)).min(1).max(100);

export const adRuleAdAccountIdSchema = z.string().min(1).max(MAX_AD_ACCOUNT_ID_LENGTH);

export type AdRuleLevel = (typeof AD_RULE_LEVELS)[number];
export type SearchLevel = (typeof SEARCH_LEVELS)[number];
/** The levels built from the synced ads: campaigns, ad sets and ads. */
export type AdObjectLevel = Exclude<AdRuleLevel, SearchLevel>;
export const isSearchLevel = (level: AdRuleLevel): level is SearchLevel => (SEARCH_LEVELS as readonly string[]).includes(level);

// What Google's keyword and search-term reports carry: no budget, reach, calendar, share or uploaded result of their own.
export const SEARCH_LEVEL_METRICS: readonly AdRuleMetric[] = [
  'spend',
  'impressions',
  'clicks',
  'conversions',
  'ctr',
  'cpc',
  'cpm',
  'cpa',
  'roas',
];

/** Google reports only search terms that showed, so a condition that zero impressions meets would never match the ones it is after. Keyword rules judge every enabled keyword. */
export const looksForUnseen = ({ metric, op }: { metric: string; op: string }) => metric === 'impressions' && (op === '<' || op === '<=');

// Keyword pauses go through the keyword endpoint; a search term has nothing of its own to change until add-negative ships.
export const SEARCH_LEVEL_ACTIONS: Record<SearchLevel, readonly AdRuleAction['type'][]> = {
  keyword: ['notify', 'pause'],
  search_term: ['notify'],
};

/** For the code that builds objects from the synced ads: keyword and search-term rules never reach it. */
export function adObjectLevelOf(level: AdRuleLevel): AdObjectLevel {
  if (isSearchLevel(level)) throw new Error(`A ${level} rule is not built from the synced ads`);
  return level;
}
export type AdRuleMetric = (typeof AD_RULE_METRICS)[number];
export type AdRuleConditionMetric = AdRuleMetric | `result:${string}`;
export const isResultMetric = (metric: string): metric is `result:${string}` => metric.startsWith(RESULT_METRIC_PREFIX);
export const isReachMetric = (metric: string) => (REACH_METRICS as readonly string[]).includes(metric);
export type CalendarMetric = (typeof CALENDAR_METRICS)[number];
export type GoogleCampaignMetric = (typeof GOOGLE_CAMPAIGN_METRICS)[number];
export const isGoogleCampaignMetric = (metric: string): metric is GoogleCampaignMetric =>
  (GOOGLE_CAMPAIGN_METRICS as readonly string[]).includes(metric);
export const isCalendarMetric = (metric: string): metric is CalendarMetric => (CALENDAR_METRICS as readonly string[]).includes(metric);
export type AdRuleWindowPreset = (typeof AD_RULE_WINDOWS)[number];
export type AdRuleWindow = AdRuleWindowPreset | CustomWindow;
export const isWindowPreset = (window: string): window is AdRuleWindowPreset => (AD_RULE_WINDOWS as readonly string[]).includes(window);
export type AdRuleHourlyWindow = (typeof AD_RULE_HOURLY_WINDOWS)[number];
export type AdRuleHourlyMetric = (typeof AD_RULE_HOURLY_METRICS)[number];
export const isHourlyWindow = (window: string): window is AdRuleHourlyWindow =>
  (AD_RULE_HOURLY_WINDOWS as readonly string[]).includes(window);
export type AdRuleConditionWindow = AdRuleWindow | AdRuleHourlyWindow;
/** A condition read from whole days of the stored ad metrics: any window but an hourly one. */
export type DailyAdRuleCondition = AdRuleCondition & { window: AdRuleWindow };
export const isDailyCondition = (condition: AdRuleCondition): condition is DailyAdRuleCondition => !isHourlyWindow(condition.window);
export type AdRuleConditions = AdRuleConditionGroup;
export type AdRuleFilter = z.infer<typeof adRuleFiltersSchema>[number];
export type AdRuleFilterField = AdRuleFilter['field'];
export type AdRuleGroup = z.infer<typeof adRuleGroupsSchema>[number];
export type AdRuleNameFilter = z.infer<typeof textFilterSchema>;
export type AdRuleChangeFilter = z.infer<typeof changeFilterSchema>;
export type AdRuleChannelTypeFilter = z.infer<typeof channelTypeFilterSchema>;
export type AdRuleMatchTypeFilter = z.infer<typeof matchTypeFilterSchema>;
export type AdRuleSearchTermStatusFilter = z.infer<typeof searchTermStatusFilterSchema>;
export type AdRuleMatchType = (typeof AD_RULE_MATCH_TYPES)[number];
export type AdRuleSearchTermStatus = (typeof AD_RULE_SEARCH_TERM_STATUSES)[number];
export type AdRuleBudgetLevel = (typeof AD_RULE_BUDGET_LEVELS)[number];

const FILTER_FIELDS_BY_LEVEL: Record<AdRuleLevel, AdRuleFilterField[]> = {
  campaign: ['name', 'campaign_id', 'goal', 'days_live', 'days_since_change', 'budget_level', 'channel_type'],
  adset: ['name', 'campaign_name', 'campaign_id', 'adset_id', 'goal', 'days_live', 'budget_level', 'channel_type'],
  ad: ['name', 'campaign_name', 'adset_name', 'campaign_id', 'adset_id', 'ad_id', 'goal', 'days_live', 'budget_level', 'channel_type'],
  keyword: ['name', 'campaign_name', 'adset_name', 'campaign_id', 'adset_id', 'match_type', 'blocked_by_negative'],
  search_term: [
    'name',
    'campaign_name',
    'adset_name',
    'campaign_id',
    'adset_id',
    'match_type',
    'search_term_status',
    'blocked_by_negative',
  ],
};

/** A filter can read the object's own name, id and age, and the names and ids of the campaign and ad set above it. */
export const filterFieldsFor = (level: AdRuleLevel): AdRuleFilterField[] => FILTER_FIELDS_BY_LEVEL[level];
export type AdRuleLifecycle = z.infer<typeof adRuleLifecycleSchema>;
export type { AdRuleCondition };
export type AdRuleAction = z.infer<typeof adRuleActionSchema>;
export type AdjustBudgetAction = z.infer<typeof adjustBudgetActionSchema>;
export type AdjustBidAction = z.infer<typeof adjustBidActionSchema>;
export type AdjustTargetAction = z.infer<typeof adjustTargetActionSchema>;
export type AdRuleBidTarget = (typeof AD_RULE_BID_TARGETS)[number];
export type ReallocateBudgetAction = z.infer<typeof reallocateBudgetActionSchema>;
export type AmountChange = AmountChangeFields;
export type DuplicateAction = Extract<z.infer<typeof adRuleActionSchema>, { type: 'duplicate' }>;
export type EditNameAction = z.infer<typeof editNameActionSchema>;
export type MutatingAdRuleAction = Exclude<AdRuleAction, { type: 'notify' }>;
export type NotifyDestination = z.infer<typeof notifyDestinationSchema>;
