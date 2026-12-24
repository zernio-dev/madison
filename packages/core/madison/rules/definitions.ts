import { isHourlyWindow } from '../../ad-rules/schemas';
import { RULE_CHECK_KIND, type MadisonConfig, type MadisonPlatform, type RuleCheckKey } from '../config';

type Leaf = { metric: string; window: string; op: '>' | '>=' | '<' | '<='; value: number; compareTo?: string; of?: 'usual' };
type ConditionItem = Leaf | ConditionGroup;
type ConditionGroup = { all: ConditionItem[] } | { any: ConditionItem[] };

type ChangeFilter = { field: 'days_since_change'; change: 'goal' | 'budget'; op: '>=' | '<'; value: number };
type ChannelTypeFilter = { field: 'channel_type'; op: 'in' | 'not_in'; values: readonly string[] };
type SearchTermStatusFilter = { field: 'search_term_status'; op: 'not_in'; values: readonly string[] };
type BlockedByNegativeFilter = { field: 'blocked_by_negative'; op: 'equals'; value: boolean };
type RuleFilter = ChangeFilter | ChannelTypeFilter | SearchTermStatusFilter | BlockedByNegativeFilter;
type RuleLevel = 'campaign' | 'keyword' | 'search_term';

interface RuleLogic {
  /** `campaign` when absent. */
  level?: RuleLevel;
  conditions: ConditionGroup;
  hold?: ConditionGroup;
  critical?: ConditionGroup;
  filters?: RuleFilter[];
  /** Matching checks in a row before the alert opens; one when absent. */
  confirmChecks?: number;
  /** Tells a check's other rules apart (`RULE_TITLES` names each); their alerts are the same check's findings. */
  variant?: string;
}

/** The body `POST /v1/ads/rules` takes, alert-only: the rule's one action notifies, so it never changes the account. */
export interface MadisonRuleDefinition {
  checkKey: RuleCheckKey;
  variant: string | null;
  body: {
    name: string;
    accountId: string;
    adAccountId: string;
    level: RuleLevel;
    filters?: RuleFilter[];
    conditions: ConditionGroup;
    lifecycle: { confirmChecks?: number; hold?: ConditionGroup; critical?: ConditionGroup };
    actions: [{ type: 'notify' }];
    schedule: { times: [{ days: typeof EVERY_DAY; at: string }] } | { everyMinutes: typeof HOUR_MINUTES };
    cooldownMinutes: number;
    enabled: true;
  };
}

const EVERY_DAY = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const HOUR_MINUTES = 60;
const RULE_NAME_PREFIX = 'Madison: ';

const daysAgo = ({ from, to }: { from: number; to: number }) => `${from}_to_${to}_days_ago`;

const PLATFORM_LABEL: Record<MadisonPlatform, string> = { google: 'Google', meta: 'Meta' };

export const STATUS_CHECK = 'status-flip';
const CAMPAIGN_CPC = 'campaign';

const SPEND_PACE = 'spend-pace';
const PACE_ONLY_TITLE = 'Spending faster than usual';

// A rule keeps its number on both networks (Google's own checks come last, so Meta's run 1 to 10 without gaps). A new title only
// renames the rule, which the sync finds by its id. Keep the old one in `EARLIER_TITLES`: the adoption by name needs it.
const RULE_TITLES: Record<string, readonly [number, string]> = {
  'zero-delivery': [1, 'No impressions for 3 hours or all of yesterday'],
  [SPEND_PACE]: [2, `${PACE_ONLY_TITLE} or twice its daily budget`],
  'spend-pace (under)': [3, 'Spending slower than usual'],
  'spend-pace (budget change)': [4, 'Twice its daily budget within 3 days of a budget change'],
  'spend-pace (budget settling)': [14, 'Overspending 3 to 27 days after a budget change'],
  'cpc-blowout': [5, 'Cost per click spiked in the last hour'],
  'cpc-drift': [6, 'Cost per click up yesterday'],
  'cpc-drift (goal watch)': [7, 'Cost per click up after a goal change'],
  'conversion-health': [8, 'Clicks but no conversions'],
  frequency: [9, 'Ads shown too often to the same people'],
  [STATUS_CHECK]: [10, 'Campaign status changed'],
  'budget-limited': [12, 'Losing impressions to budget'],
  'budget-limited (rank)': [13, 'Losing impressions to ad rank'],
  'keyword-waste': [15, 'Keywords spending without conversions'],
  'search-term-waste': [16, 'Search terms spending without conversions'],
  'term-cpc-outlier': [17, 'Search terms paying far more per click than their campaign'],
  'negative-conflict': [18, 'Keywords blocked by our own negatives'],
};

const EARLIER_TITLES: Record<string, readonly string[]> = {
  'zero-delivery': ['No impressions in the last 3 hours'],
  [SPEND_PACE]: ['Spending faster than usual or past its budget'],
  'spend-pace (budget change)': ['Spending past its budget after a budget change'],
  'spend-pace (budget settling)': ['Spending faster than usual and past its daily budget, weeks after a budget change'],
  [STATUS_CHECK]: ['Records campaign status changes'],
};

/** How Madison's database names the check a rule stands for: `cpc-drift`, or `cpc-drift (goal watch)` for a variant. */
export const checkOf = ({ checkKey, variant }: { checkKey: string; variant?: string | null }) =>
  `${checkKey}${variant ? ` (${variant})` : ''}`;

function titleOf({ config, check }: { config: MadisonConfig; check: string }): readonly [number, string] {
  const title = RULE_TITLES[check];
  if (!title) throw new Error(`Madison has no rule title for ${check}`);
  // An account whose campaigns carry no budget has no budget leaf in the rule.
  return check === SPEND_PACE && config.checks[SPEND_PACE].budgetMultiple === null ? [title[0], PACE_ONLY_TITLE] : title;
}

// A Google and a Meta ad account can sit on one profile: the network in the name tells their rules apart in the rules list.
const numberedName = ({ config, number, title }: { config: MadisonConfig; number: number; title: string }) =>
  `${number} - (${PLATFORM_LABEL[config.platform]}) ${title}`;

function madisonNameOf({ config, check }: { config: MadisonConfig; check: string }): string {
  const [number, title] = titleOf({ config, check });
  return numberedName({ config, number, title });
}

/** What the rule says, to start a finding's title after the campaign's name: `cost per click up yesterday`. */
export function ruleSaysOf({
  config,
  checkKey,
  variant,
}: {
  config: MadisonConfig;
  checkKey: RuleCheckKey;
  variant?: string | null;
}): string {
  const [, title] = titleOf({ config, check: checkOf({ checkKey, variant }) });
  return title.charAt(0).toLowerCase() + title.slice(1);
}

/** The names a rule had before. Only `checkOfRuleName` reads them, once per account, when it adopts the rules by name. */
function previousNamesOf({ config, check }: { config: MadisonConfig; check: string }): string[] {
  const [number] = titleOf({ config, check });
  return [
    `${RULE_NAME_PREFIX}${PLATFORM_LABEL[config.platform]} ${check}`,
    ...(EARLIER_TITLES[check] ?? []).map((title) => numberedName({ config, number, title })),
  ];
}

/** @lintignore Read by apps/scheduler/, which knip does not scan. */
export const statusAutomationNameOf = (config: MadisonConfig) => madisonNameOf({ config, check: STATUS_CHECK });

/**
 * The check whose rule on this account has, or had, exactly this name; null for any other name. Only for the one adoption by name
 * (services/read-own-rules.ts): a person can give a rule of their own the same name, so nothing else may read a name.
 */
export function checkOfRuleName({ name, config }: { name: string; config: MadisonConfig }): string | null {
  return (
    Object.keys(RULE_TITLES).find(
      (check) => name === madisonNameOf({ config, check }) || previousNamesOf({ config, check }).includes(name),
    ) ?? null
  );
}

/** @lintignore Read by apps/scheduler/, which knip does not scan. */
export const CAMPAIGN_STATUS_EVENT = 'campaign.status_changed';

/**
 * An event automation with no steps: it only records each status change of the account's campaigns, which the hourly sweep reads.
 */
export function statusAutomationOf(config: MadisonConfig) {
  return {
    name: statusAutomationNameOf(config),
    status: 'active' as const,
    trigger: {
      type: CAMPAIGN_STATUS_EVENT,
      profileId: config.profileId,
      accountIds: [config.socialAccountId],
      filter: { field: 'adAccountId', op: 'equals', value: config.customerId },
    },
    steps: [],
  };
}

/** The check, and which of its rules, that the account's definitions still have under this stored check; null for a check they dropped. */
export function ruleOfCheck({
  check,
  config,
}: {
  check: string;
  config: MadisonConfig;
}): Pick<MadisonRuleDefinition, 'checkKey' | 'variant'> | null {
  const definition = madisonRules(config).find((candidate) => checkOf(candidate) === check);
  return definition ? { checkKey: definition.checkKey, variant: definition.variant } : null;
}

/** How many rules an account's check is made of: all of them must have run before the check's findings are current. */
export function rulesPerCheck(config: MadisonConfig): Map<RuleCheckKey, number> {
  const counts = new Map<RuleCheckKey, number>();
  for (const { checkKey } of madisonRules(config)) counts.set(checkKey, (counts.get(checkKey) ?? 0) + 1);
  return counts;
}

const changedWithin = ({ change, days, op }: Pick<ChangeFilter, 'change' | 'op'> & { days: number }): ChangeFilter[] => [
  { field: 'days_since_change', change, op, value: days },
];
const goalChangedWithin = ({ config, op }: { config: MadisonConfig; op: ChangeFilter['op'] }) =>
  changedWithin({ change: 'goal', days: config.goalChangeWatchDays, op });

/**
 * Yesterday's cost per click against the days before it, judged only on a day that spent enough to be more than noise. A campaign
 * whose conversion goals changed in the watch days has its own rule that opens at `hold`: Smart Bidding chases a new goal at any price.
 */
function cpcDrift(config: MadisonConfig): RuleLogic[] {
  const { open, critical, hold, minSpend, lowClicks, lowClickMinSpend, baselineDays, minBaselineClicks } = config.checks['cpc-drift'];
  const baseline = daysAgo({ from: baselineDays + 1, to: 2 });
  const above = (ratio: number): ConditionGroup => ({
    all: [
      { metric: 'cpc', window: 'yesterday', op: '>=', value: ratio, compareTo: baseline },
      { metric: 'clicks', window: baseline, op: '>=', value: minBaselineClicks },
      { metric: 'spend', window: 'yesterday', op: '>=', value: minSpend },
      {
        any: [
          { metric: 'clicks', window: 'yesterday', op: '>=', value: lowClicks },
          { metric: 'spend', window: 'yesterday', op: '>=', value: lowClickMinSpend },
        ],
      },
    ],
  });
  return [
    { conditions: above(open), hold: above(hold), critical: above(critical), filters: goalChangedWithin({ config, op: '>=' }) },
    {
      conditions: above(hold),
      hold: above(hold),
      critical: above(critical),
      filters: goalChangedWithin({ config, op: '<' }),
      variant: 'goal watch',
    },
  ];
}

/** The final days conversion-health needs at zero conversions, newest first. */
export function zeroDayWindows(config: MadisonConfig): string[] {
  const lag = config.conversionLagDays;
  return Array.from({ length: config.checks['conversion-health'].zeroDays }, (_, i) => daysAgo({ from: lag + i, to: lag + i }));
}

/** Clicks but no conversions on the final days, on a campaign whose scored weekday usually converts. */
function conversionHealth(config: MadisonConfig): RuleLogic {
  const [scored, ...rest] = zeroDayWindows(config);
  return {
    conditions: {
      all: [
        ...[scored, ...rest].flatMap((window): Leaf[] => [
          { metric: 'conversions', window, op: '<=', value: 0 },
          { metric: 'clicks', window, op: '>=', value: config.floors.clicks },
        ]),
        { metric: 'conversions', window: scored, of: 'usual', op: '>=', value: config.floors.conversions },
      ],
    },
  };
}

// On Meta every campaign, from de-duplicated reach; on Google the channel types the config names, from Google's own frequency.
function frequency(config: MadisonConfig): RuleLogic {
  const { channelTypes } = config.checks.frequency;
  return {
    ...(channelTypes && { filters: [{ field: 'channel_type', op: 'in', values: channelTypes }] }),
    conditions: {
      all: [
        { metric: 'frequency', window: 'last_7d', op: '>', value: config.checks.frequency.max },
        { metric: 'impressions', window: 'last_7d', op: '>=', value: config.floors.impressions },
      ],
    },
  };
}

/** The last seven final days, the week Madison scores. */
export function budgetLimitedWindow(config: MadisonConfig): string {
  const lag = config.conversionLagDays;
  return daysAgo({ from: lag + config.checks['budget-limited'].days - 1, to: lag });
}

export const BUDGET_LIMITED_RANK = 'rank';

type ShareKey = 'budget' | 'rank';
const LOST_SHARE: Record<ShareKey, string> = { budget: 'search_budget_lost_impression_share', rank: 'search_rank_lost_impression_share' };

/**
 * Search impression share lost to budget over the final week, held in the band under the open share, and lost to rank in its own rule.
 * The shares are fractions in the config and percents in the rule. A match carries the other shares and the week's spend as readings.
 */
function budgetLimited(config: MadisonConfig): RuleLogic[] {
  const { open, hold, rankLostShare } = config.checks['budget-limited'];
  const window = budgetLimitedWindow(config);
  const lost = ({ judged, share }: { judged: ShareKey; share: number }): ConditionGroup => ({
    all: [
      { metric: LOST_SHARE[judged], window, op: '>=', value: share * 100 },
      { metric: 'impressions', window, op: '>=', value: config.floors.weekImpressions },
    ],
  });
  return [
    { conditions: lost({ judged: 'budget', share: open }), hold: lost({ judged: 'budget', share: hold }) },
    { conditions: lost({ judged: 'rank', share: rankLostShare }), variant: BUDGET_LIMITED_RANK },
  ];
}

export const ZERO_DELIVERY_WINDOW = 'last_3h';
export const ZERO_DELIVERY_HOURS = 3;
export const ZERO_DELIVERY_DAY_WINDOW = 'yesterday';

/**
 * No impressions in the last 3 complete hours where the same hours on previous weeks usually served enough to notice, or none in
 * the whole of yesterday where that weekday usually serves a day's worth, and still none today: a campaign dead since before today.
 */
function zeroDelivery(config: MadisonConfig): RuleLogic {
  const { minExpectedImpressions, minExpectedDayImpressions } = config.checks['zero-delivery'];
  const silent = ({ window, usual }: { window: string; usual: number }): Leaf[] => [
    { metric: 'impressions', window, op: '<=', value: 0 },
    { metric: 'impressions', window, of: 'usual', op: '>=', value: usual },
  ];
  return {
    conditions: {
      any: [
        { all: silent({ window: ZERO_DELIVERY_WINDOW, usual: minExpectedImpressions }) },
        {
          all: [
            ...silent({ window: ZERO_DELIVERY_DAY_WINDOW, usual: minExpectedDayImpressions }),
            { metric: 'impressions', window: 'today_so_far', op: '<=', value: 0 },
          ],
        },
      ],
    },
  };
}

export const CPC_BLOWOUT_WINDOW = 'last_complete_hour';
const cpcBlowoutBaseline = (config: MadisonConfig) => daysAgo({ from: config.checks['cpc-blowout'].baselineDays, to: 1 });

/**
 * The last complete hour at `ratio` times the usual cost per click, or spent past the same floors without one click: a cpc needs
 * a click, so that hour has no ratio to judge. Campaigns of `excludedChannelTypes` are left out: they pay for views, not clicks.
 * The clicks leaf also records the hour's clicks for the finding.
 */
function cpcBlowout(config: MadisonConfig): RuleLogic {
  const { ratio, minHourSpend, minHourBudgetShare, minBaselineClicks, excludedChannelTypes } = config.checks['cpc-blowout'];
  const window = CPC_BLOWOUT_WINDOW;
  const baseline = cpcBlowoutBaseline(config);
  const conditions: ConditionGroup = {
    all: [
      {
        any: [
          { metric: 'cpc', window, op: '>=', value: ratio, compareTo: baseline },
          { metric: 'clicks', window, op: '<=', value: 0 },
        ],
      },
      { metric: 'spend', window, op: '>=', value: minHourSpend },
      ...(minHourBudgetShare === null ? [] : [{ metric: 'budget_used', window, op: '>=', value: minHourBudgetShare * 100 } satisfies Leaf]),
      { metric: 'clicks', window: baseline, op: '>=', value: minBaselineClicks },
    ],
  };
  return {
    conditions,
    critical: conditions,
    ...(excludedChannelTypes && { filters: [{ field: 'channel_type', op: 'not_in', values: excludedChannelTypes }] }),
  };
}

export const SPEND_PACE_WINDOW = 'today_so_far';
const SPEND_PACE_BUDGET_CHANGE = 'budget change';
const SPEND_PACE_BUDGET_SETTLING = 'budget settling';
export const SPEND_PACE_UNDER = 'under';

/**
 * Today's spend through the last settled hour against the same hours on previous weeks, and twice the daily budget. A pace counts
 * only past `madMultiplier` deviations of those weeks and where they usually spend `minExpectedSpend` and `minExpectedBudgetShare`
 * of the budget; spending slower also needs those hours to usually serve the impressions floor. A campaign whose budget just changed
 * has no usual pace, so its own rule judges the daily budget alone. Under-pace has its own rule: both directions in one go past the
 * rules' 10 conditions. The clicks leaf always holds: it only records the reading for the finding. An account whose campaigns
 * carry no budget (null `budgetMultiple` and `minExpectedBudgetShare`) gets no budget leaf and no budget-change rule.
 */
function spendPace(config: MadisonConfig): RuleLogic[] {
  const {
    open,
    hold,
    criticalHigh,
    budgetMultiple,
    minExpectedSpend,
    minExpectedBudgetShare,
    madMultiplier,
    budgetChangeQuietDays,
    budgetChangeSettleDays,
    confirm,
  } = config.checks['spend-pace'];
  const window = SPEND_PACE_WINDOW;
  const overBudget: ConditionGroup | null =
    budgetMultiple === null
      ? null
      : {
          all: [
            { metric: 'budget_used', window: 'today', op: '>=', value: budgetMultiple * 100 },
            { metric: 'daily_budget', window: 'today', op: '>', value: 0 },
          ],
        };
  const paced = (op: Leaf['op'], ratio: number, floors: Leaf[] = []): ConditionGroup => ({
    all: [
      { metric: 'spend', window, op, value: ratio, compareTo: 'usual' },
      { metric: 'spend', window, compareTo: 'usual_deviation', op: '>=', value: madMultiplier },
      { metric: 'spend', window, of: 'usual', op: '>=', value: minExpectedSpend },
      ...(minExpectedBudgetShare === null
        ? []
        : [{ metric: 'budget_used', window, of: 'usual', op: '>=', value: minExpectedBudgetShare * 100 } satisfies Leaf]),
      ...floors,
    ],
  });
  const faster = (ratio: number, floors: Leaf[] = []): ConditionGroup =>
    overBudget ? { any: [overBudget, paced('>=', ratio, floors)] } : paced('>=', ratio);
  // The usual is the 4 previous same weekdays, so it sits on the old budget for weeks after a change: a campaign spending its new budget is not off pace.
  const dayBudgetSpent: Leaf[] = [{ metric: 'budget_used', window: 'today', op: '>=', value: 100 }];
  const changedBudget = (op: ChangeFilter['op'], days: number) => changedWithin({ change: 'budget', days, op });
  const slower = (ratio: number) =>
    paced('<=', ratio, [{ metric: 'impressions', window, of: 'usual', op: '>=', value: config.floors.impressions }]);
  const quiet = changedWithin({ change: 'budget', days: budgetChangeQuietDays, op: '>=' });
  // A pace is confirmed on a second hour: one hour off its usual is noise, and with no cooldown it would alert again each time.
  const confirmed = confirm ? { confirmChecks: 2 } : {};
  return [
    {
      conditions: faster(open.high),
      hold: faster(hold.high),
      critical: faster(criticalHigh),
      filters: overBudget ? changedBudget('>=', budgetChangeSettleDays) : quiet,
      ...confirmed,
    },
    { conditions: slower(open.low), hold: slower(hold.low), filters: quiet, variant: SPEND_PACE_UNDER, ...confirmed },
    ...(overBudget
      ? [
          {
            conditions: overBudget,
            critical: overBudget,
            filters: changedBudget('<', budgetChangeQuietDays),
            variant: SPEND_PACE_BUDGET_CHANGE,
          },
          {
            conditions: faster(open.high, dayBudgetSpent),
            hold: faster(hold.high, dayBudgetSpent),
            critical: faster(criticalHigh, dayBudgetSpent),
            filters: [...quiet, ...changedBudget('<', budgetChangeSettleDays)],
            variant: SPEND_PACE_BUDGET_SETTLING,
            ...confirmed,
          },
        ]
      : []),
  ];
}

/** The final days the weekly keyword audit reads: the search-term days, ending where Google has counted the conversions. */
export function searchTermWasteWindow(config: MadisonConfig): string {
  const lag = config.conversionLagDays;
  return daysAgo({ from: lag + config.checks['search-term-waste'].days - 1, to: lag });
}

const spentWithoutConverting = ({ window, minSpend }: { window: string; minSpend: number }): ConditionGroup => ({
  all: [
    { metric: 'spend', window, op: '>=', value: minSpend },
    { metric: 'conversions', window, op: '<=', value: 0 },
  ],
});

function keywordWaste(config: MadisonConfig): RuleLogic {
  return {
    level: 'keyword',
    conditions: spentWithoutConverting({ window: searchTermWasteWindow(config), minSpend: config.checks['keyword-waste'].minSpend }),
  };
}

/** Only the terms that still match: a negative or an exclusion already stops the waste. */
function searchTermWaste(config: MadisonConfig): RuleLogic {
  return {
    level: 'search_term',
    filters: [
      { field: 'search_term_status', op: 'not_in', values: ['EXCLUDED', 'ADDED_EXCLUDED'] },
      { field: 'blocked_by_negative', op: 'equals', value: false },
    ],
    conditions: spentWithoutConverting({ window: searchTermWasteWindow(config), minSpend: config.checks['search-term-waste'].spendFloor }),
  };
}

/** Every serving keyword a negative of the account stops, traffic or not; the leaves always hold and only record the readings for the finding. */
function negativeConflict(config: MadisonConfig): RuleLogic {
  const window = searchTermWasteWindow(config);
  return {
    level: 'keyword',
    filters: [{ field: 'blocked_by_negative', op: 'equals', value: true }],
    conditions: {
      all: [
        { metric: 'spend', window, op: '>=', value: 0 },
        { metric: 'conversions', window, op: '>=', value: 0 },
      ],
    },
  };
}

/** The last days through yesterday: a click's cost is final the next day, and the check judges no conversions. */
export const termCpcOutlierWindow = (config: MadisonConfig) => daysAgo({ from: config.checks['term-cpc-outlier'].days, to: 1 });

/** The conversions leaf always holds: it only records the reading for the finding. */
function termCpcOutlier(config: MadisonConfig): RuleLogic {
  const { minSpend, minCpc, ratioToCampaignCpc } = config.checks['term-cpc-outlier'];
  const window = termCpcOutlierWindow(config);
  return {
    level: 'search_term',
    conditions: {
      all: [
        { metric: 'spend', window, op: '>=', value: minSpend },
        { metric: 'cpc', window, op: '>=', value: minCpc },
        { metric: 'cpc', window, op: '>=', value: ratioToCampaignCpc, compareTo: CAMPAIGN_CPC },
        { metric: 'conversions', window, op: '>=', value: 0 },
      ],
    },
  };
}

const RULE_LOGIC: Record<RuleCheckKey, (config: MadisonConfig) => RuleLogic | RuleLogic[]> = {
  'cpc-drift': cpcDrift,
  'conversion-health': conversionHealth,
  frequency,
  'zero-delivery': zeroDelivery,
  'cpc-blowout': cpcBlowout,
  'spend-pace': spendPace,
  'budget-limited': budgetLimited,
  'keyword-waste': keywordWaste,
  'search-term-waste': searchTermWaste,
  'term-cpc-outlier': termCpcOutlier,
  'negative-conflict': negativeConflict,
};

// A weekly rule runs every day too: its keyword and search-term history fills a day at a time, and a week's worth of days missing
// from it is more than one run loads, so a rule run once a week would fail every week.
const scheduleOf = ({ checkKey, config }: { checkKey: RuleCheckKey; config: MadisonConfig }): MadisonRuleDefinition['body']['schedule'] =>
  RULE_CHECK_KIND[checkKey] === 'hourly' ? { everyMinutes: HOUR_MINUTES } : { times: [{ days: EVERY_DAY, at: config.rulesRunAt }] };

function definitionOf({
  checkKey,
  logic,
  config,
}: {
  checkKey: RuleCheckKey;
  logic: RuleLogic;
  config: MadisonConfig;
}): MadisonRuleDefinition {
  const { level = 'campaign', conditions, hold, critical, filters, confirmChecks, variant } = logic;
  return {
    checkKey,
    variant: variant ?? null,
    body: {
      name: madisonNameOf({ config, check: checkOf({ checkKey, variant }) }),
      accountId: config.socialAccountId,
      adAccountId: config.customerId,
      level,
      ...(filters && { filters }),
      conditions,
      // Sent even when empty: the engine raises alerts only on a rule with a lifecycle, and the sweep reads nothing else.
      lifecycle: { ...(confirmChecks && { confirmChecks }), ...(hold && { hold }), ...(critical && { critical }) },
      actions: [{ type: 'notify' }],
      schedule: scheduleOf({ checkKey, config }),
      // None: an open alert already notifies once, and a cooldown keeps a campaign whose problem came back from alerting until it ends.
      cooldownMinutes: 0,
      enabled: true,
    },
  };
}

/**
 * Whether Madison makes the rule of a check where there is none. It makes no new `cpc-blowout` rule (the late ones:
 * setup/spike-rule.ts). An older one that is there stays: it is read, and it follows the settings of the ad account.
 */
export const makesNow = (checkKey: RuleCheckKey): boolean => checkKey !== 'cpc-blowout';

/** The ad rules an account's `ruleChecks` name, one or two per check, on its own ad account. */
export function madisonRules(config: MadisonConfig): MadisonRuleDefinition[] {
  return config.ruleChecks.flatMap((checkKey) =>
    [RULE_LOGIC[checkKey](config)].flat().map((logic) => definitionOf({ checkKey, logic, config })),
  );
}

/** Whether a rule reads an hourly window anywhere. Zernio keeps hourly numbers for some ad accounts only, and refuses such a rule on the others. */
export function readsHourlyWindow({ conditions, lifecycle }: Pick<MadisonRuleDefinition['body'], 'conditions' | 'lifecycle'>): boolean {
  const reads = (value: unknown): boolean =>
    value !== null &&
    typeof value === 'object' &&
    Object.entries(value).some(([key, item]) => (key === 'window' && typeof item === 'string' && isHourlyWindow(item)) || reads(item));
  return reads([conditions, lifecycle]);
}

interface AutomationsPage<Automation> {
  automations: Automation[];
  nextCursor: string | null;
}

/** Every automation of `GET /api/v1/automations?accountId=`; `readPage` fetches the page after `cursor` (null for the first). */
export async function readEveryAutomation<Automation>(
  readPage: (cursor: string | null) => Promise<AutomationsPage<Automation>>,
): Promise<Automation[]> {
  const every: Automation[] = [];
  let cursor: string | null = null;
  do {
    const { automations, nextCursor } = await readPage(cursor);
    every.push(...automations);
    cursor = nextCursor;
  } while (cursor);
  return every;
}

const RULES_PAGE_SIZE = 100;

/**
 * Every rule of `GET /api/v1/ads/rules` for an ad account, a page of 100 at a time; `readPage` fetches the page that starts at `skip`.
 */
export async function readEveryRule<Rule>(readPage: (page: { limit: number; skip: number }) => Promise<Rule[]>): Promise<Rule[]> {
  const rules: Rule[] = [];
  for (;;) {
    const page = await readPage({ limit: RULES_PAGE_SIZE, skip: rules.length });
    rules.push(...page);
    if (page.length < RULES_PAGE_SIZE) return rules;
  }
}
