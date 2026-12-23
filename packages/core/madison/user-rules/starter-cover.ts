import type { StarterRule } from './starter-rules';

/**
 * When one of Madison's own checks already watches what a starter rule would watch, so the starter is not suggested (rule-suggestions.ts).
 * The one place that decides it; its table test sets every starter against every check of Madison.
 *
 * A rule's first condition says what it watches; the others only guard it (a check on cost per click also asks for some spend and some
 * clicks). A check covers a starter when its main condition and the starter's first one watch the same metric, in the same direction,
 * over a comparable window, on the same level, and the check alerts no later. Reading the same metric is not enough: the spend floor of a
 * cost-per-click check does not alert on a spend spike, the pace of today's spend is not the spend of yesterday, and a check at twice
 * the daily budget says nothing when 90% of it is spent.
 *
 * A check that can stay silent where the starter would alert does not cover it either: one that judges only campaigns that changed a few
 * days ago, and one that needs a minimum of spend, clicks, impressions or conversions that the starter does not ask for. A small new
 * account may never reach that minimum, and a missed alert is worse than two alerts on a large account. So no account is looked at here.
 *
 * With these rules none of Madison's checks covers a starter today. A new check can: the table test then fails, so that it is a choice.
 */

interface Leaf {
  metric: string;
  window: string;
  op: string;
  value?: unknown;
  compareTo?: unknown;
  /** `usual`: the condition reads what is usual, not what happened. */
  of?: unknown;
}

/** A check of Madison as the cover reads it: the level and the objects it judges, and its conditions as Zernio holds them (`all` or `any` groups). */
export interface CheckShape {
  level: string;
  conditions: unknown;
  filters?: unknown;
}

const isLeaf = (value: unknown): value is Leaf =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Leaf).metric === 'string' &&
  typeof (value as Leaf).window === 'string' &&
  typeof (value as Leaf).op === 'string';

/** One way a rule alerts: the condition that says what it watches, and the ones that guard it. */
interface Trigger {
  main: Leaf;
  guards: Leaf[];
}

const leavesOf = (conditions: unknown): Leaf[] => {
  if (isLeaf(conditions)) return [conditions];
  if (Array.isArray(conditions)) return conditions.flatMap(leavesOf);
  if (conditions && typeof conditions === 'object') return Object.values(conditions).flatMap(leavesOf);
  return [];
};

/**
 * The ways a rule alerts. In an `all` group, the first condition says what it watches and the rest guard it. In an `any` group, each
 * branch is a way of its own (no impressions for 3 hours, or none all of yesterday).
 */
export function triggersOf(conditions: unknown): Trigger[] {
  if (isLeaf(conditions)) return [{ main: conditions, guards: [] }];
  if (!conditions || typeof conditions !== 'object') return [];
  const { all, any } = conditions as { all?: unknown; any?: unknown };
  if (Array.isArray(any)) return any.flatMap(triggersOf);
  if (!Array.isArray(all)) return [];
  const [first, ...rest] = all;
  const guards = leavesOf(rest);
  return triggersOf(first).map((trigger) => ({ main: trigger.main, guards: [...trigger.guards, ...guards] }));
}

/** Up or down; a rank (top, bottom) is its own direction. */
const directionOf = (op: string) => (op === '>' || op === '>=' ? 'up' : op === '<' || op === '<=' ? 'down' : op);

const HOURS = new Set(['last_complete_hour', 'last_3h', 'today_so_far', 'today']);
/** Windows that compare: the hours of today, yesterday alone, or several days. */
const spanOf = (window: string) => (HOURS.has(window) ? 'hours' : window === 'yesterday' ? 'day' : 'days');

/** Only the campaigns whose goal or budget changed less than some days ago (`days_since_change`, or `days_since_goal_change`). */
const onlyRecentlyChanged = ({ filters }: CheckShape) =>
  Array.isArray(filters) &&
  filters.some(
    ({ field, op }: { field?: unknown; op?: unknown }) =>
      /^days_since_(?:\w+_)?change$/.test(String(field)) && directionOf(String(op)) === 'down',
  );

/** Two plain limits compare. One fitted from the account, or one against a usual or another window, is in another unit: it does not count. */
const alertsNoLater = (theirs: Leaf, mine: Leaf): boolean => {
  if (typeof theirs.value !== 'number' || typeof mine.value !== 'number' || theirs.compareTo || mine.compareTo) return true;
  return directionOf(mine.op) === 'up' ? theirs.value <= mine.value : theirs.value >= mine.value;
};

const VOLUMES = new Set(['spend', 'clicks', 'impressions', 'conversions']);
const isMinimum = ({ metric, op, value, compareTo }: Leaf) =>
  VOLUMES.has(metric) && directionOf(op) === 'up' && !compareTo && typeof value === 'number' && value > 0;

/** A minimum of the check that the starter does not ask for as well: with less than it, the check is silent and the starter is not. */
const asksForMore = (guard: Leaf, starter: readonly Leaf[]) =>
  isMinimum(guard) &&
  !starter.some(
    (own) =>
      isMinimum(own) &&
      own.metric === guard.metric &&
      own.of === guard.of &&
      spanOf(own.window) === spanOf(guard.window) &&
      Number(own.value) >= Number(guard.value),
  );

export function covers({ starter, check }: { starter: Pick<StarterRule, 'level' | 'conditions'>; check: CheckShape }): boolean {
  const asked: readonly Leaf[] = starter.conditions;
  const [mine] = asked;
  if (!mine || check.level !== starter.level || onlyRecentlyChanged(check)) return false;
  return triggersOf(check.conditions).some(
    ({ main: theirs, guards }) =>
      theirs.metric === mine.metric &&
      directionOf(theirs.op) === directionOf(mine.op) &&
      spanOf(theirs.window) === spanOf(mine.window) &&
      alertsNoLater(theirs, mine) &&
      !guards.some((guard) => asksForMore(guard, asked)),
  );
}
