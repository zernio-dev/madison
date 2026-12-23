import type { Problem } from '@madison/core/madison';
import { formatMoney, formatNumber } from '@madison/core/madison/format';

export interface ComparisonBar {
  label: string;
  value: number;
  text: string;
}

export interface Comparison {
  /** What is measured, such as the cost per click. */
  title: string;
  /** How many times the reference it is, such as `3.1x`. */
  ratio: string;
  now: ComparisonBar;
  reference: ComparisonBar;
}

/**
 * The two numbers of each check that says one: what it read, and what that is held against. Both amounts are rounded, so `ratio` names
 * the times that the check itself read, as the headline says them.
 */
const PAIRS: Array<{ title: string; now: string; reference: string; referenceLabel: string; ratio?: string; money: boolean }> = [
  {
    title: 'Spend so far today',
    now: 'spentSoFar',
    reference: 'baselineSoFar',
    referenceLabel: 'Usual by now',
    ratio: 'ratio',
    money: true,
  },
  { title: 'Cost per click', now: 'cpc', reference: 'usualCpc', referenceLabel: 'Usual', ratio: 'ratio', money: true },
  { title: 'Ads per person a week', now: 'averageFrequency', reference: 'cap', referenceLabel: 'Limit', money: false },
];

/** What a problem measured beside what is usual, to draw; null for a check with nothing to hold its number against. */
export function comparisonOf({ evidence, currency }: Pick<Problem, 'evidence' | 'currency'>): Comparison | null {
  for (const { title, now, reference, referenceLabel, ratio, money } of PAIRS) {
    const [value, usual] = [evidence[now], evidence[reference]];
    if (typeof value !== 'number' || typeof usual !== 'number' || usual <= 0) continue;
    const times = ratio ? evidence[ratio] : undefined;
    const text = (amount: number) => (money ? formatMoney({ value: amount, currency }) : formatNumber(amount));
    return {
      title,
      ratio: `${(typeof times === 'number' ? times : value / usual).toFixed(1)}x`,
      now: { label: 'Now', value, text: text(value) },
      reference: { label: referenceLabel, value: usual, text: text(usual) },
    };
  }
  return null;
}
