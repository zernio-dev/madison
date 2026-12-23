/**
 * The starter rules: a short set of rules that Madison suggests on every ad account, on the Rules page. Each only sends an alert. A
 * person accepts or denies each one; nothing is saved without that click (rule-suggestions.ts). To add one, add an entry here: the
 * suggestions skip it on a platform whose catalogue lacks its level, schedule, metric, window or comparison, and the tests check every
 * entry against the fake catalogue.
 *
 * A limit can come from the account's own numbers (`fit`): `times` the figure. Without the figure (no numbers yet, or too few to
 * trust), the rule uses `fallback` in that place, or leaves the condition out when it is null, and says so. Zernio's catalogue has no
 * metric for a rejected or disapproved ad, so there is no starter rule for it.
 *
 * `why` is the line the person reads. In a rule with a fitted limit it holds `{figure}`, `{limit}`, `{from}` and `{to}`. `fallbackWhy`
 * follows the reason when the figure is missing.
 */

/** The figures of an ad account that a limit is fitted from (rule-suggestions.ts reads them from Madison's scorecards). */
export type AccountFigure = 'campaignDailySpend' | 'cpa' | 'cpc' | 'ctr';

export interface StarterCondition {
  metric: string;
  window: string;
  op: '>' | '>=' | '<' | '<=';
  value: number;
  compareTo?: string;
}

export interface FittedCondition extends Omit<StarterCondition, 'value' | 'compareTo'> {
  fit: { figure: AccountFigure; times: number };
  fallback: StarterCondition | null;
}

export interface StarterRule {
  /** Stays the same for good: a denial is stored by it. */
  key: string;
  name: string;
  level: 'campaign' | 'adset' | 'ad';
  every: string;
  /** Only for an account that has this figure: an extra that fits the account. */
  needs?: AccountFigure;
  /** The first condition says what the rule watches: a check of Madison's that watches the same (starter-cover.ts) makes the suggestion go. */
  conditions: Array<StarterCondition | FittedCondition>;
  why: string;
  fallbackWhy?: string;
}

export const STARTER_RULES: readonly StarterRule[] = [
  {
    key: 'spend-spike',
    name: 'Spend spike',
    level: 'campaign',
    every: '1d',
    conditions: [
      { metric: 'spend', window: 'yesterday', op: '>=', value: 2, compareTo: 'usual' },
      { metric: 'spend', window: 'yesterday', op: '>=', fit: { figure: 'campaignDailySpend', times: 1 }, fallback: null },
    ],
    why: 'A campaign spent {figure} a day (median) from {from} to {to}. Alerts at twice its usual spend and at least {limit} in a day.',
    fallbackWhy: 'It alerts when a campaign spends twice its usual in a day.',
  },
  {
    key: 'cpa-high',
    name: 'Cost per conversion too high',
    level: 'campaign',
    every: '1d',
    conditions: [
      {
        metric: 'cpa',
        window: 'last_7d',
        op: '>',
        fit: { figure: 'cpa', times: 1.5 },
        fallback: { metric: 'cpa', window: 'last_7d', op: '>=', value: 1.5, compareTo: 'usual' },
      },
      // One costly conversion is no trend.
      { metric: 'conversions', window: 'last_7d', op: '>=', value: 2 },
    ],
    why: 'Cost per conversion was {figure} from {from} to {to}. Alerts above {limit} over 7 days, with 2 conversions or more.',
    fallbackWhy: 'It alerts when a campaign with 2 conversions or more pays 1.5 times its usual cost per conversion over 7 days.',
  },
  {
    key: 'roas-low',
    name: 'ROAS under break-even',
    level: 'campaign',
    every: '1d',
    conditions: [
      { metric: 'roas', window: 'last_7d', op: '<', value: 1 },
      { metric: 'roas', window: 'last_7d', op: '>', value: 0 },
    ],
    why: 'Alerts when ROAS over 7 days is under 1.',
  },
  {
    key: 'delivery-stopped',
    name: 'Delivery stopped',
    level: 'campaign',
    every: '1d',
    conditions: [
      { metric: 'impressions', window: 'yesterday', op: '<=', value: 0 },
      { metric: 'impressions', window: 'last_7d', op: '>=', value: 1 },
    ],
    why: 'Alerts when a campaign that showed ads in the last 7 days showed none yesterday.',
  },
  {
    key: 'budget-almost-spent',
    name: 'Budget almost spent',
    level: 'campaign',
    every: '1h',
    conditions: [{ metric: 'budget_used', window: 'today', op: '>=', value: 90 }],
    why: 'Alerts when a campaign has used 90% of its daily budget.',
  },
  {
    key: 'ctr-low',
    name: 'Low click rate',
    level: 'ad',
    every: '1d',
    conditions: [
      {
        metric: 'ctr',
        window: 'last_7d',
        op: '<',
        fit: { figure: 'ctr', times: 0.5 },
        fallback: { metric: 'ctr', window: 'last_7d', op: '<=', value: 0.5, compareTo: 'previous_period' },
      },
      { metric: 'impressions', window: 'last_7d', op: '>=', value: 1000 },
    ],
    why: 'Click rate was {figure} from {from} to {to}. Alerts when an ad with 1,000 impressions in 7 days is under {limit}.',
    fallbackWhy: "It alerts when an ad's click rate over 7 days is half of the 7 days before.",
  },
  {
    key: 'no-conversions',
    name: 'Spend with no conversions',
    level: 'campaign',
    every: '1d',
    needs: 'cpa',
    conditions: [
      { metric: 'conversions', window: 'last_3d', op: '<=', value: 0 },
      { metric: 'spend', window: 'last_3d', op: '>=', fit: { figure: 'cpa', times: 2 }, fallback: null },
    ],
    why: 'Cost per conversion was {figure} from {from} to {to}. Alerts when a campaign spends {limit} in 3 days with no conversion.',
  },
  {
    key: 'cpc-high',
    name: 'Cost per click too high',
    level: 'campaign',
    every: '1d',
    needs: 'cpc',
    conditions: [
      { metric: 'cpc', window: 'yesterday', op: '>', fit: { figure: 'cpc', times: 2 }, fallback: null },
      { metric: 'clicks', window: 'yesterday', op: '>=', value: 20 },
    ],
    why: 'Cost per click was {figure} from {from} to {to}. Alerts when a campaign with 20 clicks yesterday paid over {limit} a click.',
  },
];
