import type { FormViewErrors } from '@/components/ui/form-view-types';
import { isValidConditionShape, type AdRuleCondition } from '@madison/core/ad-rules/schemas';
import {
  type ChangeStep,
  type ConditionGroupOf,
  conditionLeaves,
  customWindowDays,
  isConditionGroup,
  isRankOperator,
  MAX_RANK,
  RULE_COMPARED_TO,
  RULE_DAYS,
  NO_SCOPE,
  type RuleAccount,
  type RuleChange,
  type RuleComparedTo,
  type RuleCondition,
  type RuleConditionItem,
  type RuleDraft,
  type RuleFilter,
  type RuleMatch,
  type RuleOptions,
  type RuleTime,
  type UserRule,
} from '@madison/core/madison/user-rules/contract';
import { COMPARISONS as COMPARISON_WORDS, comparedToLabel, filterFieldLabel, levelLabel, metricLabel, windowLabel } from './rule-words';

/** A condition while a person types: its value can be empty. */
export type ConditionValues = Omit<RuleCondition, 'value'> & { value: number | null };
/** A group while a person types: it can be empty, and an empty group is left out at the save, as Zernio's builder does. */
export type ConditionGroupValues = ConditionGroupOf<ConditionValues>;
export type ConditionItemValues = ConditionValues | ConditionGroupValues;
/** What the rule does when the conditions are true: only an alert, or one change of Zernio's. */
export const ALERT_ONLY = 'alert';
export type RuleAction = typeof ALERT_ONLY | ChangeStep['type'];

/** A filter while a person types: an empty one is left out at the save. */
export type FilterValues = RuleFilter;
/** The `every` of a rule that checks at set times. */
export const AT_TIMES = 'times';

export interface RuleForm
  extends
    Omit<RuleDraft, 'conditions' | 'confirmChecks' | 'change' | 'every' | 'times' | 'filters'>,
    Pick<RuleChange, 'approval' | 'cooldown'> {
  /** The person's own words, from which Madison writes the rule. They are never saved. */
  words: string;
  /** A duration, or `AT_TIMES`. */
  every: string;
  /** The set time, when `every` is `AT_TIMES`. */
  days: RuleTime['days'];
  at: string;
  filters: FilterValues[];
  conditions: ConditionItemValues[];
  confirmChecks: number | null;
  active: boolean;
  action: RuleAction;
  direction: 'increase' | 'decrease';
  target: 'cpa' | 'roas';
  percent: number | null;
  limit: number | null;
  amount: number | null;
  maxChangesPerDay: number | null;
  /** Empty for no limit of changes of each one. */
  maxChangesPerObject: number | null;
}

export const isPercentChange = (action: RuleAction) => action.startsWith('ads.change_');
export const isExactChange = (action: RuleAction) => action.startsWith('ads.set_');
export const isTargetChange = (action: RuleAction) => action.endsWith('_target');

/** "Ask me" is the start of every new rule, and the limits that need a number of the person's own start empty. */
const NEW_CHANGE = {
  action: ALERT_ONLY,
  approval: 'ask',
  cooldown: '1d',
  maxChangesPerDay: 5,
  maxChangesPerObject: null,
  direction: 'decrease',
  target: 'cpa',
  percent: 10,
  limit: null,
  amount: null,
} as const;

function changeValues(change: RuleChange | null): Pick<RuleForm, keyof typeof NEW_CHANGE> {
  if (!change) return NEW_CHANGE;
  const { step, maxChangesPerObject, ...limits } = change;
  const { type: action, ...values } = step;
  return { ...NEW_CHANGE, ...limits, ...values, action, maxChangesPerObject: maxChangesPerObject ?? null };
}

function changeOf({
  action,
  approval,
  cooldown,
  maxChangesPerDay,
  maxChangesPerObject,
  direction,
  target,
  percent,
  limit,
  amount,
}: RuleForm): RuleChange | null {
  if (action === ALERT_ONLY) return null;
  const step = {
    type: action,
    ...(isTargetChange(action) ? { target } : {}),
    ...(isPercentChange(action) ? { direction, percent, limit } : {}),
    ...(isExactChange(action) ? { amount } : {}),
  } as ChangeStep;
  // An empty limit goes to the server as it is, and the server refuses it.
  return {
    step,
    approval,
    cooldown,
    maxChangesPerDay: maxChangesPerDay as number,
    ...(maxChangesPerObject === null ? {} : { maxChangesPerObject }),
  };
}

const prefer = (wanted: string, offered: readonly string[]) => (offered.includes(wanted) ? wanted : (offered[0] ?? ''));

export function newCondition(options: RuleOptions | undefined, level: string): ConditionValues {
  const offered = options?.levels.find((one) => one.level === level);
  return { metric: prefer('spend', offered?.metrics ?? []), window: prefer('last_3d', offered?.windows ?? []), op: '>', value: null };
}

/** A new group joins the other way than the one it is in, and starts with two conditions: a group of one joins nothing. */
export const newGroup = (options: RuleOptions | undefined, level: string, inside: RuleMatch): ConditionGroupValues => ({
  match: inside === 'all' ? 'any' : 'all',
  conditions: [newCondition(options, level), newCondition(options, level)],
});

/** A new set time: every day, early in the ad account's morning. */
const NEW_TIME: RuleTime = { days: [...RULE_DAYS], at: '06:00' };

/** A saved rule, a rule that Madison proposes, or an empty form. A proposal never starts with "Turn on after saving": the person picks it. */
export function initialForm({
  rule,
  proposal = null,
  account: { customerId, options },
}: {
  rule: UserRule | null;
  proposal?: RuleDraft | null;
  account: RuleAccount;
}): RuleForm {
  const filled = rule?.draft ?? proposal;
  if (filled) {
    const {
      change,
      every,
      times: [time = NEW_TIME],
      ...draft
    } = filled;
    return { ...draft, every: every ?? AT_TIMES, ...time, ...changeValues(change), active: rule?.active ?? false, words: '' };
  }
  const level = prefer(
    'campaign',
    options.levels.map((one) => one.level),
  );
  return {
    customerId,
    name: '',
    level,
    every: prefer('1h', options.every),
    ...NEW_TIME,
    scope: { ...NO_SCOPE },
    quietHours: null,
    filters: [],
    match: 'all',
    conditions: [newCondition(options, level)],
    confirmChecks: 1,
    active: true,
    words: '',
    ...NEW_CHANGE,
  };
}

/**
 * The rule that Madison wrote from the person's words, as the form holds it. An alert is turned on after the save, as in the empty form:
 * the person asked for it. A rule that changes ads is saved paused.
 */
export const writtenForm = ({ draft, words, account }: { draft: RuleDraft; words: string; account: RuleAccount }): RuleForm => ({
  ...initialForm({ rule: null, proposal: draft, account }),
  active: draft.change === null,
  words,
});

/** Whether the person changed the rule in the form since `start`. The words and the ad account belong to both ways to make a rule. */
export function ruleChanged({ values, start }: { values: RuleForm; start: RuleForm }): boolean {
  const ruleOf = ({ words: _words, customerId: _customerId, ...rule }: RuleForm) => JSON.stringify(Object.entries(rule).toSorted());
  return ruleOf(values) !== ruleOf(start);
}

export function newFilter(options: RuleOptions | undefined, level: string): FilterValues {
  const fields = options?.levels.find((one) => one.level === level)?.filterFields ?? [];
  return {
    field: prefer(level === 'campaign' ? 'name' : 'campaign_name', fields) as RuleFilter['field'],
    op: prefer('contains', options?.filterOps ?? []) as RuleFilter['op'],
    value: '',
  };
}

/** The conditions as Zernio takes them: an empty value goes as 0 (the check before the save stops it), and an empty group is left out. */
function savedConditions(items: readonly ConditionItemValues[]): RuleConditionItem[] {
  return items.flatMap((item): RuleConditionItem[] => {
    if (isConditionGroup(item)) {
      const conditions = savedConditions(item.conditions);
      return conditions.length > 0 ? [{ match: item.match, conditions }] : [];
    }
    const { compareTo, of, ...condition } = item;
    return [{ ...condition, value: condition.value ?? 0, ...(compareTo ? { compareTo } : {}), ...(of ? { of } : {}) }];
  });
}

export function draftOf(values: RuleForm): RuleDraft {
  const { customerId, level, match } = values;
  const atTimes = values.every === AT_TIMES;
  return {
    customerId,
    level,
    match,
    name: values.name.trim(),
    confirmChecks: values.confirmChecks ?? 1,
    // The days keep the order they had, so that an edit sends the schedule as Zernio has it.
    every: atTimes ? null : values.every,
    times: atTimes ? [{ days: [...new Set(values.days)], at: values.at }] : [],
    scope: values.scope,
    quietHours: values.quietHours,
    filters: values.filters.map((filter) => ({ ...filter, value: filter.value.trim() })).filter(({ value }) => value !== ''),
    conditions: savedConditions(values.conditions),
    change: changeOf(values),
  };
}

/** True for a window that is not one of Zernio's names but days a person wrote, such as `14_to_8_days_ago`. */
export const isDaysAgo = (window: string) => /_days_ago$/.test(window);

/** Whether the metric, the days, the operator and the comparison go together, by Zernio's own checks (packages/core/ad-rules). */
export const fitsTogether = (condition: ConditionValues) =>
  isValidConditionShape({ ...condition, value: isRankOperator(condition.op) ? 1 : (condition.value ?? 0) } as AdRuleCondition);

/**
 * What is wrong with the conditions, for the person who saves them. A metric or days that another level has and this one does not is
 * never swapped: that would change when the rule acts. A value the catalogue has nowhere was written in Zernio, and Zernio judges it.
 */
export function conditionsProblem({
  values: { conditions: items, customerId, level },
  accounts,
}: {
  values: RuleForm;
  accounts: readonly RuleAccount[];
}): string | null {
  const conditions = conditionLeaves(items);
  if (conditions.length === 0) return 'Add a condition.';
  if (conditions.some(({ value }) => value === null || value < 0)) return 'Give every condition a value of 0 or more.';
  const rank = conditions.find(({ op, value }) => isRankOperator(op) && !(Number.isInteger(value) && value! >= 1 && value! <= MAX_RANK));
  if (rank) return `A top or bottom condition takes a whole number from 1 to ${MAX_RANK}.`;
  const days = conditions
    .flatMap(({ window, compareTo }) => [window, compareTo ?? ''])
    .find((one) => isDaysAgo(one) && !customWindowDays(one));
  if (days !== undefined) return 'Write the days as "from 14 to 8 days ago": the first number at least the second, and at most 90.';
  const here = accounts.find((one) => one.customerId === customerId)?.options.levels.find((one) => one.level === level);
  const anywhere = accounts.flatMap(({ options }) => options.levels);
  const missing = (key: 'metrics' | 'windows', value: string) =>
    here !== undefined && !here[key].includes(value) && anywhere.some((one) => one[key].includes(value));
  const unranked = here && conditions.find(({ op }) => !here.operators.includes(op) && anywhere.some((one) => one.operators.includes(op)));
  if (unranked) return `${levelLabel(level)} cannot use "${COMPARISON_WORDS[unranked.op]}". Pick another comparison.`;
  const wrong = conditions.find(({ metric, window }) => missing('metrics', metric) || missing('windows', window));
  if (wrong)
    return `${levelLabel(level)} cannot use "${metricLabel(wrong.metric)} (${windowLabel(wrong.window)})". Pick another metric or other days.`;
  // Keywords and search terms compare only with their campaign; the other levels never do. A window is compared only where the level has it.
  const isWord = (compareTo: string) => (RULE_COMPARED_TO as readonly string[]).includes(compareTo);
  const compared =
    here &&
    conditions.find(({ compareTo }) =>
      compareTo === undefined
        ? false
        : isWord(compareTo)
          ? !here.compareTo.includes(compareTo as RuleComparedTo)
          : !here.compareWindows && anywhere.some((one) => one.compareWindows),
    );
  if (compared?.compareTo)
    return `${levelLabel(level)} cannot compare "${metricLabel(compared.metric)}" ${comparedToLabel(compared.compareTo)}. Pick another comparison.`;
  const unfit = conditions.find((condition) => !fitsTogether(condition));
  return unfit
    ? `"${metricLabel(unfit.metric)} (${windowLabel(unfit.window)})" cannot be read or compared this way. Pick another comparison, other days or another metric.`
    : null;
}

/**
 * A filter on a field this level does not have. The field is never swapped when the level changes: `name` on campaigns and `name` on
 * ads are other filters, and the person picks.
 */
export function filtersProblem({ filters, level }: Pick<RuleForm, 'filters' | 'level'>, options: RuleOptions | undefined): string | null {
  const fields = options?.levels.find((one) => one.level === level)?.filterFields;
  const wrong = fields && filters.find(({ field, value }) => value.trim() !== '' && !fields.includes(field));
  return wrong ? `${levelLabel(level)} cannot be filtered by "${filterFieldLabel(wrong.field)}". Pick another field.` : null;
}

const FIELD_OF_PARAM: Array<[RegExp, keyof RuleForm]> = [
  [/^trigger\.times\b|^draft\.times\b/, 'at'],
  [/(^|\.)name$/, 'name'],
  [/^trigger\.quietHours\b|^draft\.quietHours\b/, 'quietHours'],
  [/^(trigger|draft\.every)\b/, 'every'],
  [/^subjects\.adAccounts\b|customerId$/, 'customerId'],
  [/^subjects\.each\b|^draft\.level\b/, 'level'],
  [/^subjects\.campaignIds\b|^draft\.scope\b/, 'scope'],
  [/^subjects\.filters\b|^draft\.filters\b/, 'filters'],
  [/^(draft\.)?conditions\b/, 'conditions'],
  [/^alert\b|^draft\.confirmChecks\b/, 'confirmChecks'],
  [/cooldown$/, 'cooldown'],
  [/maxChangesPerDay$/, 'maxChangesPerDay'],
  [/maxChangesPerObject$/, 'maxChangesPerObject'],
  [/\.(percent|by)$/, 'percent'],
  [/\.(limit|max|min)$/, 'limit'],
  [/\.amount$/, 'amount'],
  [/\.target$/, 'target'],
  [/^steps\b|^draft\.change\b/, 'action'],
];

/** Zernio's reason, under the field it is about; null when it names no field of the form. */
export function fieldErrorOf({ message, param }: { message: string; param: string | null }): FormViewErrors<RuleForm> | null {
  const field = param === null ? undefined : FIELD_OF_PARAM.find(([pattern]) => pattern.test(param))?.[1];
  return field ? { [field]: message } : null;
}
