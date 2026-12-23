import { AD_RULE_HOURLY_WINDOWS, AD_RULE_WINDOWS, customWindowDays, isCalendarMetric } from '@madison/core/ad-rules/schemas';
import { formatExactAmount } from '@madison/core/madison/format';
import type { ViewFilter, ViewGroup, ViewItem, ViewLeaf, ViewUnknown } from '@madison/core/madison/setup/rule-view';
import { isConditionGroup, type RuleConditionGroup, type RuleOperator } from '@madison/core/madison/user-rules/contract';
import {
  COMPARISONS,
  filterFieldLabel,
  FILTER_OPS,
  levelLabel,
  metricLabel,
  MONEY_METRICS,
  windowLabel,
} from '@/app/(app)/rules/rule-words';

/** A condition and a filter of a rule in plain words, for the boxes of the rule diagram. */

const spaced = (name: string) => name.replace(/_/g, ' ');
const filterOp = (op: string) =>
  ({ in: 'is one of', not_in: 'is none of' } as Record<string, string>)[op] ?? (FILTER_OPS as Record<string, string>)[op] ?? spaced(op);
const days = (count: number) => `${count} ${count === 1 ? 'day' : 'days'}`;

/** A filter in plain words: `campaigns whose goal changed 14+ days ago`, `campaigns whose name contains Brand`. No operator signs, no quotes, no field names of Zernio. */
export function viewFilterText({ field, op, value }: ViewFilter, level: string): string {
  const things = levelLabel(level).toLowerCase();
  const since = /^days_since_(\w+)_change$/.exec(field);
  const count = Number(value);
  if (since && value.trim() !== '' && Number.isFinite(count) && (op === '>=' || op === '>' || op === '<' || op === '<=')) {
    const when =
      op === '>='
        ? `${count}+ days ago`
        : op === '>'
          ? `more than ${days(count)} ago`
          : op === '<'
            ? `less than ${days(count)} ago`
            : `${days(count)} ago or less`;
    return `${things} whose ${spaced(since[1])} changed ${when}`;
  }
  return `${things} whose ${filterFieldLabel(field).toLowerCase()} ${filterOp(op)} ${value}`;
}

/** A name of a metric inside a sentence: `spend`, but `CPC` stays as it is. */
const inSentence = (label: string) => (/^[A-Z]{2}/.test(label) ? label : label.toLowerCase());

/** `Over the last 3 days`, `Yesterday`, `Today so far`: where the sentence of a condition begins. */
function leadIn(window: string): string {
  const label = windowLabel(window);
  return label.startsWith('last ') && window !== 'last_month' ? `Over the ${label}` : `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
}

/** A time after "its value": `over the last 7 days`, `yesterday`, `14 to 8 days ago`. */
const atThatTime = (window: string) => (/^last_\d/.test(window) ? `over the ${windowLabel(window)}` : windowLabel(window));

/** What a condition compares the value to: `2× its usual`, `2× its value 29 to 2 days ago`. */
function comparedTo(value: number, compareTo: string): string {
  if (compareTo === 'usual') return `${value}× its usual`;
  if (compareTo === 'usual_deviation') return `${value} usual deviations from its usual`;
  if (compareTo === 'previous_period') return `${value}× the days before`;
  if (compareTo === 'campaign') return `${value}× its campaign`;
  if (!isWindow(compareTo)) return `${value}× ${compareTo}`;
  return `${value}× its value ${atThatTime(compareTo)}`;
}

/** What adds up over days. None of it can be below 0. A result of the customer's own can: it can be a loss. */
const ADDS_UP = new Set(['spend', 'impressions', 'clicks', 'conversions', 'reach']);

const isWindow = (name: string) =>
  ([...AD_RULE_WINDOWS, ...AD_RULE_HOURLY_WINDOWS] as string[]).includes(name) || customWindowDays(name) !== null;

/** Zernio compares what adds up as the average of a day, on both sides, when the other side is a time of its own: 3 days against 7. */
const isPerDay = ({ metric, compareTo }: ViewLeaf) => compareTo !== undefined && isWindow(compareTo) && ADDS_UP.has(metric);

const PLURAL_METRICS = new Set(['clicks', 'impressions', 'conversions']);

/**
 * `Over the last 3 days, spend is above 100 USD`; `Yesterday, CPC is at least 2× its usual`; `Today, CPC is at least 2× its value
 * 3 to 1 days ago`. An amount of money carries the account's `currency` when it is known. What Madison does not know is in Zernio's own words.
 */
export function leafText(leaf: ViewLeaf | ViewUnknown, currency?: string): string {
  if ('unknown' in leaf) return leaf.unknown;
  const { metric, window, op, value, compareTo, of, more } = leaf;
  const plain = `${inSentence(metricLabel(metric))}${isPerDay(leaf) ? ' per day' : ''}`;
  const name = of === 'usual' ? `usual ${plain}` : plain;
  const amount = currency && MONEY_METRICS.has(metric) ? formatExactAmount({ value, currency }) : String(value);
  return `${leadIn(window)}, ${name} ${PLURAL_METRICS.has(metric) ? 'are' : 'is'} ${COMPARISONS[op]} ${compareTo === undefined ? amount : comparedTo(value, compareTo)}${more ? ` (${more})` : ''}`;
}

export const isGroup = (item: ViewItem): item is ViewGroup => 'match' in item;

const capital = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** An operator before its value. A rank has words: its value is how many. */
const SIGNS: Record<RuleOperator, string> = {
  '>': '>',
  '>=': '≥',
  '<': '<',
  '<=': '≤',
  top: 'in the top',
  bottom: 'in the bottom',
};

/** What a row's value is a multiple of: `2 × usual`, `1.5 × its value over the last 7 days`. A comparison that Madison does not know keeps Zernio's name. */
function multipleOf(value: string, compareTo: string): string {
  if (compareTo === 'usual') return `${value} × usual`;
  if (compareTo === 'usual_deviation') return `${value} usual deviations from usual`;
  if (compareTo === 'previous_period') return `${value} × the days before`;
  if (compareTo === 'campaign') return `${value} × its campaign`;
  if (!isWindow(compareTo)) return `${value} × ${compareTo}`;
  return `${value} × its value ${atThatTime(compareTo)}`;
}

/** A number, and a sign, stay on the line of the word next to them. */
const together = (text: string) => text.replace(/ (?=[\d><≥≤=×])|(?<=[\d><≥≤=×]) /g, '\u00a0');

export interface ConditionWords {
  /** `Impressions = 0`, `CPC ≥ 2 × usual`. */
  text: string;
  /** `Last 3 hours`; null where the condition names no time. */
  time: string | null;
  /** The whole condition as a sentence, for a screen reader. */
  says: string;
}

/** One condition as a row: what it compares, and over which time. */
export function conditionWords(leaf: ViewLeaf | ViewUnknown, currency?: string): ConditionWords {
  const says = leafText(leaf, currency);
  if ('unknown' in leaf) return { text: leaf.unknown, time: null, says };
  const { metric, window, op, value, compareTo, of, more } = leaf;
  const label = metricLabel(metric);
  const percent = label.endsWith(' %');
  const bare = percent ? label.slice(0, -2) : label;
  const name = of === 'usual' ? `Usual ${inSentence(bare)}` : `${bare}${isPerDay(leaf) ? ' per day' : ''}`;
  const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 20 }).format(value);
  const rank = op === 'top' || op === 'bottom';
  const amount =
    compareTo !== undefined
      ? multipleOf(number, compareTo)
      : rank
        ? number
        : currency && MONEY_METRICS.has(metric)
          ? formatExactAmount({ value, currency })
          : `${number}${percent ? '%' : ''}`;
  // "At most 0" is 0 for what cannot be below it. A multiple is not a count.
  const sign = op === '<=' && value === 0 && compareTo === undefined && ADDS_UP.has(metric) ? '=' : SIGNS[op];
  // A day of the month is the same all day: Zernio always writes `today` for it.
  const time = isCalendarMetric(metric) && window === 'today' ? null : capital(windowLabel(window));
  return { text: together(`${name} ${sign} ${amount}`), time: together([time, more].filter(Boolean).join(' · ')) || null, says };
}

/** The conditions of a rule in the form's shape as the view has them. */
export const groupOfDraft = ({ match, conditions }: RuleConditionGroup): ViewGroup => ({
  match,
  items: conditions.map((item) => (isConditionGroup(item) ? groupOfDraft(item) : item)),
});

/**
 * The groups as they are drawn: a group with nothing in it is left out, and a group of one is the one thing in it, because there is
 * nothing to join. Null when nothing is left.
 */
export function shownGroup(group: ViewGroup): ViewGroup | null {
  const items = group.items.flatMap((item): ViewItem[] => {
    if (!isGroup(item)) return [item];
    const inner = shownGroup(item);
    return inner === null ? [] : inner.items.length === 1 ? inner.items : [inner];
  });
  const [only] = items;
  if (only === undefined) return null;
  return items.length === 1 && isGroup(only) ? only : { match: group.match, items };
}

/** How many groups are inside each other: 0 for one condition, 1 for a list, 3 for the deepest rule of Zernio. */
export const groupDepth = ({ items }: ViewGroup): number =>
  items.length === 1 ? 0 : 1 + Math.max(0, ...items.map((item) => (isGroup(item) ? groupDepth(item) : 0)));
