import { formatExactAmount } from '@madison/core/madison/format';
import {
  type ChangedValue,
  type RuleApproval,
  type ChangeStep,
  type RuleChange,
  type RuleComparedTo,
  type RuleDraft,
  type RuleOperator,
  type RuleFilter,
  type RuleTime,
} from '@madison/core/madison/user-rules/contract';
import { valueWords } from '@/components/ads/changes/change-fields';

/** Zernio's names as words. A name that is not here shows as Zernio writes it, so a new metric in the catalogue still works. */
const METRICS: Record<string, string> = {
  spend: 'Spend',
  impressions: 'Impressions',
  clicks: 'Clicks',
  conversions: 'Conversions',
  ctr: 'CTR %',
  cpc: 'CPC',
  cpm: 'CPM',
  cpa: 'CPA',
  roas: 'ROAS',
  reach: 'Reach',
  frequency: 'Frequency',
  daily_budget: 'Daily budget',
  budget_used: 'Budget used %',
  day_of_month: 'Day of the month',
  working_day_of_month: 'Working day of the month',
  search_impression_share: 'Search impression share %',
  search_budget_lost_impression_share: 'Search share lost to budget %',
  search_rank_lost_impression_share: 'Search share lost to rank %',
};
const WINDOWS: Record<string, string> = {
  today: 'today',
  yesterday: 'yesterday',
  last_3d: 'last 3 days',
  last_7d: 'last 7 days',
  last_14d: 'last 14 days',
  last_30d: 'last 30 days',
  this_month: 'this month',
  last_month: 'last month',
  last_complete_hour: 'last complete hour',
  last_3h: 'last 3 hours',
  today_so_far: 'today so far',
};
const LEVELS: Record<string, string> = {
  campaign: 'Campaigns',
  adset: 'Ad sets',
  ad: 'Ads',
  keyword: 'Keywords',
  search_term: 'Search terms',
};
/** A rank's value is how many: `in the top 3`. */
export const COMPARISONS: Record<RuleOperator, string> = {
  '>': 'above',
  '>=': 'at least',
  '<': 'below',
  '<=': 'at most',
  top: 'in the top',
  bottom: 'in the bottom',
};
/** What the value of a condition counts in, when it is compared to something: `Spend at least 1.6 × its usual (today)`. */
const COMPARED_TO: Record<RuleComparedTo, string> = {
  usual: '× its usual',
  usual_deviation: 'usual deviations from its usual',
  previous_period: '× the days before',
  campaign: '× its campaign',
};
/** `× its usual`, or for a window of days `× last 7 days`, `× 14 to 8 days ago`. */
export const comparedToLabel = (compareTo: string) => COMPARED_TO[compareTo as RuleComparedTo] ?? `× ${windowLabel(compareTo)}`;
/** The other value is of a time of its own (`last_7d`), not of the same one. */
export const comparesWithWindow = (compareTo: string) => !Object.hasOwn(COMPARED_TO, compareTo);
const FILTER_FIELDS: Record<string, string> = {
  name: 'Name',
  campaign_name: 'Campaign name',
  adset_name: 'Ad set name',
  goal: 'Goal',
  days_since_goal_change: 'Days since goal change',
  days_since_budget_change: 'Days since budget change',
};
export const FILTER_OPS: Record<RuleFilter['op'], string> = {
  contains: 'contains',
  not_contains: 'does not contain',
  equals: 'is',
  not_equals: 'is not',
  starts_with: 'starts with',
};
const DAYS: Record<RuleTime['days'][number], string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};
export const dayLabel = (day: RuleTime['days'][number]) => DAYS[day];
const UNITS: Record<string, [one: string, many: string]> = { m: ['minute', 'minutes'], h: ['hour', 'hours'], d: ['day', 'days'] };

const CHANGES: Record<ChangeStep['type'] | 'ads.activate' | 'ads.duplicate' | 'ads.edit_name' | 'ads.reallocate_budget', string> = {
  'ads.pause': 'Pause',
  'ads.change_budget': 'Increase or decrease the daily budget',
  'ads.set_budget': 'Set a fixed daily budget',
  'ads.change_target': 'Increase or decrease the bid target',
  'ads.set_target': 'Set a fixed bid target',
  'ads.change_bid': 'Increase or decrease the bid cap',
  'ads.set_bid': 'Set a fixed bid cap',
  'ads.activate': 'Resume',
  'ads.duplicate': 'Duplicate',
  'ads.edit_name': 'Rename',
  'ads.reallocate_budget': 'Shift daily budget',
};
const REASONS: Record<string, string> = {
  awaiting_approval: 'It waits for approval',
  at_limit: 'It was at the limit already',
  already_at_amount: 'It had this amount already',
  budget_unknown: 'The budget is not known',
  approval_rejected: 'A person rejected it',
  approval_expired: 'Nobody approved it in time',
  no_longer_matches: 'It no longer matched the rule',
  changed_since_request: 'It changed after the request',
  automation_off: 'The rule was off, or all rules of the ad account or the team',
  automation_changed: 'The rule changed after the request',
  approval_cancelled: 'The request was cancelled',
  already_paused: 'It was paused already',
  already_active: 'It was on already',
  no_live_ads: 'It has no live ads',
  budget_not_daily: 'It has no daily budget',
  budget_shared: 'It uses a shared budget',
  budget_level_mismatch: 'Its budget is set at another level',
  no_bid_cap: 'It has no bid cap or cost per result goal',
  no_target_cpa: 'It has no target CPA',
  no_target_roas: 'It has no target ROAS',
  portfolio_bid_strategy: 'Its target is in a portfolio bid strategy',
  unsupported_bid_strategy: 'Its bid strategy has no target',
  daily_limit_reached: 'The rule reached its limit of changes for the day',
  limit_reached: 'The daily limit for budget raises in Zernio was reached',
  ads_allowance_exceeded: 'The ads allowance in Zernio is used up',
};

const spaced = (name: string) => name.replace(/_/g, ' ');
export const metricLabel = (metric: string) => METRICS[metric] ?? spaced(metric);
/** `last 7 days`, `14 to 8 days ago`, and `2 days ago` for a window of one day. */
export const windowLabel = (window: string) =>
  WINDOWS[window] ?? spaced(window.replace(/^(\d+)_to_\1_days_ago$/, (_, day: string) => `${day} ${day === '1' ? 'day' : 'days'} ago`));
/** The window after a value: `over the last 3 days`, `from 8 to 2 days ago`, `yesterday`. */
export const windowPhrase = (window: string) => {
  const label = windowLabel(window);
  if (window === 'last_complete_hour') return `in the ${label}`;
  if (/^last_\d/.test(window)) return `over the ${label}`;
  return /^\d+ to \d/.test(label) ? `from ${label}` : label;
};
/** A name of a metric inside a sentence: `spend`, but `CPC` stays as it is. */
export const inSentence = (label: string) => (/^[A-Z]{2}/.test(label) ? label : label.toLowerCase());
/** The metrics that are a count of something. */
export const PLURAL_METRICS: ReadonlySet<string> = new Set(['clicks', 'impressions', 'conversions']);
/** What adds up over days. None of it can be below 0. A result of the customer's own can: it can be a loss. */
export const ADDS_UP: ReadonlySet<string> = new Set(['spend', 'impressions', 'clicks', 'conversions', 'reach']);
export const levelLabel = (level: string) => LEVELS[level] ?? spaced(level);
export const filterFieldLabel = (field: string) => FILTER_FIELDS[field] ?? spaced(field);

export const changeLabel = (type: string) => CHANGES[type as keyof typeof CHANGES] ?? spaced(type.replace(/^ads\./, ''));

/** With the decimals, also above 1,000: an old and a new amount can differ by less than one. The same form as every amount of Rules. */
/** The metrics whose value is an amount of the ad account's money. */
export const MONEY_METRICS: ReadonlySet<string> = new Set(['spend', 'cpc', 'cpm', 'cpa', 'daily_budget']);

const exactMoney = (value: number, currency: string) => formatExactAmount({ value, currency });

type ShownChange = ChangedValue & { type: string; currency?: string | null };
const valueText = ({ value, money, currency }: { value: number | string; money: boolean; currency?: string | null }) =>
  typeof value === 'number' && money && currency ? exactMoney(value, currency) : String(value);

/** `Set a fixed daily budget: 50 EUR to 40 EUR`. Zernio gives no new value for a change that was not made, and none at all for a pause. */
export function changeText({ type, from, to, money, currency }: ShownChange): string {
  const shown = (value: number | string) => valueText({ value, money, currency });
  if (to === null) return from === null ? changeLabel(type) : `${changeLabel(type)}, was ${shown(from)}`;
  return `${changeLabel(type)}: ${from === null ? '' : `${shown(from)} to `}${shown(to)}`;
}

/** `dailyBudget` -> `daily budget`. */
const wordsOf = (name: string) => spaced(name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase());

/** All that a change does that waits for a person: the main value, and each other one under its name. */
export function approvalText({
  change: { others, ...change },
  platform,
  currency,
}: {
  change: RuleApproval['changes'][number];
  platform: RuleApproval['platform'];
  currency?: string | null;
}): string {
  const rest = others.map(({ name, from, to, money }) => {
    const shown = (value: number | string, isMoney: boolean) =>
      typeof value === 'string' ? valueWords({ key: name, value, platform }) : valueText({ value, money: isMoney, currency });
    // Zernio can leave a value that stays out of the new ones.
    if (to === null) return `${wordsOf(name)} now: ${shown(from ?? 'none', money)}`;
    if (from === to) return `${wordsOf(name)} stays ${shown(to, money)}`;
    return `${wordsOf(name)}: ${from === null ? '' : `${shown(from, money)} to `}${shown(to, money)}`;
  });
  return [changeText({ ...change, currency }), ...rest].join(', ');
}

/** What an undo of this change does. */
export function undoText({ name, type, from, to, money, currency }: ShownChange & { name: string }): string {
  if (type === 'ads.pause') return `"${name}" runs again, and can spend again.`;
  if (type === 'ads.activate') return `"${name}" is paused again.`;
  const shown = (value: number | string | null) => (value === null ? 'its old value' : valueText({ value, money, currency }));
  return `"${name}" goes back ${to === null ? '' : `from ${shown(to)} `}to ${shown(from)}.`;
}

/** Why Zernio left a change out or could not make it: a code of ours in words, or the platform's own sentence. */
export const reasonLabel = (reason: string) => REASONS[reason] ?? (/^[a-z_]+$/.test(reason) ? spaced(reason) : reason);

/** `1d` -> `1 day`. */
export function durationLabel(duration: string): string {
  const [, count, unit] = /^(\d+)([mhd])$/.exec(duration) ?? [];
  const words = UNITS[unit];
  return words ? `${count} ${words[count === '1' ? 0 : 1]}` : duration;
}

/** `Raises the daily budget by 20%, stopping at 100 USD`. A budget, a bid cap and a target CPA are money: they carry the `currency` when it is known. */
export function changeSentence(step: ChangeStep, currency?: string): string {
  if (step.type === 'ads.pause') return 'Pauses them';
  if (step.type === 'ads.activate') return 'Resumes them';
  const what = step.type.endsWith('budget')
    ? 'the daily budget'
    : step.type.endsWith('bid')
      ? 'the bid cap'
      : `the target ${'target' in step ? step.target.toUpperCase() : ''}`;
  const money = !('target' in step) || step.target === 'cpa';
  const shown = (value: number) => (money && currency ? formatExactAmount({ value, currency }) : String(value));
  if ('amount' in step) return `Sets ${what} to ${shown(step.amount)}`;
  return step.direction === 'increase'
    ? `Raises ${what} by ${step.percent}%, stopping at ${shown(step.limit)}`
    : `Lowers ${what} by ${step.percent}%, stopping at ${shown(step.limit)}`;
}

/** Empty for a rule that acts at the first match. */
export const confirmSentence = ({ confirmChecks }: Pick<RuleDraft, 'confirmChecks'>) =>
  confirmChecks > 1 ? ` It acts after ${confirmChecks} checks in a row.` : '';

const times = (count: number) => `${count} ${count === 1 ? 'change' : 'changes'}`;
export const limitsSentence = ({ cooldown, maxChangesPerDay, maxChangesPerObject }: RuleChange) =>
  `At most ${times(maxChangesPerDay)} a day in total${maxChangesPerObject ? `, ${times(maxChangesPerObject)} of each one in the whole life of the rule` : ''}, and ${durationLabel(cooldown)} between two changes of the same one`;

/** `1h` -> `Every hour`, `15m` -> `Every 15 minutes`. */
export function everyLabel(every: string): string {
  const [, count, unit] = /^(\d+)([mhd])$/.exec(every) ?? [];
  const words = UNITS[unit];
  if (!words) return every;
  return count === '1' ? `Every ${words[0]}` : `Every ${count} ${words[1]}`;
}

/** `On Monday and Friday at 06:00`, in the ad account's time zone. */
function timesLabel([time]: RuleTime[]): string {
  if (!time) return '';
  const days =
    time.days.length === 7
      ? 'Every day'
      : `On ${time.days
          .map(dayLabel)
          .join(', ')
          .replace(/, ([^,]*)$/, ' and $1')}`;
  return `${days} at ${time.at}`;
}

/** When the rule checks: `Every hour`, or `On Monday at 06:00`. */
export const scheduleLabel = ({ every, times: at }: Pick<RuleDraft, 'every' | 'times'>) =>
  every === null ? timesLabel(at) : everyLabel(every);

const filterText = ({ field, op, value }: RuleFilter) => `${filterFieldLabel(field).toLowerCase()} ${FILTER_OPS[op]} "${value}"`;

/** `Campaigns with name contains "Brand"`: what the rule looks at. Its conditions are rows of their own. */
export const ruleSubject = ({ level, filters }: Pick<RuleDraft, 'level' | 'filters'>) =>
  `${levelLabel(level)}${filters.length ? ` with ${filters.map(filterText).join(' and ')}` : ''}`;

/** For a member of a cloud workspace, in the form and next to a draft. */
export const OWNER_CHANGES_ADS = 'Only the owner of the workspace can make a rule that changes ads.';
/** Under an open rule that changes ads, for the same person. */
export const OWNERS_RULE = 'This rule can change ads. Only the owner of the workspace can edit it or turn it on.';
