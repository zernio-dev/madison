import { describe, expect, it } from 'vitest';

import { madisonAccounts } from '../config';
import { madisonRules } from '../rules/definitions';
import { covers, triggersOf } from '../user-rules/starter-cover';
import { STARTER_RULES } from '../user-rules/starter-rules';

/** The check, or the variant of it, that is named here hides these starters. */
type Table = Record<string, string[]>;

/** Every starter rule against every check of Madison and each of its variants, on each platform, with the conditions that `change` gives. */
const tableOf = (change: (conditions: unknown) => unknown = (conditions) => conditions): Table => {
  const found: Record<string, Set<string>> = {};
  for (const config of madisonAccounts())
    for (const { checkKey, variant, body } of madisonRules(config))
      for (const starter of STARTER_RULES)
        if (covers({ starter, check: { ...body, conditions: change(body.conditions) } }))
          (found[`${config.platform} ${checkKey}${variant ? ` (${variant})` : ''}`] ??= new Set()).add(starter.key);
  return Object.fromEntries(Object.entries(found).map(([check, keys]) => [check, [...keys].sort()]));
};

describe('covers', () => {
  // A check that is named here takes a suggestion from every person: a choice to make on purpose.
  it('hides no starter behind a check of Madison', () => {
    expect(tableOf()).toEqual({});
  });

  it('hides three without the minimums of the checks: the minimums alone are what keeps them suggested', () => {
    const withoutGuards = (conditions: unknown) => ({ any: triggersOf(conditions).map(({ main }) => main) });
    expect(tableOf(withoutGuards)).toEqual({
      'google cpc-drift': ['cpc-high'],
      'google conversion-health': ['no-conversions'],
      'google zero-delivery': ['delivery-stopped'],
      'meta cpc-drift': ['cpc-high'],
      'meta conversion-health': ['no-conversions'],
      'meta zero-delivery': ['delivery-stopped'],
    });
  });

  it('reads each branch of an any group as a way to alert, and the first condition of an all group as what it watches', () => {
    const silent = { metric: 'impressions', window: 'last_3h', op: '<=' };
    const spent = { metric: 'spend', window: 'last_3h', op: '>=' };
    const dead = { metric: 'impressions', window: 'yesterday', op: '<=' };
    expect(triggersOf({ any: [{ all: [silent, { any: [spent] }] }, dead] })).toEqual([
      { main: silent, guards: [spent] },
      { main: dead, guards: [] },
    ]);
  });

  it('is not met by a check with a minimum that the starter does not ask for', () => {
    const clicks = (value: number, more: Record<string, unknown> = {}) => ({
      metric: 'clicks',
      window: 'yesterday',
      op: '>=' as const,
      value,
      ...more,
    });
    const cpc = { metric: 'cpc', window: 'yesterday', op: '>=' as const, value: 1 };
    const starter = { level: 'campaign' as const, conditions: [cpc, clicks(20)] };
    const check = (...guards: unknown[]) => ({ level: 'campaign', conditions: { all: [cpc, ...guards] } });
    expect(covers({ starter, check: check() })).toBe(true);
    // The starter needs 20 clicks as well: a check that needs no more than that is not silent where the starter alerts.
    expect(covers({ starter, check: check(clicks(20)) })).toBe(true);
    expect(covers({ starter, check: check(clicks(21)) })).toBe(false);
    expect(covers({ starter, check: check(clicks(20, { of: 'usual' })) })).toBe(false);
    expect(covers({ starter, check: check({ metric: 'spend', window: 'yesterday', op: '>=', value: 5 }) })).toBe(false);
    expect(covers({ starter, check: check({ any: [clicks(50), clicks(60)] }) })).toBe(false);
  });

  it('needs the same metric, direction, kind of window and level', () => {
    const spendUp = { level: 'campaign' as const, conditions: [{ metric: 'spend', window: 'yesterday', op: '>=' as const, value: 1 }] };
    const check = (leaf: Record<string, unknown>, level = 'campaign') => ({ level, conditions: { all: [leaf] } });
    expect(covers({ starter: spendUp, check: check({ metric: 'spend', window: 'yesterday', op: '>' }) })).toBe(true);
    expect(covers({ starter: spendUp, check: check({ metric: 'spend', window: 'yesterday', op: '<=' }) })).toBe(false);
    expect(covers({ starter: spendUp, check: check({ metric: 'spend', window: 'today_so_far', op: '>=' }) })).toBe(false);
    expect(covers({ starter: spendUp, check: check({ metric: 'spend', window: 'yesterday', op: '>=' }, 'ad') })).toBe(false);
    expect(covers({ starter: spendUp, check: check({ metric: 'cpc', window: 'yesterday', op: '>=' }) })).toBe(false);
  });

  it('needs a check that alerts no later than the starter, when both have a plain limit', () => {
    const at90 = { level: 'campaign' as const, conditions: [{ metric: 'budget_used', window: 'today', op: '>=' as const, value: 90 }] };
    const at = (value: number, compareTo?: string) => ({
      level: 'campaign',
      conditions: { all: [{ metric: 'budget_used', window: 'today', op: '>=', value, ...(compareTo && { compareTo }) }] },
    });
    expect(covers({ starter: at90, check: at(200) })).toBe(false);
    expect(covers({ starter: at90, check: at(80) })).toBe(true);
    // 2 times the usual is not 2%: the limits do not compare.
    expect(covers({ starter: at90, check: at(200, 'usual') })).toBe(true);
  });

  it('is not met by a check of the campaigns that changed a few days ago only', () => {
    const starter = { level: 'campaign' as const, conditions: [{ metric: 'cpc', window: 'yesterday', op: '>' as const, value: 1 }] };
    const check = (field: string, op: string) => ({
      level: 'campaign',
      conditions: { all: [{ metric: 'cpc', window: 'yesterday', op: '>=', value: 1 }] },
      filters: [{ field, op }],
    });
    for (const field of ['days_since_change', 'days_since_goal_change']) {
      expect(covers({ starter, check: check(field, '<') })).toBe(false);
      expect(covers({ starter, check: check(field, '>=') })).toBe(true);
    }
  });
});
