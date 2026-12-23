import { z } from 'zod';
import type { ChangedValue } from './contract';

/** Zernio records the value a change moved under one of these keys, before in `previous` and after in `target`. */
const MONEY_KEYS = ['dailyBudget', 'bidAmount', 'targetCpa'];
const OTHER_KEYS = ['targetRoas', 'name'];

export const changedValuesSchema = z.object({
  previous: z.record(z.string(), z.unknown()).nullish(),
  target: z.record(z.string(), z.unknown()).nullish(),
});

const valueAt = (values: Record<string, unknown> | null | undefined, key: string) => {
  const value = values?.[key];
  return typeof value === 'number' || typeof value === 'string' ? value : null;
};

export function changedValueOf({ previous, target }: z.infer<typeof changedValuesSchema>): ChangedValue {
  const key = [...MONEY_KEYS, ...OTHER_KEYS].find((one) => valueAt(previous, one) !== null || valueAt(target, one) !== null);
  return key
    ? { from: valueAt(previous, key), to: valueAt(target, key), money: MONEY_KEYS.includes(key) }
    : { from: null, to: null, money: false };
}
