import { z } from 'zod';
import type { ChangedValue, OtherValue } from './contract';

/** Zernio records the value a change moved under one of these keys, before in `previous` and after in `target`. */
const MONEY_KEYS = ['dailyBudget', 'bidAmount', 'targetCpa'];
const OTHER_KEYS = ['targetRoas', 'name'];
/** The value that a type of change is about, by the last word of its name (`ads.set_bid`). Its label names only this one, or none. */
const KEYS_OF_TYPE: [word: string, keys: string[]][] = [
  ['budget', ['dailyBudget']],
  ['bid', ['bidAmount']],
  ['target', ['targetCpa', 'targetRoas']],
  ['name', ['name']],
  ['pause', []],
  ['activate', []],
];
const ownKeysOf = (type: string) => KEYS_OF_TYPE.find(([word]) => type.split(/[._]/).at(-1) === word)?.[1];

export const changedValuesSchema = z.object({
  previous: z.record(z.string(), z.unknown()).nullish(),
  target: z.record(z.string(), z.unknown()).nullish(),
});

const valueAt = (values: Record<string, unknown> | null | undefined, key: string) => {
  const value = values?.[key];
  return typeof value === 'number' || typeof value === 'string' ? value : null;
};

type ChangedValues = z.infer<typeof changedValuesSchema>;
type TypedValues = ChangedValues & { type: string };
/** Only for a type that Madison does not know it is any value: under a known label another value would be a false one. */
const mainKeyOf = ({ type, previous, target }: TypedValues) =>
  (ownKeysOf(type) ?? [...MONEY_KEYS, ...OTHER_KEYS]).find((one) => valueAt(previous, one) !== null || valueAt(target, one) !== null);

export function changedValueOf({ type, previous, target }: TypedValues): ChangedValue {
  const key = mainKeyOf({ type, previous, target });
  return key
    ? { from: valueAt(previous, key), to: valueAt(target, key), money: MONEY_KEYS.includes(key) }
    : { from: null, to: null, money: false };
}

/** Any value as text: a person who approves a change sees all that it holds, also what Madison does not know. */
const shownAt = (values: ChangedValues['target'], key: string) => {
  const value = values?.[key];
  if (value === undefined) return null;
  if (value === null) return 'none';
  return value === '' ? '""' : (valueAt(values, key) ?? JSON.stringify(value));
};

/** What a change holds next to `changedValueOf`. The main value is here too when the label does not name it, or when a side of it is empty or no plain value. */
export function otherValuesOf({ type, previous, target }: TypedValues): OtherValue[] {
  const main = mainKeyOf({ type, previous, target });
  const isSaid = (name: string) =>
    name === main &&
    ownKeysOf(type)?.includes(name) &&
    [previous, target].every((values) => values?.[name] === undefined || (valueAt(values, name) ?? '') !== '');
  return [...new Set([...Object.keys(previous ?? {}), ...Object.keys(target ?? {})])].flatMap((name) => {
    const [from, to] = [shownAt(previous, name), shownAt(target, name)];
    return isSaid(name) ? [] : [{ name, from, to, money: MONEY_KEYS.includes(name) }];
  });
}

/** The same value with the keys of each object in one order. */
const inOrder = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(inOrder);
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return entries.map(([key, inner]) => [key, inOrder(inner)]);
};

/** All that Zernio records of a change, whatever the order of its values. */
export const recordedValuesOf = ({ previous, target }: ChangedValues): unknown => [inOrder(previous ?? {}), inOrder(target ?? {})];
