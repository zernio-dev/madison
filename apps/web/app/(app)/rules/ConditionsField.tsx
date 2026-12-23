'use client';

import { useRef, useState, type ReactNode } from 'react';
import { isCalendarMetric, isHourlyWindow } from '@madison/core/ad-rules/schemas';
import {
  conditionLeaves,
  customWindow,
  customWindowDays,
  isConditionGroup,
  isRankOperator,
  MAX_CONDITIONS,
  MAX_GROUP_DEPTH,
  RULE_COMPARISONS,
  type RuleMatch,
  type RuleOptions,
} from '@madison/core/madison/user-rules/contract';
import { Button } from '@/components/ui/button';
import { Boxes, Plus, X } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SelectField } from '@/components/ui/select';
import { MATCH_WORDS, MatchBar } from '@/components/rule-diagram/MatchBar';
import { cn } from '@/libs/utils/cn';
import {
  type ConditionGroupValues,
  type ConditionItemValues,
  type ConditionValues,
  fitsTogether,
  isDaysAgo,
  newCondition,
  newGroup,
} from './rule-form';
import { COMPARISONS, comparedToLabel, metricLabel, windowLabel } from './rule-words';

/**
 * The conditions of a rule as Zernio's rule builder lays them out: each group has a bar down its side that says AND or OR, a line that
 * switches it, its conditions, and the groups inside it, each a bar of its own, down to Zernio's depth. A rule of one condition has no
 * bar: there is nothing to join.
 */

/** The choice of days a person writes, and the days it starts with. */
const DAYS_AGO = 'days_ago';
const NEW_DAYS_AGO = '14_to_8_days_ago';
/** The choice of a value of its own, not compared to anything. */
const AS_A_NUMBER = 'number';
const NOW = 'now';
/** The count shows from here on, so that the add buttons that stop working are no surprise. */
const COUNT_FROM = MAX_CONDITIONS - 2;

const otherMatch = (match: RuleMatch): RuleMatch => (match === 'all' ? 'any' : 'all');
const SWITCH: Record<RuleMatch, string> = { all: 'switch to any', any: 'switch to all' };

/** A saved value that the list does not offer, such as days a person wrote in Zernio, stays in the list until someone picks another. */
const withCurrent = (offered: readonly string[], current: string) =>
  offered.includes(current) || current === '' ? [...offered] : [current, ...offered];

function Choice({
  label,
  value,
  values,
  labelOf,
  onChange,
  disabled,
  className,
}: {
  label: string;
  value: string;
  values: readonly string[];
  labelOf: (value: string) => string;
  onChange: (value: string) => void;
  disabled: boolean;
  className: string;
}) {
  return (
    <SelectField
      aria-label={label}
      className={className}
      value={value}
      onValueChange={onChange}
      disabled={disabled}
      options={withCurrent(values, value).map((one) => ({ value: one, label: labelOf(one) }))}
    />
  );
}

/** `14_to_8_days_ago` as the two numbers that the inputs show, as typed. */
function daysAgoOf(window: string): { from: string; to: string } {
  const [, from = '', to = ''] = /^(\d*)_to_(\d*)_days_ago$/.exec(window) ?? [];
  return { from, to };
}

/** From so many days ago to so many days ago, both counted. */
function DaysAgo({
  label,
  window,
  onChange,
  disabled,
}: {
  label: string;
  window: string;
  onChange: (window: string) => void;
  disabled: boolean;
}) {
  const { from, to } = daysAgoOf(window);
  const set = (next: { from: string; to: string }) =>
    onChange(customWindow({ from: Number(next.from.replace(/\D/g, '') || 0), to: Number(next.to.replace(/\D/g, '') || 0) }));
  return (
    <span className="flex items-center gap-1 text-sm text-muted-foreground">
      from
      <Input
        aria-label={`${label}: from days ago`}
        inputMode="numeric"
        className="w-14"
        value={from}
        disabled={disabled}
        onChange={(event) => set({ from: event.target.value, to })}
      />
      to
      <Input
        aria-label={`${label}: to days ago`}
        inputMode="numeric"
        className="w-14"
        value={to}
        disabled={disabled}
        onChange={(event) => set({ from, to: event.target.value })}
      />
      <span className="whitespace-nowrap">days ago</span>
    </span>
  );
}

/**
 * A change of one field, and what it takes with it: a comparison or a usual value that no longer fits is dropped, as in Zernio. Days
 * that a person types (`typing`) drop nothing: "7 to 1" passes through "0 to 1" or "8 to 1" on its way to "8 to 2", and the check
 * before the save says what is wrong with the days they end with.
 */
function changed(condition: ConditionValues, edit: Partial<ConditionValues>, typing = false): ConditionValues {
  const next = { ...condition, ...edit };
  if (isCalendarMetric(next.metric)) Object.assign(next, { window: 'today', compareTo: undefined, of: undefined });
  if (isCalendarMetric(next.metric) && isRankOperator(next.op)) next.op = '>=';
  if (isRankOperator(next.op)) Object.assign(next, { compareTo: undefined, of: undefined });
  const halfTyped = [next.window, next.compareTo ?? ''].some((one) => isDaysAgo(one) && !customWindowDays(one));
  // Only an edit that breaks a condition that fitted drops what no longer fits: one that did not fit already keeps it, for the check
  // before the save to name, so that nothing the rule reads is lost without a word.
  return typing || halfTyped || !fitsTogether(condition) || fitsTogether(next) ? next : { ...next, compareTo: undefined, of: undefined };
}

function ConditionRow({
  name,
  condition,
  level,
  removable,
  onChange,
  onRemove,
  opened,
  disabled,
}: {
  name: string;
  condition: ConditionValues;
  level: RuleOptions['levels'][number] | undefined;
  removable: boolean;
  onChange: (condition: ConditionValues) => void;
  onRemove: () => void;
  opened: Opened;
  disabled: boolean;
}) {
  // Reading the usual value or comparing with something is rare: it stays folded until a person asks for it, or the rule has it.
  const set = (edit: Partial<ConditionValues>, typing = false) => onChange(changed(condition, edit, typing));
  const calendar = isCalendarMetric(condition.metric);
  const rank = isRankOperator(condition.op);
  const comparable = !rank && !calendar;
  const showCompare = comparable && (opened.has(condition) || condition.compareTo !== undefined || condition.of !== undefined);
  const fits = (edit: Partial<ConditionValues>) => fitsTogether({ ...condition, ...edit });

  const metrics = (level?.metrics ?? []).filter((metric) => !isHourlyWindow(condition.window) || fits({ metric }));
  const daysAgo = isDaysAgo(condition.window);
  const windows = [...(level?.windows ?? []), ...(level?.customWindows || daysAgo ? [DAYS_AGO] : [])];
  const operators = calendar ? [...RULE_COMPARISONS] : (level?.operators ?? [...RULE_COMPARISONS]);
  const compareDays = condition.compareTo !== undefined && isDaysAgo(condition.compareTo);
  const comparisons = [
    AS_A_NUMBER,
    ...(level?.compareTo ?? []),
    ...(level?.compareWindows ? [...(level.windows ?? []).filter((window) => !isHourlyWindow(window)), DAYS_AGO] : []),
  ].filter((one) => one === AS_A_NUMBER || fits({ of: undefined, compareTo: one === DAYS_AGO ? NEW_DAYS_AGO : one }));
  const usualFits = level?.compareTo.includes('usual') && fits({ compareTo: undefined, of: 'usual' });

  return (
    <div role="group" aria-label={name} data-condition-row className="@container min-w-0 rounded-md border border-border bg-card p-2">
      {/* One row: what, the sign, the value, the time. In a narrow place, such as a phone, it takes three. Tab goes to the remove button last. */}
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2 @xl:grid-cols-[minmax(0,1.6fr)_9rem_6rem_minmax(0,1fr)_auto]">
        <Choice
          label={`${name}: metric`}
          value={condition.metric}
          values={metrics}
          labelOf={metricLabel}
          onChange={(metric) => set({ metric })}
          disabled={disabled}
          className="col-span-2 min-w-0 @xl:col-span-1"
        />
        <Choice
          label={`${name}: comparison`}
          value={condition.op}
          values={operators}
          labelOf={(op) => capital(COMPARISONS[op as ConditionValues['op']] ?? op)}
          onChange={(op) => set({ op: op as ConditionValues['op'] })}
          disabled={disabled}
          className="min-w-0"
        />
        <Input
          type="number"
          min={rank ? 1 : 0}
          step={rank ? 1 : 'any'}
          aria-label={`${name}: value`}
          className={cn('col-span-2 min-w-0', calendar ? '@xl:col-span-2' : '@xl:col-span-1')}
          placeholder={rank ? 'How many' : condition.compareTo === 'usual_deviation' ? '3' : condition.compareTo ? '1.3' : 'Value'}
          disabled={disabled}
          value={condition.value ?? ''}
          onChange={(event) => set({ value: event.target.value === '' ? null : Number(event.target.value) })}
        />
        {calendar ? null : (
          <Choice
            label={`${name}: days`}
            value={daysAgo ? DAYS_AGO : condition.window}
            values={windows}
            labelOf={(window) => (window === DAYS_AGO ? 'Custom days' : capital(windowLabel(window)))}
            onChange={(window) => set({ window: window === DAYS_AGO ? NEW_DAYS_AGO : window })}
            disabled={disabled}
            className="col-span-3 min-w-0 @xl:col-span-1"
          />
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="col-start-3 row-start-1 shrink-0 @xl:col-start-5"
          aria-label={`Remove ${name.toLowerCase()}`}
          disabled={disabled || !removable}
          onClick={onRemove}
        >
          <X aria-hidden />
        </Button>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 *:mt-2">
        {daysAgo && !calendar ? (
          <DaysAgo label={`${name}: days`} window={condition.window} onChange={(window) => set({ window }, true)} disabled={disabled} />
        ) : null}
        {showCompare && condition.compareTo === undefined && (usualFits || condition.of) ? (
          <Choice
            label={`${name}: reads`}
            value={condition.of ?? NOW}
            values={[NOW, 'usual']}
            labelOf={(one) => (one === NOW ? 'Now' : 'Usually')}
            onChange={(one) => set({ of: one === NOW ? undefined : 'usual' })}
            disabled={disabled}
            className="w-28"
          />
        ) : null}
        {/* A rule written elsewhere can have both a usual value and a comparison, which do not go together: both show, to fix. */}
        {showCompare && (!condition.of || condition.compareTo !== undefined) ? (
          <>
            <Choice
              label={`${name}: compared to`}
              value={compareDays ? DAYS_AGO : (condition.compareTo ?? AS_A_NUMBER)}
              values={comparisons}
              labelOf={(one) => (one === AS_A_NUMBER ? 'As a number' : one === DAYS_AGO ? '× custom days' : comparedToLabel(one))}
              onChange={(one) => set({ compareTo: one === AS_A_NUMBER ? undefined : one === DAYS_AGO ? NEW_DAYS_AGO : one })}
              disabled={disabled}
              className="w-64 max-w-full"
            />
            {compareDays ? (
              <DaysAgo
                label={`${name}: compared to`}
                window={condition.compareTo as string}
                onChange={(compareTo) => set({ compareTo }, true)}
                disabled={disabled}
              />
            ) : null}
          </>
        ) : null}
        {comparable && !showCompare ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            title="Compare with its usual value or other days, or read its usual value"
            disabled={disabled}
            onClick={() => opened.open(condition)}
          >
            Compare with…
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** The groups inside a group, at every level. */
const groupsIn = (group: ConditionGroupValues): number =>
  group.conditions.reduce((sum, item) => sum + (isConditionGroup(item) ? 1 + groupsIn(item) : 0), 0);

const capital = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/**
 * The conditions whose "Compare with…" a person opened. It is the form's own state, not the rule's, so it is not in the form's values
 * (an opened fold is no change to save). It follows the condition, not its place: a row removed above does not move it.
 */
interface Opened {
  has: (condition: ConditionValues) => boolean;
  open: (condition: ConditionValues) => void;
  /** An edit makes a new condition: it stays open. */
  carry: (from: ConditionValues, to: ConditionValues) => void;
}

/** One group: the bar, the line that switches it, its items in their order, and the buttons that add to it. */
function GroupBars({
  group,
  depth,
  name,
  room,
  numbers,
  onChange,
  onRemove,
  options,
  levelName,
  opened,
  disabled,
}: {
  group: ConditionGroupValues;
  depth: number;
  /** "Conditions" for the rule's own list, "Group 2" for the second group. */
  name: string;
  /** How many conditions can still be added to the rule. */
  room: number;
  /** How many conditions and groups come before this group's items, over the whole rule in the order a person reads them. */
  numbers: { condition: number; group: number };
  onChange: (group: ConditionGroupValues) => void;
  onRemove?: () => void;
  options: RuleOptions | undefined;
  levelName: string;
  opened: Opened;
  disabled: boolean;
}) {
  const level = options?.levels.find((one) => one.level === levelName);
  const items = group.conditions;
  const single = depth === 1 && items.length === 1 && !isConditionGroup(items[0]);
  const update = (index: number, item: ConditionItemValues) =>
    onChange({ ...group, conditions: items.map((one, at) => (at === index ? item : one)) });
  const remove = (index: number) => onChange({ ...group, conditions: items.filter((_, at) => at !== index) });
  const add = (item: ConditionItemValues) => onChange({ ...group, conditions: [...items, item] });
  // The rule's own list keeps one condition, unless a group beside it holds others; a group inside can be emptied, and is then left out.
  const removable = depth > 1 || items.length > 1;

  const counted = { ...numbers };
  const rows: ReactNode[] = items.map((item, index) => {
    if (isConditionGroup(item)) {
      counted.group += 1;
      const inside = { ...counted };
      counted.condition += conditionLeaves(item.conditions).length;
      counted.group += groupsIn(item);
      return (
        <GroupBars
          key={index}
          group={item}
          depth={depth + 1}
          name={`Group ${inside.group}`}
          room={room}
          numbers={inside}
          onChange={(changedGroup) => update(index, changedGroup)}
          onRemove={() => remove(index)}
          options={options}
          levelName={levelName}
          opened={opened}
          disabled={disabled}
        />
      );
    }
    counted.condition += 1;
    return (
      <ConditionRow
        key={index}
        name={`Condition ${counted.condition}`}
        condition={item}
        level={level}
        removable={removable}
        onChange={(condition) => {
          opened.carry(item, condition);
          update(index, condition);
        }}
        onRemove={() => remove(index)}
        opened={opened}
        disabled={disabled}
      />
    );
  });

  return (
    <div role="group" aria-label={name} className="flex min-w-0 items-stretch gap-2">
      {single ? null : (
        <MatchBar match={group.match}>
          {onRemove ? (
            <button
              type="button"
              aria-label={`Remove ${name.toLowerCase()}`}
              title={`Remove ${name.toLowerCase()}`}
              disabled={disabled}
              onClick={onRemove}
              className="p-1 text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </MatchBar>
      )}
      <div className={cn('flex min-w-0 flex-1 flex-col gap-2', !single && 'py-1')}>
        {single ? null : (
          <p className="text-sm text-muted-foreground">
            {MATCH_WORDS[group.match].says} ·{' '}
            <button
              type="button"
              aria-label={`${name}: ${SWITCH[group.match]}`}
              disabled={disabled}
              onClick={() => onChange({ ...group, match: otherMatch(group.match) })}
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground disabled:opacity-50"
            >
              {SWITCH[group.match]}
            </button>
          </p>
        )}
        {rows}
        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ml-2 text-muted-foreground"
            aria-label={depth === 1 ? 'Add a condition' : `Add a condition to ${name.toLowerCase()}`}
            disabled={disabled || room < 1}
            onClick={() => add(newCondition(options, levelName))}
          >
            <Plus aria-hidden /> Add a condition
          </Button>
          {depth < MAX_GROUP_DEPTH ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              aria-label={depth === 1 ? 'Add a group' : `Add a group to ${name.toLowerCase()}`}
              title={
                group.match === 'all'
                  ? 'A set of conditions where one is enough, such as a low CTR or a high CPC'
                  : 'A set of conditions that must all be true together'
              }
              disabled={disabled || room < 2}
              onClick={() => add(newGroup(options, levelName, group.match))}
            >
              <Boxes aria-hidden /> Add a group
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** The rule's conditions: its own list joined by `match`, with groups inside. */
export function ConditionsField({
  match,
  value,
  onChange,
  options,
  level,
  disabled,
}: {
  match: RuleMatch;
  value: ConditionItemValues[];
  onChange: (conditions: { match: RuleMatch; conditions: ConditionItemValues[] }) => void;
  options: RuleOptions | undefined;
  level: string;
  disabled: boolean;
}) {
  const total = conditionLeaves(value).length;
  const openedSet = useRef(new WeakSet<ConditionValues>());
  const [, redraw] = useState(0);
  const opened: Opened = {
    has: (condition) => openedSet.current.has(condition),
    open: (condition) => {
      openedSet.current.add(condition);
      redraw((count) => count + 1);
    },
    carry: (from, to) => {
      if (openedSet.current.has(from)) openedSet.current.add(to);
    },
  };
  return (
    <div className="flex flex-col gap-2">
      <GroupBars
        group={{ match, conditions: value }}
        depth={1}
        name="Conditions"
        room={MAX_CONDITIONS - total}
        numbers={{ condition: 0, group: 0 }}
        onChange={onChange}
        options={options}
        levelName={level}
        opened={opened}
        disabled={disabled}
      />
      {total >= COUNT_FROM ? (
        <p className="text-xs text-muted-foreground">
          {total} of {MAX_CONDITIONS} conditions{total >= MAX_CONDITIONS ? ': the most a rule can check' : ''}
        </p>
      ) : null}
    </div>
  );
}
