import type { MadisonPlatform } from '@madison/core/madison/config';
import { formatExactAmount, formatDateTime } from '@madison/core/madison/format';
import type { ViewGroup, ViewItem } from '@madison/core/madison/setup/rule-view';
import type { DiagramChange, DiagramLimits, RuleDiagram } from '@madison/core/madison/user-rules/rule-diagram';
import { changeLabel, durationLabel, levelLabel, scheduleLabel } from '@/app/(app)/rules/rule-words';
import { groupDepth, isGroup, leafText, shownGroup, viewFilterText } from './rule-condition-words';

/** The boxes of a rule, top to bottom, as Zernio's rule builder shows them. A box that a rule does not have is not drawn. */
export type StepId = 'trigger' | 'about' | 'if' | 'approval' | 'change' | 'alert' | 'nothing';

export interface StepLine {
  text: string;
  /** A line that a person should not miss: the rule changes ads without asking. */
  tone?: 'warning';
}

/** The conditions of an "If" box: the rule's own, or the ones that keep its alert open or make it critical, under their heading. */
export interface ConditionBlock {
  heading: string | null;
  /** Null for a rule without a condition of its own. */
  group: ViewGroup | null;
}

export interface DiagramStep {
  id: StepId;
  label: string;
  /** What the box says. A box with `conditions` draws those as rows, and says these lines only to a screen reader. */
  lines: StepLine[];
  conditions?: ConditionBlock[];
  /** The currency of the amounts in `conditions`. */
  currency?: string;
  /** The ad network of an "Applies to" box. */
  platform?: MadisonPlatform;
}

const plain = (text: string): StepLine => ({ text });
const lower = (text: string) => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
const times = (count: number) => `${count} ${count === 1 ? 'change' : 'changes'}`;

function triggerLines({
  diagram: { view, startsAt, endsAt, quietHours },
  timeZone,
}: {
  diagram: RuleDiagram;
  timeZone: string;
}): StepLine[] {
  const day = (iso: string) => formatDateTime({ iso, timeZone, withYear: true });
  const dates =
    startsAt && endsAt
      ? `From ${day(startsAt)} to ${day(endsAt)}`
      : startsAt
        ? `From ${day(startsAt)}`
        : endsAt
          ? `Until ${day(endsAt)}`
          : null;
  type Times = Parameters<typeof scheduleLabel>[0]['times'];
  // Each set time is a line of its own: the form holds one, but a rule of Zernio can have more.
  const schedule =
    view.every !== null
      ? [scheduleLabel({ every: view.every, times: [] })]
      : view.times.length > 0
        ? (view.times as Times).map((time) => scheduleLabel({ every: null, times: [time] }))
        : ['Runs on a schedule that this page does not show'];
  return [
    ...schedule.map(plain),
    ...(dates ? [plain(dates)] : []),
    ...(quietHours ? [plain(`Quiet from ${quietHours.from} to ${quietHours.to}`)] : []),
    ...(view.confirmChecks > 1 ? [plain(`Acts after ${view.confirmChecks} checks in a row`)] : []),
    ...(view.enabled ? [] : [{ text: 'Turned off', tone: 'warning' as const }]),
  ];
}

function aboutLines({ view: { level, filters }, campaigns, groups, hiddenFilters, scope }: RuleDiagram): StepLine[] {
  const many = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;
  return [
    plain(
      campaigns > 0
        ? `${levelLabel(level)} in ${campaigns} picked ${campaigns === 1 ? 'campaign' : 'campaigns'}`
        : `${levelLabel(level)} in the whole ad account`,
    ),
    ...(scope.excludedCampaigns > 0 ? [plain(`Not in ${many(scope.excludedCampaigns, 'campaign')}`)] : []),
    ...(scope.adSets > 0 ? [plain(`Only in ${many(scope.adSets, 'ad set')}`)] : []),
    ...(scope.ads > 0 ? [plain(`Only ${many(scope.ads, 'ad')}`)] : []),
    ...filters.map((filter) => plain(`Only ${viewFilterText(filter, level)}`)),
    ...(groups > 0 ? [plain(`Judged in ${groups} ${groups === 1 ? 'group' : 'groups'}`)] : []),
    ...(hiddenFilters > 0
      ? [
          {
            text: `${hiddenFilters} ${hiddenFilters === 1 ? 'filter' : 'filters'} that this page cannot show. Open the rule in Zernio.`,
            tone: 'warning' as const,
          },
        ]
      : []),
  ];
}

/** One group of conditions as a list of sentences. The joining word (and, or) opens every entry but the first; an inner group is folded into one entry inside brackets. */
function groupLines(group: ViewGroup, currency?: string): string[] {
  const shown = shownGroup(group);
  if (!shown) return [];
  const joiner = shown.match === 'any' ? 'or' : 'and';
  const text = (item: ViewItem): string => (isGroup(item) ? `(${lower(groupLines(item, currency).join(' '))})` : leafText(item, currency));
  return shown.items.map((item, index) => (index === 0 ? text(item) : `${joiner} ${lower(text(item))}`));
}

export const NO_CONDITION = 'No condition is set';

function ifStep({ view: { conditions, hold, critical }, currency }: RuleDiagram): DiagramStep {
  const under = (heading: string, group: ViewGroup | null): ConditionBlock[] => {
    const shown = group && shownGroup(group);
    return shown ? [{ heading, group: shown }] : [];
  };
  const blocks: ConditionBlock[] = [
    { heading: null, group: shownGroup(conditions) },
    ...under('It stays open while', hold),
    ...under('It turns critical when', critical),
  ];
  return {
    id: 'if',
    label: 'If',
    lines: blocks
      .flatMap(({ heading, group }) => [...(heading ? [heading] : []), ...(group ? groupLines(group, currency) : [NO_CONDITION])])
      .map(plain),
    conditions: blocks,
  };
}

/** How many groups of conditions are inside each other in the rule, at most: a box needs more room for each. */
export const depthOf = (steps: readonly DiagramStep[]): number =>
  Math.max(0, ...steps.flatMap(({ conditions = [] }) => conditions.map(({ group }) => (group ? groupDepth(group) : 0))));

function approvalLines({ approval }: Pick<RuleDiagram, 'approval'>): StepLine[] {
  if (!approval) return [];
  return [
    plain(approval.to.length > 0 ? `Asks ${approval.to.join(', ')}` : 'Asks a person'),
    ...(approval.expiresIn ? [plain(`Waits up to ${durationLabel(approval.expiresIn)}`)] : []),
  ];
}

/**
 * `Raises the daily budget by 20%, stopping at 100 USD`: what the step does, in the words of the form. A budget, a bid cap and a target
 * CPA are money: with the account's `currency` they carry it.
 */
export function changeSentence({ type, by, stopsAt, amount, target }: DiagramChange, currency?: string): string {
  // Only the changes of one value: a budget that moves between campaigns, or a boosted post, is not a change of "the daily budget".
  const value = /^ads\.(?:change|set)_(budget|bid|target)$/.exec(type)?.[1];
  const what =
    value === 'budget'
      ? 'the daily budget'
      : value === 'bid'
        ? 'the bid cap'
        : value === 'target'
          ? `the target ${(target ?? '').toUpperCase()}`.trim()
          : null;
  const money = currency && (value === 'budget' || value === 'bid' || (value === 'target' && target === 'cpa'));
  const shown = (number: number) => (money ? formatExactAmount({ value: number, currency }) : String(number));
  if (what && amount !== undefined) return `Sets ${what} to ${shown(amount)}`;
  const [, sign, percent] = /^([+-])(\d+(?:\.\d+)?)%$/.exec(by ?? '') ?? [];
  if (what && sign)
    return `${sign === '+' ? 'Raises' : 'Lowers'} ${what} by ${percent}%${stopsAt === undefined ? '' : `, stopping at ${shown(stopsAt)}`}`;
  if (type === 'ads.pause') return 'Pauses what matches';
  if (type === 'ads.activate') return 'Turns on what matches';
  if (type === 'ads.reallocate_budget') return 'Moves daily budget between what matches';
  if (type === 'ads.boost_post') return 'Boosts the post, which spends money';
  return changeLabel(type);
}

/** How long a rule waits, in words. Null when it does not wait: a wait of 0 says nothing. */
const waitOf = (cooldown: string | undefined): string | null =>
  cooldown && Number.parseFloat(cooldown) > 0 ? durationLabel(cooldown) : null;

function limitLines({ cooldown, maxChangesPerDay, maxChangesPerObject }: DiagramLimits): StepLine[] {
  const wait = waitOf(cooldown);
  return [
    ...(maxChangesPerDay === undefined ? [] : [plain(`At most ${times(maxChangesPerDay)} a day`)]),
    ...(maxChangesPerObject === undefined ? [] : [plain(`At most ${times(maxChangesPerObject)} of each one in all`)]),
    ...(wait ? [plain(`${wait} before the same one changes again`)] : []),
  ];
}

function changeLines({ changes, approval, limits, currency }: RuleDiagram): StepLine[] {
  return [
    ...changes.map((change) => plain(changeSentence(change, currency))),
    ...(approval ? [] : [{ text: 'Changes ads without asking', tone: 'warning' as const }]),
    ...(limits ? limitLines(limits) : []),
  ];
}

/** A rule that only alerts says so, and how long it waits before it alerts about the same one again: nothing when it does not wait. */
function alertLines({ changes, limits }: RuleDiagram): StepLine[] {
  const wait = waitOf(limits?.cooldown);
  return [
    plain('Sends an alert'),
    ...(changes.length > 0 ? [] : [plain('Never changes your ads')]),
    ...(changes.length === 0 && wait ? [plain(`Waits ${wait} before it alerts about the same one again`)] : []),
  ];
}

/**
 * The boxes of a rule, from the first check to the last step, each only if the rule has it. The last box says what the rule really
 * does: a rule with no change never touches the ads.
 */
export function diagramSteps({
  diagram,
  platform,
  timeZone,
}: {
  diagram: RuleDiagram;
  platform: MadisonPlatform;
  timeZone: string;
}): DiagramStep[] {
  const changes = diagram.changes.length > 0;
  return [
    { id: 'trigger', label: 'Trigger', lines: triggerLines({ diagram, timeZone }) },
    { id: 'about', label: 'Applies to', lines: aboutLines(diagram), platform },
    { ...ifStep(diagram), currency: diagram.currency },
    ...(changes && diagram.approval ? [{ id: 'approval' as const, label: 'Ask for approval', lines: approvalLines(diagram) }] : []),
    ...(changes ? [{ id: 'change' as const, label: 'Change', lines: changeLines(diagram) }] : []),
    ...(diagram.notifies ? [{ id: 'alert' as const, label: 'Send a notification', lines: alertLines(diagram) }] : []),
    ...(!changes && !diagram.notifies
      ? [{ id: 'nothing' as const, label: 'No action', lines: [plain('This rule has no step that does anything')] }]
      : []),
  ];
}

/** What a screen reader says for a box. */
export const stepSpeech = ({ label, lines }: DiagramStep) => `${label}: ${lines.map(({ text }) => text).join('. ')}.`;

/**
 * The rule in one line for a list: the conditions of its "If" box, without the "stays open" and "turns critical" parts. A group inside
 * stays in brackets, as in the rule builder's own summary.
 */
export const ruleSummary = ({ view: { conditions }, currency }: RuleDiagram): string =>
  groupLines(conditions, currency).join(' · ') || NO_CONDITION;
