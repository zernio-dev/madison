import { describe, expect, it } from 'vitest';
import { sortRules } from './rule-order';

const names = (list: { name: string }[]) => list.map(({ name }) => name);
const byName = (item: { name: string; platform?: string }) => item;

describe('sortRules', () => {
  it('sorts by the number as a number, not as text: 1, 2, 11, 12', () => {
    const list = ['12 - (Google) L', '1 - (Google) A', '11 - (Google) K', '2 - (Google) B'].map((name) => ({ name }));
    expect(names(sortRules(list, byName))).toEqual(['1 - (Google) A', '2 - (Google) B', '11 - (Google) K', '12 - (Google) L']);
  });
  it('puts Google before Meta inside one number', () => {
    const list = ['2 - (Meta) B', '1 - (Meta) A', '2 - (Google) B', '1 - (Google) A', '11 - (Google) K'].map((name) => ({ name }));
    expect(names(sortRules(list, byName))).toEqual(['1 - (Google) A', '1 - (Meta) A', '2 - (Google) B', '2 - (Meta) B', '11 - (Google) K']);
  });
  it('uses the platform field of an item when it has one, and does not mind its case', () => {
    const list = [
      { name: '3 - Spend pace', platform: 'meta' },
      { name: '3 - Spend pace', platform: 'google' },
      { name: '1 - Spend pace', platform: 'Meta' },
    ];
    expect(sortRules(list, byName).map(({ platform }) => platform)).toEqual(['Meta', 'google', 'meta']);
  });
  it('puts other platforms after Meta, and a name with no platform last', () => {
    const list = ['1 - Plain', '1 - (TikTok) T', '1 - (Meta) M', '1 - (Google) G'].map((name) => ({ name }));
    expect(names(sortRules(list, byName))).toEqual(['1 - (Google) G', '1 - (Meta) M', '1 - (TikTok) T', '1 - Plain']);
  });
  it('leaves unnumbered names after the numbered ones, in the order they came', () => {
    const list = ['Zebra', '10 - (Google) X', 'Alpha', '9 - (Google) Y'].map((name) => ({ name }));
    expect(names(sortRules(list, byName))).toEqual(['9 - (Google) Y', '10 - (Google) X', 'Zebra', 'Alpha']);
  });
  it('keeps the order of equal items, does not change the list it is given, and takes an empty list', () => {
    const list = [{ name: '1 - (Google) b' }, { name: '1 - (Google) a' }];
    const before = [...list];
    expect(sortRules(list, byName)).toEqual(before);
    expect(list).toEqual(before);
    expect(sortRules([], byName)).toEqual([]);
  });
  it('does not take a number inside a name for the number of the rule', () => {
    const list = ['30-day spend drop', '2 - (Meta) B'].map((name) => ({ name }));
    expect(names(sortRules(list, byName))).toEqual(['2 - (Meta) B', '30-day spend drop']);
  });
});
