import type { RuleMatch } from '../types';

/** `usual` reads the window's usual value, `deviation` how many deviations of the usual the current value is, `campaign` its ratio to its campaign's. */
type Reading = 'current' | 'usual' | 'deviation' | 'campaign';
export type Read = (metric: string, window: string, reading?: Reading) => number | null;

type ConditionRead = RuleMatch['conditions'][number];

function readingOf({ of, compareTo }: ConditionRead): Reading {
  if (of === 'usual') return 'usual';
  if (compareTo === 'usual_deviation') return 'deviation';
  return compareTo === 'campaign' ? 'campaign' : 'current';
}

export const readConditions =
  (conditions: ConditionRead[]): Read =>
  (metric, window, reading = 'current') =>
    conditions.find((condition) => condition.metric === metric && condition.window === window && readingOf(condition) === reading)
      ?.actual ?? null;
