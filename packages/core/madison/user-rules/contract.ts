import { z } from 'zod';
import type { MadisonPlatform } from '../config';
import type { RuleDiagram } from './rule-diagram';

export { customWindowDays } from '../../ad-rules/schemas';

/** What the Rules page and its routes share. Client-safe: it must not reach the database or a key. */

/** The comparisons of a value. */
export const RULE_COMPARISONS = ['>', '>=', '<', '<='] as const;
/** `top` and `bottom` rank the objects against each other by the metric: the value is how many, from 1 to `MAX_RANK`. */
const RULE_RANKS = ['top', 'bottom'] as const;
export const RULE_OPERATORS = [...RULE_COMPARISONS, ...RULE_RANKS] as const;
export type RuleOperator = (typeof RULE_OPERATORS)[number];
export const isRankOperator = (op: string) => (RULE_RANKS as readonly string[]).includes(op);
export const MAX_RANK = 100;
export const RULE_NAME_MAX = 200;
/** Zernio's limits: conditions in all, at every level, and levels of groups, the rule's own list counting as the first. */
export const MAX_CONDITIONS = 10;
export const MAX_GROUP_DEPTH = 3;
const MAX_CONFIRM_CHECKS = 5;
const MAX_VALUE = 1_000_000_000;

/**
 * Zernio's `compareTo`: the value is then a multiple of what the metric is compared to (1.6 is 160% of the usual), or, for
 * `usual_deviation`, a number of usual deviations. A condition can also compare with a window of days (`last_7d`, `14_to_8_days_ago`).
 */
export const RULE_COMPARED_TO = ['usual', 'usual_deviation', 'previous_period', 'campaign'] as const;
export type RuleComparedTo = (typeof RULE_COMPARED_TO)[number];

/** `14_to_8_days_ago`: the days from 14 days ago to 8 days ago, both counted. `customWindowDays` (ad-rules) reads one. */
export const customWindow = ({ from, to }: { from: number; to: number }) => `${from}_to_${to}_days_ago`;
const WINDOW_NAME = /^[a-z0-9_]{1,40}$/;

/** `of: "usual"`: the condition reads the usual value of the metric over its window, not the value now. */
export const ruleConditionSchema = z.strictObject({
  metric: z.string().min(1).max(60),
  window: z.string().regex(WINDOW_NAME),
  op: z.enum(RULE_OPERATORS),
  value: z.number().min(0).max(MAX_VALUE),
  compareTo: z.union([z.enum(RULE_COMPARED_TO), z.string().regex(WINDOW_NAME)]).optional(),
  of: z.literal('usual').optional(),
});
export type RuleCondition = z.infer<typeof ruleConditionSchema>;
export type RuleMatch = 'all' | 'any';

/** A group of conditions inside the rule's list or inside another group, with its own `all` or `any`. Items keep their order. */
export interface ConditionGroupOf<Leaf> {
  match: RuleMatch;
  conditions: Array<Leaf | ConditionGroupOf<Leaf>>;
}
export type RuleConditionGroup = ConditionGroupOf<RuleCondition>;
export type RuleConditionItem = RuleCondition | RuleConditionGroup;
export const isConditionGroup = <Leaf extends object>(item: Leaf | ConditionGroupOf<Leaf>): item is ConditionGroupOf<Leaf> =>
  'match' in item && 'conditions' in item;

const ruleConditionItemSchema: z.ZodType<RuleConditionItem> = z.lazy(() => z.union([ruleConditionSchema, ruleConditionGroupSchema]));
const ruleConditionGroupSchema: z.ZodType<RuleConditionGroup> = z.lazy(() =>
  z.strictObject({ match: z.enum(['all', 'any']), conditions: z.array(ruleConditionItemSchema).min(1).max(MAX_CONDITIONS) }),
);

type Items<Leaf> = ReadonlyArray<Leaf | ConditionGroupOf<Leaf>>;
/** Every condition of a list, groups and all, in order. */
export const conditionLeaves = <Leaf extends object>(items: Items<Leaf>): Leaf[] =>
  items.flatMap((item) => (isConditionGroup(item) ? conditionLeaves(item.conditions) : [item]));
/** The levels of a list: 1 for a list without groups. */
const conditionDepth = <Leaf extends object>(items: Items<Leaf>): number =>
  1 + Math.max(0, ...items.map((item) => (isConditionGroup(item) ? conditionDepth(item.conditions) : 0)));

const DURATION = /^\d{1,5}[mhd]$/;
const MINUTES: Record<string, number> = { m: 1, h: 60, d: 24 * 60 };
/** `6h` -> 360. */
export const minutesOf = (duration: string) => Number(duration.slice(0, -1)) * MINUTES[duration.slice(-1)];

const DAY_MINUTES = 24 * 60;
/**
 * Zernio's limit of changes a day counts the objects that changed in 24 hours, and lets an object that it counted change again. With a
 * wait of at least a day an object changes once in that time, so the limit is a limit of changes.
 */
const waitsADay = (cooldown: string) => minutesOf(cooldown) >= DAY_MINUTES;
/** A request counts in that limit for 24 hours, and Zernio does not count again at the approval: approved later, it is one change too many. */
export const approvedWithinADay = (wait: string) => minutesOf(wait) <= DAY_MINUTES;

export const MAX_RAISE_PERCENT = 100;
export const MAX_LOWER_PERCENT = 90;
export const MAX_CHANGES_PER_DAY = 100;

const amount = z.number().positive().max(MAX_VALUE);
// The limit is required: a change by a percentage repeats, and this is the amount it never goes past.
const byPercent = { direction: z.enum(['increase', 'decrease']), percent: z.number().int().min(1).max(MAX_RAISE_PERCENT), limit: amount };
const target = z.enum(['cpa', 'roas']);

/** The changes of Zernio's catalogue that the page offers. Every other one stays in Zernio. */
const changeStepSchema = z
  .discriminatedUnion('type', [
    z.strictObject({ type: z.literal('ads.pause') }),
    z.strictObject({ type: z.literal('ads.activate') }),
    z.strictObject({ type: z.literal('ads.change_budget'), ...byPercent }),
    z.strictObject({ type: z.literal('ads.set_budget'), amount }),
    z.strictObject({ type: z.literal('ads.change_target'), target, ...byPercent }),
    z.strictObject({ type: z.literal('ads.set_target'), target, amount }),
    z.strictObject({ type: z.literal('ads.change_bid'), ...byPercent }),
    z.strictObject({ type: z.literal('ads.set_bid'), amount }),
  ])
  .refine((step) => !('direction' in step) || step.direction === 'increase' || step.percent <= MAX_LOWER_PERCENT, {
    path: ['percent'],
    error: `A decrease is at most ${MAX_LOWER_PERCENT} percent`,
  });
export type ChangeStep = z.infer<typeof changeStepSchema>;
export const CHANGE_TYPES = [
  'ads.pause',
  'ads.activate',
  'ads.change_budget',
  'ads.set_budget',
  'ads.change_target',
  'ads.set_target',
  'ads.change_bid',
  'ads.set_bid',
] as const satisfies readonly ChangeStep['type'][];

/** What a rule does to the ads, and its limits. None of the limits has a default here: a save without one is refused. */
export const ruleChangeSchema = z.strictObject({
  step: changeStepSchema,
  /** `ask`: a person approves each change. `automatic`: nobody does. */
  approval: z.enum(['ask', 'automatic']),
  /** How long the rule leaves an object alone after it changed it. */
  cooldown: z.string().regex(DURATION).refine(waitsADay, 'Wait at least 1 day before the same one changes again'),
  maxChangesPerDay: z.number().int().min(1).max(MAX_CHANGES_PER_DAY),
  /** Changes of one object over the rule's whole history (Zernio keeps 400 days of it), not a day; absent for no such limit. */
  maxChangesPerObject: z.number().int().min(1).max(MAX_CHANGES_PER_DAY).optional(),
});
export type RuleChange = z.infer<typeof ruleChangeSchema>;

/** In place of a reason of Zernio or of the ad platform that is no plain sentence. */
export const NO_PLAIN_REASON = 'Zernio gave no reason that Madison can show.';

/** Zernio does not replay a rule on these levels, so nobody could see what it would have changed. Here such a rule only alerts. */
export const ALERT_ONLY_LEVELS: ReadonlySet<string> = new Set(['keyword', 'search_term']);

/** Zernio's text filters: the form offers only these. The catalogue says which fields each level has. */
export const RULE_FILTER_OPS = ['contains', 'not_contains', 'equals', 'not_equals', 'starts_with'] as const;
/** The text fields of Zernio's catalogue. Other filters (ids, budget level, match types) take other operators: those rules stay in Zernio. */
export const RULE_FILTER_FIELDS = ['name', 'campaign_name', 'adset_name', 'goal'] as const;
export const MAX_FILTERS = 10;
export const ruleFilterSchema = z.strictObject({
  field: z.enum(RULE_FILTER_FIELDS),
  op: z.enum(RULE_FILTER_OPS),
  value: z.string().trim().min(1).max(200),
});
export type RuleFilter = z.infer<typeof ruleFilterSchema>;

/** The text filter of a campaign's name, on a level: a campaign has its own name, the others the name of their campaign. */
const campaignNameField = (level: string) => (level === 'campaign' ? 'name' : 'campaign_name');

export const RULE_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
/** Zernio's `times`: on these days, at this hour of the ad account's time zone. The form holds one; more are edited in Zernio. */
export const ruleTimeSchema = z.strictObject({
  days: z.array(z.enum(RULE_DAYS)).min(1).max(7),
  at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
});
export type RuleTime = z.infer<typeof ruleTimeSchema>;

const MAX_SCOPE_IDS = 100;
const scopeIds = z.array(z.string().trim().min(1).max(64)).max(MAX_SCOPE_IDS);
/**
 * Which objects the rule judges, by the platform's own ids: only these campaigns, not these campaigns, only these ad sets, only these
 * ads. Empty lists mean all. The form picks them by name; Zernio writes them as `campaignIds` and as `in` and `not_in` filters.
 */
const ruleScopeSchema = z.strictObject({
  campaignIds: scopeIds,
  excludedCampaignIds: scopeIds,
  adSetIds: scopeIds,
  adIds: scopeIds,
});
export type RuleScope = z.infer<typeof ruleScopeSchema>;
export const NO_SCOPE: RuleScope = { campaignIds: [], excludedCampaignIds: [], adSetIds: [], adIds: [] };

/** The ad objects that the form can pick by name: `GET /api/rules/scope`. */
export const scopeQuerySchema = z.strictObject({
  customerId: z.string().min(1).max(64),
  level: z.enum(['campaign', 'adSet', 'ad']),
});

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Zernio's `quietHours`: no checks between these two times of the ad account's time zone. From 22:00 to 06:00 spans midnight. */
export const ruleQuietHoursSchema = z
  .strictObject({ from: z.string().regex(CLOCK), to: z.string().regex(CLOCK) })
  .refine(({ from, to }) => from !== to, { path: ['to'], error: 'Quiet hours need two different times' });
export type RuleQuietHours = z.infer<typeof ruleQuietHoursSchema>;

/** A rule as the form writes it. It has no steps: the server writes them, from `change`. */
const ruleDraftFields = {
  customerId: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(RULE_NAME_MAX),
  level: z.string().min(1).max(20),
  /** The time between two checks; null when the rule checks at set times (`times`). */
  every: z.string().regex(DURATION).nullable(),
  times: z
    .array(ruleTimeSchema)
    .max(1)
    .default(() => []),
  /** Only these objects, by id. */
  scope: ruleScopeSchema.default(() => ({ ...NO_SCOPE })),
  /** No checks between these times; null for none. */
  quietHours: ruleQuietHoursSchema.nullable().default(null),
  /** Only the objects that pass every filter; none for all of them. */
  filters: z
    .array(ruleFilterSchema)
    .max(MAX_FILTERS)
    .default(() => []),
  /** How the top level of `conditions` joins: every one, or one is enough. Each group has its own. */
  match: z.enum(['all', 'any']),
  conditions: z
    .array(ruleConditionItemSchema)
    .min(1)
    .max(MAX_CONDITIONS)
    .refine((items) => conditionLeaves(items).length <= MAX_CONDITIONS, `A rule has at most ${MAX_CONDITIONS} conditions`)
    .refine((items) => conditionDepth(items) <= MAX_GROUP_DEPTH, `Groups of conditions nest at most ${MAX_GROUP_DEPTH} levels deep`),
  /** Checks in a row that must match before the alert opens. */
  confirmChecks: z.number().int().min(1).max(MAX_CONFIRM_CHECKS),
  /** Null for a monitoring rule, which only sends alerts. */
  change: ruleChangeSchema.nullable().default(null),
};
export const ruleDraftSchema = z
  .strictObject(ruleDraftFields)
  .refine(({ every, times }) => (every === null) === (times.length === 1), {
    path: ['every'],
    error: 'Check every so often, or at set times',
  })
  // At set times, Zernio checks that the wait covers the time between two checks.
  .refine(({ change, every }) => !change || every === null || minutesOf(change.cooldown) >= minutesOf(every), {
    path: ['change', 'cooldown'],
    error: 'The wait must be at least as long as the time between two checks',
  })
  // An ad set or an ad is picked at its own level or below it: a rule on campaigns has no ad sets to keep.
  .refine(({ level, scope }) => scope.adSetIds.length === 0 || level === 'adset' || level === 'ad', {
    path: ['scope'],
    error: 'Ad sets can be chosen for a rule on ad sets or on ads',
  })
  .refine(({ level, scope }) => scope.adIds.length === 0 || level === 'ad', {
    path: ['scope'],
    error: 'Ads can be chosen for a rule on ads',
  })
  .refine(({ change, level }) => !change || !ALERT_ONLY_LEVELS.has(level), {
    path: ['change'],
    error: 'A rule on keywords or search terms only sends alerts here',
  });
export type RuleDraft = z.infer<typeof ruleDraftSchema>;

const proposalSchema = z
  .object({
    ...ruleDraftFields,
    why: z.string().trim().min(1).max(400),
    level: z.enum(['campaign', 'adset', 'ad', 'keyword', 'search_term']),
    every: z.string().regex(DURATION),
    /** propose_rule's one filter (packages/chat-tools/src/rule-proposal.ts): the name of the campaign contains it. */
    campaignName: z.string().trim().max(200).default(''),
    match: ruleDraftFields.match.default('all'),
    // propose_rule writes one flat list of comparisons: no groups and no ranks.
    conditions: z
      .array(ruleConditionSchema.extend({ op: z.enum(RULE_COMPARISONS) }))
      .min(1)
      .max(MAX_CONDITIONS),
    confirmChecks: ruleDraftFields.confirmChecks.default(1),
    change: ruleChangeSchema.omit({ approval: true }).nullish(),
  })
  .omit({ times: true, filters: true, scope: true, quietHours: true });

/**
 * What Madison's `propose_rule` call holds, as a draft for the form; null when the form cannot open it. The service checks the same
 * input (packages/chat-tools/src/rule-proposal.ts): change both. The input has no say in who approves: the draft always asks first.
 */
export function proposedRule(input: Record<string, unknown>): { why: string; draft: RuleDraft } | null {
  const proposal = proposalSchema.safeParse(input);
  if (!proposal.success) return null;
  const { why, change, campaignName, ...fields } = proposal.data;
  const filters = campaignName ? [{ field: campaignNameField(fields.level), op: 'contains', value: campaignName }] : [];
  const draft = ruleDraftSchema.safeParse({ ...fields, times: [], filters, change: change ? { ...change, approval: 'ask' } : null });
  return draft.success ? { why, draft: draft.data } : null;
}

const SAME_RULE_FIELDS = [
  'level',
  'filters',
  'field',
  'match',
  'conditions',
  'metric',
  'window',
  'op',
  'value',
  'compareTo',
  'of',
  'change',
  'step',
  'type',
  'direction',
  'percent',
  'limit',
  'target',
  'amount',
];
/** With one condition, "all" and "any" are the same rule. */
const watches = (draft: RuleDraft) =>
  JSON.stringify({ ...draft, match: draft.conditions.length > 1 ? draft.match : 'all' }, SAME_RULE_FIELDS);

/** The rule that is probably an earlier save of this draft: one of the same ad account with its name, or that watches the same and does the same. */
export const earlierCopy = ({ draft, rules }: { draft: RuleDraft; rules: readonly UserRule[] }): UserRule | null =>
  rules.find(
    (rule) =>
      rule.customerId === draft.customerId && (rule.name === draft.name || (rule.draft !== null && watches(rule.draft) === watches(draft))),
  ) ?? null;

/** The second confirmation of "Change ads automatically": without it the server refuses the save. */
const automaticConfirmed = { automaticConfirmed: z.literal(true).optional() };
const confirmed = (input: { draft: RuleDraft; automaticConfirmed?: true }) =>
  input.draft.change?.approval !== 'automatic' || input.automaticConfirmed === true;
const NOT_CONFIRMED = { path: ['draft', 'change', 'approval'], error: 'Confirm that this rule may change ads without asking' };

/** `requestId` is one opening of the form: a second send of the same rule makes no second rule. */
export const createRuleSchema = z
  .strictObject({ requestId: z.uuid(), active: z.boolean(), draft: ruleDraftSchema, ...automaticConfirmed })
  .refine(confirmed, NOT_CONFIRMED)
  .refine(({ active, draft }) => !active || !draft.change, {
    path: ['active'],
    error: 'A rule that changes ads is saved paused. Turn it on after you look at what it would change',
  });
/** `version` is the one the form was opened with: a newer save in Zernio is refused, not overwritten. */
export const updateRuleSchema = z
  .strictObject({ version: z.string().min(1).max(60), draft: ruleDraftSchema, ...automaticConfirmed })
  .refine(confirmed, NOT_CONFIRMED);
/** `version` is the one the person looked at before turning on a rule that changes ads. Without it such a rule stays off. */
export const ruleStatusSchema = z.strictObject({
  customerId: z.string().min(1).max(64),
  active: z.boolean(),
  version: z.string().min(1).max(60).optional(),
});

/** Madison's switch for a person's rule: whether Madison reads its alerts. Only Madison's database changes, never the rule in Zernio. */
export const ruleFollowSchema = z.strictObject({
  customerId: z.string().min(1).max(64),
  follows: z.boolean(),
});

/** The switch as it is now, and how many of the rule's open findings closed (only when it was switched off). */
export interface RuleFollowOutcome {
  ruleId: string;
  customerId: string;
  follows: boolean;
  closed: number;
}

export interface UserRule {
  id: string;
  version: string;
  customerId: string;
  platform: MadisonPlatform;
  name: string;
  active: boolean;
  level: string;
  /** True when its only step is an alert. */
  monitoring: boolean;
  /** For a rule that can change ads: whether a person approves each change. Null for a monitoring rule. */
  approval: RuleChange['approval'] | null;
  /** Who can approve its changes, by email. */
  approvers: string[];
  /** What the form shows of the rule; null when the rule holds something the form cannot show, so an edit would lose it. */
  draft: RuleDraft | null;
  /** When `draft` is null: what the rule has that the form cannot hold, such as `campaign groups`. */
  notInForm?: string;
  /** The whole rule as Zernio has it, for the diagram: every rule has one, also one that the form cannot show. */
  diagram: RuleDiagram;
  /** Where a person edits the rule in Zernio. */
  editUrl: string;
  lastCheckAt: string | null;
  /** True for a rule that Madison made for its own checks. The page opens it like any rule. */
  madison?: true;
  /**
   * In the list of people's rules: whether Madison follows the rule ("Madison follows this rule", on unless a person switched it off).
   * Madison reads no alert of a rule it does not follow. Absent on Madison's own rules and on the rule a write answers with.
   */
  follows?: boolean;
}

/** What Zernio's catalogue lets a rule of one platform hold. `changes` is empty for a level whose rules only alert here. */
export interface RuleOptions {
  every: string[];
  /** The text filters' operators, from the catalogue. */
  filterOps: Array<RuleFilter['op']>;
  /** `compareTo`: what a condition of the level can be compared to. */
  levels: Array<{
    level: string;
    metrics: string[];
    windows: string[];
    changes: ChangeStep['type'][];
    filterFields: Array<RuleFilter['field']>;
    compareTo: RuleComparedTo[];
    /** The operators of a condition: ranks are not offered on keywords and search terms. */
    operators: RuleOperator[];
    /** True when a condition can read days a person writes (`14_to_8_days_ago`). */
    customWindows: boolean;
    /** True when a condition can compare with another window of days. */
    compareWindows: boolean;
  }>;
}

/** What a person sees before they turn on a rule that changes ads. `rule.version` is the rule it is about. */
export interface RuleReview {
  rule: UserRule;
  now: { evaluated: number; matched: number; names: string[] };
  past: {
    from: string;
    to: string;
    currency: string | null;
    total: number;
    /** Changes that the replay could not work out, for example without a stored budget. The rule itself can still make them. */
    unknown: number;
    /** True when the rule has a condition that the replay never matches. Then no changes in the replay says nothing about the rule. */
    blind: boolean;
    /** The last ones, newest first. */
    changes: Array<{ date: string; name: string; type: string; from: number | null; to: number | null }>;
    /** What the replay cannot know, in Zernio's words. */
    notes: string[];
  };
}

/** The rules that were paused by the one switch, and the ones that can still be on, by name. `unsure`: why
 * there can be more of them; null when all are off but `failed`. */
export interface StoppedRules {
  stopped: string[];
  failed: string[];
  unsure: string | null;
}

/**
 * The rules that are on in Zernio on the workspace's ad accounts, and how many of them change ads without asking. `complete`: whether
 * Madison could read them all.
 */
export interface RulesOn {
  on: number;
  automatic: number;
  complete: boolean;
}

/** The rules Madison's key sees on one of its ad accounts through another connection. The sweeps read none of them. */
export interface RulesElsewhere {
  customerId: string;
  platform: MadisonPlatform;
  count: number;
}

/**
 * An ad account with no check of Madison's that the page knows. `finding`: Madison has not found its own rules there yet, or makes them
 * now, so the `rules` that Zernio has on it are in no list of the page: each can be a person's or Madison's. `asks`: one of them asks
 * before it changes ads, so a change can wait for approval. `none`: Madison never made a rule there. `failed`: the last try to make
 * its rules failed or stopped, and none is on its way; `problem` says why, for a person.
 */
export interface UncheckedAccount {
  platform: MadisonPlatform;
  state: 'finding' | 'none';
  rules: number;
  asks: boolean;
  failed?: { problem: string | null };
}

export interface UserRulesPage {
  items: UserRule[];
  /** Madison's own rules on the same accounts. They open like any other. */
  own: UserRule[];
  /** Only the accounts that have such rules. */
  elsewhere: RulesElsewhere[];
  /** The ad accounts where Madison has no check yet. Empty when each has one. */
  unchecked: UncheckedAccount[];
  /** False when the Zernio key may not change rules, or when Zernio did not say: the page only reads. */
  canWrite: boolean;
  /** False only when Zernio said that the key may not change rules. A pause stays possible while Zernio does not say. */
  canPause: boolean;
  /** Why the page only reads, in words; null when it can write. */
  readOnlyBecause: string | null;
  /** The ad accounts that Zernio does not show any more, in words: the rules that are on there go on. It is in `readOnlyBecause` too. */
  notReached: string | null;
  /** Which rules are missing from the lists, in words; null when none is. */
  notShown: string | null;
  /** Where a person makes a new rule: Zernio's rule builder. */
  newRuleUrl: string;
}

/** An ad account the form can make a rule on, with its choices. */
export interface RuleAccount {
  customerId: string;
  platform: MadisonPlatform;
  options: RuleOptions;
}
export interface RuleAccounts {
  accounts: RuleAccount[];
}

const ZERNIO_ID = /^[0-9a-f]{24}$/;
/** `requestId` is one click: a click sent twice makes one job in Zernio, and a new click after a failed job makes a new one. */
export const approvalDecisionSchema = z.strictObject({
  customerId: z.string().min(1).max(64),
  decision: z.enum(['approve', 'reject']),
  requestId: z.uuid(),
  /** `RuleApproval.version`. An approval without it is refused. */
  version: z.string().max(100).optional(),
});
/** Where the server finds the change again. It reads the change itself, so the page cannot name another ad account. */
export const undoChangeSchema = z.strictObject({ ruleId: z.string().regex(ZERNIO_ID), createdAt: z.iso.datetime() });

/** A value before and after: an amount of money, a plain number, or a name. Both null for a change without a value, such as a pause. */
export interface ChangedValue {
  from: number | string | null;
  to: number | string | null;
  money: boolean;
}

/** A value that a change sets next to its main one, under the name that Zernio gives it. */
export type OtherValue = ChangedValue & { name: string };

/** Changes that a rule holds until an approver decides. */
export interface RuleApproval {
  id: string;
  ruleId: string;
  ruleName: string;
  customerId: string;
  platform: MadisonPlatform;
  approvers: string[];
  /** True when the signed-in person is an approver and Madison's key can send the decision. */
  canDecide: boolean;
  /** True when Zernio sent this request to the signed-in person, and the rule still names them. With `canDecide` false, that person decides with the link in the email. */
  emailed: boolean;
  expiresAt: string;
  /** Which changes the person sees: an approval counts for these only. */
  version: string;
  changes: Array<ChangedValue & { id: string; name: string; type: string; others: OtherValue[] }>;
}
/** `unread`: the rules whose requests are not all in `items`, by name. `complete` is false when Zernio did not give all rules. */
export interface RuleApprovals {
  items: RuleApproval[];
  unread: string[];
  /** False when a request can wait on a rule that is not in `unread` by name. */
  complete: boolean;
}

/** What became of each change of a decision. `done` is false while Zernio still works on it, or does not say: then nothing is known. */
export interface ApprovalOutcome {
  done: boolean;
  results: Array<{ name: string; status: string; reason: string | null }>;
}

/** One change that a rule made, tried or left out. */
export interface RuleLogEntry extends ChangedValue {
  id: string;
  ruleId: string;
  ruleName: string;
  customerId: string;
  platform: MadisonPlatform;
  name: string;
  type: string;
  status: string;
  reason: string | null;
  currency: string | null;
  /** When the rule checked. Zernio does not say when a person approved the change, or when it was made. */
  createdAt: string;
  canUndo: boolean;
}
export interface RuleLog {
  items: RuleLogEntry[];
  nextCursor: string | null;
}
/** `unknown`: the ad platform gave no clear answer, so a person must look there. */
export interface UndoOutcome {
  status: 'applied' | 'skipped' | 'unknown';
  reason: string | null;
}

/**
 * A starter rule that Madison suggests on one ad account, with limits from the account's own numbers (rule-suggestions.ts). Only a
 * person's accept saves it, turned on, the same way as the form. `why` is one line: the numbers and the period behind the limits.
 */
export interface RuleSuggestion {
  /** `<customerId>:<key>`. */
  id: string;
  key: string;
  customerId: string;
  platform: MadisonPlatform;
  name: string;
  why: string;
  draft: RuleDraft;
}
/** An ad account of the suggestions, with its name as Zernio lists it; null when Zernio does not say (the page shows the id). */
export interface SuggestionAccount {
  customerId: string;
  platform: MadisonPlatform;
  name: string | null;
}
export interface RuleSuggestions {
  items: RuleSuggestion[];
  /** The accounts of `items`, in the order of the settings: the page groups the suggestions by them. */
  accounts: SuggestionAccount[];
  /** False when the Zernio key may not make rules: then nothing can be accepted, and `readOnlyBecause` says why. */
  canWrite: boolean;
  readOnlyBecause: string | null;
}

/** A click on a suggestion. An accept sent twice, even at once, makes one rule: the server keys it by the suggestion and the account's rules. */
export const ruleSuggestionDecisionSchema = z.strictObject({
  customerId: z.string().min(1).max(64),
  key: z.string().regex(/^[a-z0-9-]{1,60}$/),
  decision: z.enum(['accept', 'deny']),
  requestId: z.uuid(),
});

/** The longest sentence that `POST /api/rules/draft` takes; madison-agentd has the same cap. */
export const RULE_WORDS_MAX = 500;
/** A rule in a person's own words, on one of the ad accounts. */
export const ruleFromWordsSchema = z.strictObject({
  customerId: z.string().min(1).max(64),
  text: z.string().trim().min(1, 'Write the rule in a few words').max(RULE_WORDS_MAX, `At most ${RULE_WORDS_MAX} characters`),
});
/**
 * What Madison made of the words: a draft for the form with the reason in one or two sentences, or one line that says why there is
 * none. Nothing is saved: only the form saves it.
 */
export type RuleFromWords = { draft: RuleDraft; why: string; problem: null } | { draft: null; why: null; problem: string };
