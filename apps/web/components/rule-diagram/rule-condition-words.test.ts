import { describe, expect, it } from 'vitest';
import {
  AD_RULE_HOURLY_WINDOWS,
  AD_RULE_METRICS,
  AD_RULE_OPERATORS,
  AD_RULE_WINDOWS,
  adRuleConditionSchema,
} from '@madison/core/ad-rules/schemas';
import type { ViewGroup, ViewLeaf } from '@madison/core/madison/setup/rule-view';
import { RULE_COMPARED_TO, RULE_OPERATORS } from '@madison/core/madison/user-rules/contract';
import { conditionWords, groupDepth, groupOfDraft, shownGroup } from './rule-condition-words';

const CPC: ViewLeaf = { metric: 'cpc', window: 'today', op: '>', value: 2 };
/** The row as a person reads it: the spaces that hold a number to its word are plain spaces here. */
const row = (leaf: Partial<ViewLeaf>, currency?: string) => {
  const { text, time } = conditionWords({ ...CPC, ...leaf }, currency);
  return `${text}${time === null ? '' : ` | ${time}`}`.replace(/\u00a0/g, ' ');
};

const TIMES = {
  today: 'Today',
  yesterday: 'Yesterday',
  last_3d: 'Last 3 days',
  last_7d: 'Last 7 days',
  last_14d: 'Last 14 days',
  last_30d: 'Last 30 days',
  this_month: 'This month',
  last_month: 'Last month',
  last_complete_hour: 'Last complete hour',
  last_3h: 'Last 3 hours',
  today_so_far: 'Today so far',
};

describe('conditionWords', () => {
  it('has a text for each operator of Zernio, with a number, a money amount and a multiple', () => {
    const texts: Record<string, [number: string, money: string, multiple: string]> = {
      '>': ['Clicks > 5', 'CPC > 5 USD', 'CPC > 5 × usual'],
      '>=': ['Clicks ≥ 5', 'CPC ≥ 5 USD', 'CPC ≥ 5 × usual'],
      '<': ['Clicks < 5', 'CPC < 5 USD', 'CPC < 5 × usual'],
      '<=': ['Clicks ≤ 5', 'CPC ≤ 5 USD', 'CPC ≤ 5 × usual'],
      // Zernio takes no comparison with a rank, so there is no multiple of one.
      top: ['Clicks in the top 5', 'CPC in the top 5', ''],
      bottom: ['Clicks in the bottom 5', 'CPC in the bottom 5', ''],
    };
    expect(Object.keys(texts).sort()).toEqual([...AD_RULE_OPERATORS].sort());
    expect([...RULE_OPERATORS].sort()).toEqual([...AD_RULE_OPERATORS].sort());
    for (const op of AD_RULE_OPERATORS) {
      const [number, money, multiple] = texts[op];
      expect(row({ metric: 'clicks', op, value: 5 }, 'USD')).toBe(`${number} | Today`);
      expect(row({ op, value: 5 }, 'USD')).toBe(`${money} | Today`);
      if (multiple) expect(row({ op, value: 5, compareTo: 'usual' }, 'USD')).toBe(`${multiple} | Today`);
    }
  });

  it('says "= 0" for "at most 0" only where nothing can be below 0', () => {
    const zero = (metric: string, more: Partial<ViewLeaf> = {}) => row({ metric, op: '<=', value: 0, ...more }, 'USD');
    expect(zero('impressions')).toBe('Impressions = 0 | Today');
    expect(zero('spend')).toBe('Spend = 0 USD | Today');
    expect(zero('conversions', { of: 'usual' })).toBe('Usual conversions = 0 | Today');
    // A result of the customer's own can be a loss, and a multiple is not a count.
    expect(zero('result:profit')).toBe('result:profit ≤ 0 | Today');
    expect(zero('spend', { compareTo: 'usual' })).toBe('Spend ≤ 0 × usual | Today');
    // Every other operator, and every other value, keeps its sign.
    expect(row({ metric: 'spend', op: '>=', value: 0 })).toBe('Spend ≥ 0 | Today');
    expect(row({ metric: 'spend', op: '<', value: 0 })).toBe('Spend < 0 | Today');
    expect(row({ metric: 'spend', op: '<=', value: 0.5 })).toBe('Spend ≤ 0.5 | Today');
  });

  it('has a name for each metric of Zernio, and puts its unit on the number', () => {
    for (const metric of AD_RULE_METRICS) expect(row({ metric, value: 1000 }), metric).toMatch(/^[A-Z][A-Za-z ]+ > 1,000%?( \| Today)?$/);
    expect(row({ metric: 'ctr', op: '<', value: 0.5 })).toBe('CTR < 0.5% | Today');
    expect(row({ metric: 'search_budget_lost_impression_share', value: 20 })).toBe('Search share lost to budget > 20% | Today');
    // A multiple of a percent is not a percent.
    expect(row({ metric: 'ctr', op: '<', value: 0.5, compareTo: 'usual' })).toBe('CTR < 0.5 × usual | Today');
    expect(row({ metric: 'ctr', op: 'bottom', value: 5 })).toBe('CTR in the bottom 5 | Today');
    // The day of the month has no time of its own.
    expect(row({ metric: 'day_of_month', op: '>=', value: 15 })).toBe('Day of the month ≥ 15');
  });

  it('has words for each comparison and each time of Zernio', () => {
    const multiples: Record<(typeof RULE_COMPARED_TO)[number], string> = {
      usual: '2 × usual',
      usual_deviation: '2 usual deviations from usual',
      previous_period: '2 × the days before',
      campaign: '2 × its campaign',
    };
    // The words of Zernio's own list, not of Madison's copy: a new one fails here until it has a text.
    const words = adRuleConditionSchema.shape.compareTo.unwrap().options.flatMap((one) => ('values' in one ? [...one.values] : []));
    expect(words.map(String).sort()).toEqual([...RULE_COMPARED_TO].sort());
    for (const compareTo of RULE_COMPARED_TO) expect(row({ compareTo })).toBe(`CPC > ${multiples[compareTo]} | Today`);
    expect(row({ compareTo: 'last_7d' })).toBe('CPC > 2 × its value over the last 7 days | Today');
    expect(row({ compareTo: 'last_month' })).toBe('CPC > 2 × its value last month | Today');
    expect(row({ compareTo: 'yesterday' })).toBe('CPC > 2 × its value yesterday | Today');
    expect(row({ compareTo: '14_to_8_days_ago', window: 'last_3h' })).toBe('CPC > 2 × its value 14 to 8 days ago | Last 3 hours');
    // A window of one day names that day once.
    expect(row({ compareTo: '12_to_2_days_ago', window: '2_to_2_days_ago' })).toBe('CPC > 2 × its value 12 to 2 days ago | 2 days ago');
    expect(row({ compareTo: '1_to_1_days_ago', window: 'last_3h' })).toBe('CPC > 2 × its value 1 day ago | Last 3 hours');
    const times = Object.fromEntries(
      [...AD_RULE_WINDOWS, ...AD_RULE_HOURLY_WINDOWS].map((window) => [window, row({ window }).split(' | ')[1]]),
    );
    expect(times).toEqual(TIMES);
  });

  it('says "per day" where Zernio compares the average of a day', () => {
    const spend = { metric: 'spend', window: 'last_3d', value: 1.5 };
    expect(row({ ...spend, compareTo: 'last_7d' }, 'USD')).toBe('Spend per day > 1.5 × its value over the last 7 days | Last 3 days');
    expect(conditionWords({ ...CPC, ...spend, compareTo: 'last_7d' }).says).toBe(
      'Over the last 3 days, spend per day is above 1.5× its value over the last 7 days',
    );
    // A price is the same over a day and over a week, and the other comparisons are of the same length.
    expect(row({ ...spend, metric: 'cpa', compareTo: 'last_7d' })).toBe('CPA > 1.5 × its value over the last 7 days | Last 3 days');
    for (const compareTo of ['usual', 'campaign', 'previous_period']) expect(row({ ...spend, compareTo })).not.toContain('per day');
  });

  it("keeps Zernio's own words for what Madison does not know, and leaves nothing out", () => {
    expect(conditionWords({ unknown: 'spend != 5, window today' })).toEqual({
      text: 'spend != 5, window today',
      time: null,
      says: 'spend != 5, window today',
    });
    expect(row({ metric: 'result:sales', more: 'model first_touch' })).toBe('result:sales > 2 | Today · model first_touch');
    expect(conditionWords({ ...CPC, more: 'model first_touch' }).says).toBe('Today, CPC is above 2 (model first_touch)');
    expect(row({ compareTo: 'account_average' })).toBe('CPC > 2 × account_average | Today');
    expect(conditionWords({ ...CPC, compareTo: 'account_average' }).says).toBe('Today, CPC is above 2× account_average');
  });

  it('holds each number to the words next to it, so that none stands alone on a line', () => {
    for (const leaf of [
      { metric: 'search_budget_lost_impression_share', value: 20 },
      { compareTo: '14_to_8_days_ago' },
      { op: 'top' as const, value: 3 },
      { metric: 'impressions', op: '>=' as const, value: 50, of: 'usual' },
    ]) {
      const { text } = conditionWords({ ...CPC, ...leaf }, 'USD');
      for (const part of text.split(' ')) expect(part, text).not.toMatch(/^[\d.,%×<>≤≥=\u00a0]+$/);
    }
  });

  it('has the full sentence for a screen reader', () => {
    expect(conditionWords({ metric: 'impressions', window: 'last_3h', op: '<=', value: 0 }).says).toBe(
      'Over the last 3 hours, impressions are at most 0',
    );
  });
});

describe('the groups that are drawn', () => {
  const [a, b, c] = [1, 2, 3].map((value): ViewLeaf => ({ ...CPC, value }));

  it('leaves out an empty group, and draws a group of one as the one thing in it', () => {
    expect(shownGroup({ match: 'all', items: [a, { match: 'any', items: [] }, { match: 'any', items: [b] }] })).toEqual({
      match: 'all',
      items: [a, b],
    });
    expect(shownGroup({ match: 'all', items: [{ match: 'any', items: [a, { match: 'all', items: [b, c] }] }] })).toEqual({
      match: 'any',
      items: [a, { match: 'all', items: [b, c] }],
    });
    expect(shownGroup({ match: 'all', items: [{ match: 'any', items: [] }] })).toBeNull();
  });

  it('counts the groups inside each other', () => {
    const inner: ViewGroup = { match: 'all', items: [b, c] };
    expect(groupDepth({ match: 'all', items: [a] })).toBe(0);
    expect(groupDepth(inner)).toBe(1);
    expect(groupDepth({ match: 'any', items: [a, { match: 'all', items: [a, { match: 'any', items: [b, c] }] }] })).toBe(3);
  });

  it('reads the conditions of the form', () => {
    expect(groupOfDraft({ match: 'any', conditions: [CPC, { match: 'all', conditions: [CPC, CPC] }] } as never)).toEqual({
      match: 'any',
      items: [CPC, { match: 'all', items: [CPC, CPC] }],
    });
  });
});
