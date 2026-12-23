import { RULE_OPERATORS, type RuleChange, type RuleOperator } from '../user-rules/contract';

/**
 * A rule as the set-up page and the Rules page draw it: what it checks and when, what it matches, and what it does. Words come later,
 * in the web app. Madison's own rules (Zernio's rule bodies) and a person's rules (the form's draft) both become one of these.
 * Client-safe: it must not reach the database or a key.
 */

export interface ViewLeaf {
  metric: string;
  window: string;
  /** A comparison of the value, or a rank (`top`, `bottom`): then the value is how many. */
  op: RuleOperator;
  value: number;
  /** A comparison word of Zernio (`usual`, `usual_deviation`, `campaign`, `previous_period`), or the window that the value is a multiple of. */
  compareTo?: string;
  /** `usual`: the condition reads the usual value of the metric, not the current one. */
  of?: string;
  /** What else the condition says that Madison does not know, in Zernio's own words: `model first_touch`. */
  more?: string;
}

/** A condition that Madison cannot read, in Zernio's own words: `spend != 5, window today`. It keeps its place, so a rule never looks broader than it is. */
export interface ViewUnknown {
  unknown: string;
}

export type ViewItem = ViewLeaf | ViewUnknown | ViewGroup;

export interface ViewGroup {
  match: 'all' | 'any';
  items: ViewItem[];
}

export interface ViewFilter {
  field: string;
  op: string;
  value: string;
}

export interface RuleView {
  level: string;
  /** A duration (`1h`), or null for a rule that checks at set times. */
  every: string | null;
  times: Array<{ days: string[]; at: string }>;
  filters: ViewFilter[];
  conditions: ViewGroup;
  /** Conditions that keep an open alert open. */
  hold: ViewGroup | null;
  /** Conditions that make an open alert critical. */
  critical: ViewGroup | null;
  confirmChecks: number;
  /** The wait before the same one alerts again, as a duration; null when the rule has none to show. */
  cooldown: string | null;
  enabled: boolean;
  /** The change a person's rule makes; null for a rule that only alerts. */
  change: RuleChange | null;
  /** Other things the rule does besides alerting, as Zernio's step types. A rule of Madison has none. */
  otherActions: string[];
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const word = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));
const given = (value: unknown) => value !== undefined && value !== null;
const pairsOf = (fields: Record<string, unknown>) =>
  Object.entries(fields)
    .filter(([, value]) => given(value))
    .map(([key, value]) => `${key} ${word(value)}`)
    .join(', ');

/** A condition as Zernio writes it, for one that Madison cannot read: the metric, the operator and the value first, then every other field. */
function ownWords(item: unknown): string {
  if (!isObject(item)) return word(item);
  const { metric, op, value, ...rest } = item;
  return [[metric, op, value].filter(given).map(word).join(' '), pairsOf(rest)].filter(Boolean).join(', ') || word(item);
}

function leafOf(item: Record<string, unknown>): ViewLeaf | ViewUnknown {
  const { metric, window, op, value, compareTo, of, ...rest } = item;
  if (
    typeof metric !== 'string' ||
    typeof window !== 'string' ||
    typeof value !== 'number' ||
    !RULE_OPERATORS.includes(op as RuleOperator) ||
    (given(compareTo) && typeof compareTo !== 'string') ||
    (given(of) && of !== 'usual')
  )
    return { unknown: ownWords(item) };
  const more = pairsOf(rest);
  return {
    metric,
    window,
    op: op as ViewLeaf['op'],
    value,
    ...(typeof compareTo === 'string' ? { compareTo } : {}),
    ...(typeof of === 'string' ? { of } : {}),
    ...(more ? { more } : {}),
  };
}

/** The list of a group, how it joins, and what else it says; null for anything that is not a group. */
function listOf(value: unknown): { match: ViewGroup['match']; list: unknown[]; more: string } | null {
  if (!isObject(value)) return null;
  const { all, any } = value;
  if (Array.isArray(all)) return { match: 'all', list: all, more: pairsOf({ ...value, all: null }) };
  return Array.isArray(any) ? { match: 'any', list: any, more: pairsOf({ ...value, any: null }) } : null;
}

const itemOf = (item: unknown): ViewItem => {
  if (listOf(item)) return groupOf(item)!;
  return isObject(item) ? leafOf(item) : { unknown: ownWords(item) };
};

/** Zernio's `{ all: [...] }` or `{ any: [...] }`, with groups inside. What the view cannot read stays in its place, in Zernio's own words. */
export function groupOf(value: unknown): ViewGroup | null {
  if (!given(value) || (isObject(value) && Object.keys(value).length === 0)) return null;
  const found = listOf(value);
  if (!found) return { match: 'all', items: [itemOf(value)] };
  const { match, list, more } = found;
  const items = list.map(itemOf);
  if (!more) return { match, items };
  // What else the group says holds for all of it: it is not one more way to match.
  return match === 'all' ? { match, items: [...items, { unknown: more }] } : { match: 'all', items: [{ match, items }, { unknown: more }] };
}

const MINUTES_IN_HOUR = 60;
const MINUTES_IN_DAY = 24 * 60;

/** `60` -> `1h`, `90` -> `90m`, `1440` -> `1d`. */
export function durationOfMinutes(minutes: number): string {
  if (minutes % MINUTES_IN_DAY === 0) return `${minutes / MINUTES_IN_DAY}d`;
  if (minutes % MINUTES_IN_HOUR === 0) return `${minutes / MINUTES_IN_HOUR}h`;
  return `${minutes}m`;
}

function filterOf(item: unknown): ViewFilter[] {
  if (!isObject(item) || typeof item.field !== 'string' || typeof item.op !== 'string') return [];
  const field = item.field === 'days_since_change' && typeof item.change === 'string' ? `days_since_${item.change}_change` : item.field;
  const value = Array.isArray(item.values) ? item.values.join(', ') : String(item.value ?? '');
  return [{ field, op: item.op, value }];
}

/** A rule as Zernio has it, or as Madison's definition says it, for the diagram. */
export function viewOfZernioRule(rule: {
  level: string;
  filters?: unknown;
  conditions: unknown;
  lifecycle?: unknown;
  actions: unknown;
  schedule: { times?: unknown; everyMinutes?: number | null };
  cooldownMinutes: number;
  enabled: boolean;
}): RuleView {
  const lifecycle = isObject(rule.lifecycle) ? rule.lifecycle : {};
  const { times, everyMinutes } = rule.schedule;
  const set = Array.isArray(times)
    ? times.flatMap((time) =>
        isObject(time) && Array.isArray(time.days) && typeof time.at === 'string' ? [{ days: time.days.map(String), at: time.at }] : [],
      )
    : [];
  const actions = Array.isArray(rule.actions)
    ? rule.actions.flatMap((action) => (isObject(action) && typeof action.type === 'string' ? [action.type] : []))
    : [];
  return {
    level: rule.level,
    every: typeof everyMinutes === 'number' ? durationOfMinutes(everyMinutes) : null,
    times: set,
    filters: Array.isArray(rule.filters) ? rule.filters.flatMap(filterOf) : [],
    conditions: groupOf(rule.conditions) ?? { match: 'all', items: [] },
    hold: groupOf(lifecycle.hold),
    critical: groupOf(lifecycle.critical),
    confirmChecks: typeof lifecycle.confirmChecks === 'number' ? lifecycle.confirmChecks : 1,
    cooldown: rule.cooldownMinutes > 0 ? durationOfMinutes(rule.cooldownMinutes) : null,
    enabled: rule.enabled,
    change: null,
    otherActions: actions.filter((type) => type !== 'notify'),
  };
}
