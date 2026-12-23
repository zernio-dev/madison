import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AD_RULE_LEVELS,
  adRuleActionsSchema,
  adRuleAdAccountIdSchema,
  adRuleConditionsSchema,
  adRuleCooldownMinutesSchema,
  adRuleFiltersSchema,
  adRuleLifecycleSchema,
  adRuleScheduleSchema,
} from '@madison/core/ad-rules';
import { parseAutomationDefinition } from '@madison/core/automations/api';
import { madisonAccounts, madisonConfig, madisonAccount, type MadisonConfig } from '../config';
import { checkOf, checkOfRuleName, madisonRules, ruleOfCheck, statusAutomationOf } from '../rules/definitions';

// The body `POST /v1/ads/rules` parses (`createAdRuleBodySchema` in its route), strict so a field the API does not know fails here.
const createRuleBodySchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    accountId: z.string().regex(/^[0-9a-f]{24}$/),
    adAccountId: adRuleAdAccountIdSchema,
    level: z.enum(AD_RULE_LEVELS),
    filters: adRuleFiltersSchema.optional(),
    lifecycle: adRuleLifecycleSchema.optional(),
    conditions: adRuleConditionsSchema,
    actions: adRuleActionsSchema,
    schedule: adRuleScheduleSchema.optional(),
    cooldownMinutes: adRuleCooldownMinutesSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

type Tree = { all?: Tree[]; any?: Tree[]; metric?: string; window?: string; op?: string; value?: number };
const leavesOf = (tree: Tree): Tree[] => (tree.all ?? tree.any)?.flatMap(leavesOf) ?? [tree];
const everyLeafOf = ({ conditions, lifecycle }: { conditions: Tree; lifecycle: { hold?: Tree; critical?: Tree } }) =>
  [conditions, lifecycle.hold, lifecycle.critical].flatMap((tree) => (tree ? leavesOf(tree) : []));

const ruleOf = ({ checkKey, customerId }: { checkKey: string; customerId: string }) =>
  madisonRules(madisonAccount(customerId)).find((rule) => rule.checkKey === checkKey)?.body;

describe('Madison rule definitions', () => {
  it('is a body the rules API accepts, alert-only, for every account', () => {
    for (const config of madisonAccounts()) {
      for (const { body } of madisonRules(config)) {
        expect(adRuleConditionsSchema.safeParse(body.conditions).success).toBe(true);
        expect(adRuleLifecycleSchema.safeParse(body.lifecycle).success).toBe(true);
        expect(adRuleScheduleSchema.safeParse(body.schedule).success).toBe(true);
        expect(adRuleActionsSchema.parse(body.actions)).toEqual([{ type: 'notify' }]);
        expect(adRuleFiltersSchema.safeParse(body.filters ?? []).success).toBe(true);
        expect(body).toMatchObject({ accountId: config.socialAccountId, adAccountId: config.customerId });
      }
    }
  });

  it('is a whole body the rules API would take on a dry run, and stays inside what it refuses at save', () => {
    for (const config of madisonAccounts()) {
      const definitions = madisonRules(config);
      expect(definitions.length).toBeGreaterThan(0);
      for (const { body } of definitions) {
        const parsed = createRuleBodySchema.safeParse(body);
        expect(parsed.success ? null : { rule: body.name, issues: parsed.error.issues }).toBeNull();
        for (const filter of body.filters ?? []) {
          if (filter.field === 'days_since_change') expect(filter.value).toBeLessThanOrEqual(27);
        }
        for (const { metric, value } of everyLeafOf(body)) {
          if (metric === 'search_impression_share') expect(value).toBeGreaterThanOrEqual(10);
          if (metric?.endsWith('lost_impression_share')) expect(value).toBeLessThanOrEqual(90);
        }
      }
    }
  });

  it('keeps a status automation `/v1/automations` accepts, for every account', () => {
    for (const config of madisonAccounts()) {
      expect(parseAutomationDefinition({ kind: 'event', input: statusAutomationOf(config) })).toHaveProperty('definition');
    }
  });

  it('reads the days the detectors read: yesterday against the 28 before it, the final days after the conversion lag', () => {
    expect(ruleOf({ checkKey: 'cpc-drift', customerId: '1234567890' })?.conditions).toMatchObject({
      all: expect.arrayContaining([
        expect.objectContaining({ metric: 'cpc', window: 'yesterday', value: 2, compareTo: '29_to_2_days_ago' }),
      ]),
    });
    expect(ruleOf({ checkKey: 'conversion-health', customerId: '1234567890' })?.conditions).toEqual({
      all: [
        { metric: 'conversions', window: '2_to_2_days_ago', op: '<=', value: 0 },
        { metric: 'clicks', window: '2_to_2_days_ago', op: '>=', value: 20 },
        { metric: 'conversions', window: '3_to_3_days_ago', op: '<=', value: 0 },
        { metric: 'clicks', window: '3_to_3_days_ago', op: '>=', value: 20 },
        { metric: 'conversions', window: '2_to_2_days_ago', of: 'usual', op: '>=', value: 3 },
      ],
    });
    expect(ruleOf({ checkKey: 'frequency', customerId: 'act_1234567890' })?.conditions).toMatchObject({
      all: expect.arrayContaining([{ metric: 'frequency', window: 'last_7d', op: '>', value: 2.5 }]),
    });
  });

  it('reads the hourly checks every hour: no impressions where the same hours usually serve, and the last hour against 28 days of clicks', () => {
    for (const { customerId } of madisonAccounts()) {
      const zero = ruleOf({ checkKey: 'zero-delivery', customerId });
      expect(zero?.conditions).toEqual({
        any: [
          {
            all: [
              { metric: 'impressions', window: 'last_3h', op: '<=', value: 0 },
              { metric: 'impressions', window: 'last_3h', of: 'usual', op: '>=', value: 50 },
            ],
          },
          {
            all: [
              { metric: 'impressions', window: 'yesterday', op: '<=', value: 0 },
              { metric: 'impressions', window: 'yesterday', of: 'usual', op: '>=', value: 400 },
              { metric: 'impressions', window: 'today_so_far', op: '<=', value: 0 },
            ],
          },
        ],
      });
      expect(zero).toMatchObject({ lifecycle: {}, schedule: { everyMinutes: 60 } });
    }
    const blowout = (customerId: string) => ruleOf({ checkKey: 'cpc-blowout', customerId });
    const hourFloors = [
      { metric: 'spend', window: 'last_complete_hour', op: '>=', value: 100 },
      { metric: 'budget_used', window: 'last_complete_hour', op: '>=', value: 20 },
      { metric: 'clicks', window: '28_to_1_days_ago', op: '>=', value: 20 },
    ];
    const spikedOrUnclicked = {
      any: [
        { metric: 'cpc', window: 'last_complete_hour', op: '>=', value: 5, compareTo: '28_to_1_days_ago' },
        { metric: 'clicks', window: 'last_complete_hour', op: '<=', value: 0 },
      ],
    };
    expect(blowout('1234567890')?.conditions).toEqual({ all: [spikedOrUnclicked, ...hourFloors] });
    expect(blowout('1234567890')?.filters).toEqual([{ field: 'channel_type', op: 'not_in', values: ['VIDEO'] }]);
    expect(blowout('1234567890')?.lifecycle.critical).toEqual(blowout('1234567890')?.conditions);
    expect(blowout('act_1234567890')?.filters).toBeUndefined();
    for (const config of madisonAccounts())
      expect(madisonRules(config).filter(({ checkKey }) => checkKey === 'cpc-blowout')).toHaveLength(1);
    expect(blowout('act_1234567890')?.conditions).toEqual({
      all: [
        {
          any: [
            { metric: 'cpc', window: 'last_complete_hour', op: '>=', value: 5, compareTo: '28_to_1_days_ago' },
            { metric: 'clicks', window: 'last_complete_hour', op: '<=', value: 0 },
          ],
        },
        { metric: 'spend', window: 'last_complete_hour', op: '>=', value: 20 },
        { metric: 'clicks', window: '28_to_1_days_ago', op: '>=', value: 20 },
      ],
    });
    expect(ruleOf({ checkKey: 'cpc-drift', customerId: '1234567890' })?.schedule).toEqual({
      times: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], at: '06:00' }],
    });
  });

  it('splits cpc-drift between a usual rule and one that opens sooner on campaigns whose goals changed in the watch days', () => {
    for (const config of madisonAccounts()) {
      const [usual, watch] = madisonRules(config)
        .filter(({ checkKey }) => checkKey === 'cpc-drift')
        .map(({ body }) => body);
      expect(usual).toMatchObject({
        name: expect.stringMatching(/^6 - \((Google|Meta)\) Cost per click up yesterday$/),
        filters: [{ field: 'days_since_change', change: 'goal', op: '>=', value: 14 }],
      });
      expect(watch).toMatchObject({
        name: expect.stringMatching(/^7 - \((Google|Meta)\) Cost per click up after a goal change$/),
        filters: [{ field: 'days_since_change', change: 'goal', op: '<', value: 14 }],
      });
      expect(watch.conditions).toEqual(usual.lifecycle.hold);
      expect(watch.lifecycle).toEqual(usual.lifecycle);
    }
  });

  it('alerts again as soon as a problem comes back, and confirms a pace on a second hour instead', () => {
    for (const config of madisonAccounts()) {
      const rules = madisonRules(config);
      expect(rules.every(({ body }) => body.cooldownMinutes === 0)).toBe(true);
      const confirmed = rules
        .filter(({ body }) => body.lifecycle.confirmChecks === 2)
        .map(({ checkKey, variant }) => `${checkKey}:${variant ?? ''}`);
      expect(confirmed).toEqual(
        config.platform === 'google'
          ? ['spend-pace:', 'spend-pace:under', 'spend-pace:budget settling']
          : ['spend-pace:', 'spend-pace:under'],
      );
    }
  });

  it("splits spend-pace by how long ago the budget changed: twice the budget alone at first, a pace only past the day's budget while the usual settles, then the pace", () => {
    const [pace, under, budgetChange, settling] = madisonRules(madisonConfig())
      .filter(({ checkKey }) => checkKey === 'spend-pace')
      .map(({ body }) => body);
    const overBudget = {
      all: [
        { metric: 'budget_used', window: 'today', op: '>=', value: 200 },
        { metric: 'daily_budget', window: 'today', op: '>', value: 0 },
      ],
    };
    expect(pace).toMatchObject({
      name: '2 - (Google) Spending faster than usual or twice its daily budget',
      schedule: { everyMinutes: 60 },
      filters: [{ field: 'days_since_change', change: 'budget', op: '>=', value: 27 }],
    });
    const usualFloors = [
      { metric: 'spend', window: 'today_so_far', compareTo: 'usual_deviation', op: '>=', value: 3 },
      { metric: 'spend', window: 'today_so_far', of: 'usual', op: '>=', value: 10 },
      { metric: 'budget_used', window: 'today_so_far', of: 'usual', op: '>=', value: 5 },
    ];
    expect(pace.conditions).toEqual({
      any: [overBudget, { all: [{ metric: 'spend', window: 'today_so_far', op: '>=', value: 1.6, compareTo: 'usual' }, ...usualFloors] }],
    });
    expect(under).toMatchObject({
      name: '3 - (Google) Spending slower than usual',
      filters: [{ field: 'days_since_change', change: 'budget', op: '>=', value: 3 }],
    });
    expect(under.conditions).toEqual({
      all: [
        { metric: 'spend', window: 'today_so_far', op: '<=', value: 0.4, compareTo: 'usual' },
        ...usualFloors,
        { metric: 'impressions', window: 'today_so_far', of: 'usual', op: '>=', value: 500 },
      ],
    });
    expect(under.lifecycle).toMatchObject({
      hold: { all: expect.arrayContaining([expect.objectContaining({ op: '<=', value: 0.55, compareTo: 'usual' })]) },
    });
    expect(pace.lifecycle.critical).toMatchObject({
      any: [overBudget, { all: expect.arrayContaining([expect.objectContaining({ value: 2.2, compareTo: 'usual' })]) }],
    });
    expect(budgetChange).toMatchObject({
      name: '4 - (Google) Twice its daily budget within 3 days of a budget change',
      conditions: overBudget,
      lifecycle: { critical: overBudget },
      filters: [{ field: 'days_since_change', change: 'budget', op: '<', value: 3 }],
    });
    expect(settling).toMatchObject({
      name: '14 - (Google) Overspending 3 to 27 days after a budget change',
      filters: [
        { field: 'days_since_change', change: 'budget', op: '>=', value: 3 },
        { field: 'days_since_change', change: 'budget', op: '<', value: 27 },
      ],
      lifecycle: { confirmChecks: 2 },
    });
    expect(settling.conditions).toEqual({
      any: [
        overBudget,
        {
          all: [
            { metric: 'spend', window: 'today_so_far', op: '>=', value: 1.6, compareTo: 'usual' },
            ...usualFloors,
            { metric: 'budget_used', window: 'today', op: '>=', value: 100 },
          ],
        },
      ],
    });
  });

  it('judges the Meta pace without a budget: its campaigns carry none, so no budget leaf and no budget-change rule', () => {
    const rules = madisonRules(madisonAccounts()[1])
      .filter(({ checkKey }) => checkKey === 'spend-pace')
      .map(({ body }) => body);
    expect(rules.map(({ name }) => name)).toEqual(['2 - (Meta) Spending faster than usual', '3 - (Meta) Spending slower than usual']);
    const [pace, under] = rules;
    const usualFloors = [
      { metric: 'spend', window: 'today_so_far', compareTo: 'usual_deviation', op: '>=', value: 3 },
      { metric: 'spend', window: 'today_so_far', of: 'usual', op: '>=', value: 10 },
    ];
    expect(pace.conditions).toEqual({
      all: [{ metric: 'spend', window: 'today_so_far', op: '>=', value: 1.6, compareTo: 'usual' }, ...usualFloors],
    });
    expect(under.conditions).toEqual({
      all: [
        { metric: 'spend', window: 'today_so_far', op: '<=', value: 0.4, compareTo: 'usual' },
        ...usualFloors,
        { metric: 'impressions', window: 'today_so_far', of: 'usual', op: '>=', value: 500 },
      ],
    });
    expect(JSON.stringify(rules)).not.toMatch(/budget_used|daily_budget/);
    expect(pace.filters).toEqual([{ field: 'days_since_change', change: 'budget', op: '>=', value: 3 }]);
  });

  it('finds the check of a name Madison gave a rule on this account, now or before, and of no other name', () => {
    const named = (name: string, config: MadisonConfig = madisonConfig()) => checkOfRuleName({ name, config });
    expect(named('6 - (Google) Cost per click up yesterday')).toBe('cpc-drift');
    expect(named('Madison: Google cpc-drift')).toBe('cpc-drift');
    expect(named('7 - (Google) Cost per click up after a goal change')).toBe('cpc-drift (goal watch)');
    expect(named('Madison: Google budget-limited (rank)')).toBe('budget-limited (rank)');
    expect(named('1 - (Google) No impressions in the last 3 hours')).toBe('zero-delivery');
    expect(named('2 - (Google) Spending faster than usual or past its budget')).toBe('spend-pace');
    expect(named('4 - (Google) Spending past its budget after a budget change')).toBe('spend-pace (budget change)');
    expect(named('14 - (Google) Spending faster than usual and past its daily budget, weeks after a budget change')).toBe(
      'spend-pace (budget settling)',
    );
    expect(named('2 - (Meta) Spending faster than usual or past its budget', madisonAccounts()[1])).toBe('spend-pace');
    expect(named('6 - (Meta) Cost per click up yesterday')).toBeNull();
    expect(named('3 - (Google) Pause losers')).toBeNull();
    expect(named('Madison: my own rule')).toBeNull();
    expect(named('Pause losers')).toBeNull();
    // A check the account stopped running is still Madison's, so the sync can turn its rule off.
    expect(named('12 - (Google) Losing impressions to budget', { ...madisonConfig(), ruleChecks: ['cpc-drift'] })).toBe('budget-limited');
  });

  it('gives every definition its own stored check, and finds the definition back from it', () => {
    for (const config of madisonAccounts()) {
      const rules = madisonRules(config);
      expect(new Set(rules.map(checkOf)).size).toBe(rules.length);
      for (const rule of rules) {
        expect(checkOfRuleName({ name: rule.body.name, config })).toBe(checkOf(rule));
        expect(ruleOfCheck({ check: checkOf(rule), config })).toEqual({ checkKey: rule.checkKey, variant: rule.variant });
      }
    }
    expect(ruleOfCheck({ check: 'budget-limited', config: { ...madisonConfig(), ruleChecks: ['cpc-drift'] } })).toBeNull();
    expect(ruleOfCheck({ check: 'status-flip', config: madisonConfig() })).toBeNull();
  });

  it('names the thresholds its titles spell out: a config change needs a new title and the old one kept as an earlier name', () => {
    const { budgetMultiple, budgetChangeQuietDays, budgetChangeSettleDays } = madisonConfig().checks['spend-pace'];
    expect([budgetMultiple, budgetChangeQuietDays, budgetChangeSettleDays]).toEqual([2, 3, 27]);
    const names = madisonRules(madisonConfig()).map(({ body }) => body.name);
    expect(names).toEqual(
      expect.arrayContaining(['1 - (Google) No impressions for 3 hours or all of yesterday', '12 - (Google) Losing impressions to budget']),
    );
    expect(statusAutomationOf(madisonConfig()).name).toBe('10 - (Google) Campaign status changed');
  });

  it('numbers each rule the same on both networks, with no number used twice', () => {
    const numbered = (config: MadisonConfig) =>
      new Map(madisonRules(config).map(({ checkKey, variant, body }) => [`${checkKey}:${variant}`, body.name.split(' - ')[0]]));
    const [google, meta] = madisonAccounts().map(numbered);
    for (const [rule, number] of meta) expect(google.get(rule)).toBe(number);
    expect(new Set(google.values()).size).toBe(google.size);
    expect([...meta.values()].map(Number).sort((a, b) => a - b)).toEqual([1, 2, 3, 5, 6, 7, 8, 9]);
  });

  it('judges search impression share lost to budget and to rank over the final week, in percent', () => {
    const [budget, rank] = madisonRules(madisonConfig())
      .filter(({ checkKey }) => checkKey === 'budget-limited')
      .map(({ body }) => body);
    const leaf = (metric: string, value: number) => ({ metric, window: '8_to_2_days_ago', op: '>=', value });
    expect(budget).toMatchObject({
      name: '12 - (Google) Losing impressions to budget',
      conditions: { all: [leaf('search_budget_lost_impression_share', 50), leaf('impressions', 500)] },
      lifecycle: { hold: { all: expect.arrayContaining([leaf('search_budget_lost_impression_share', 40)]) } },
      schedule: { times: [{ at: '06:00' }] },
    });
    expect(rank).toMatchObject({
      name: '13 - (Google) Losing impressions to ad rank',
      conditions: { all: [leaf('search_rank_lost_impression_share', 50), leaf('impressions', 500)] },
    });
  });

  it('judges Google keywords and search terms over the audit days, and the last week of term click prices against their campaign, each day', () => {
    const everyDayAt6 = { times: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], at: '06:00' }] };
    expect(ruleOf({ checkKey: 'keyword-waste', customerId: '1234567890' })).toMatchObject({
      name: '15 - (Google) Keywords spending without conversions',
      level: 'keyword',
      schedule: everyDayAt6,
      cooldownMinutes: 0,
      conditions: {
        all: [
          { metric: 'spend', window: '29_to_2_days_ago', op: '>=', value: 50 },
          { metric: 'conversions', window: '29_to_2_days_ago', op: '<=', value: 0 },
        ],
      },
    });
    expect(ruleOf({ checkKey: 'keyword-waste', customerId: '1234567890' })?.filters).toBeUndefined();
    expect(ruleOf({ checkKey: 'search-term-waste', customerId: '1234567890' })).toMatchObject({
      name: '16 - (Google) Search terms spending without conversions',
      level: 'search_term',
      schedule: everyDayAt6,
      filters: [
        { field: 'search_term_status', op: 'not_in', values: ['EXCLUDED', 'ADDED_EXCLUDED'] },
        { field: 'blocked_by_negative', op: 'equals', value: false },
      ],
      conditions: {
        all: [
          { metric: 'spend', window: '29_to_2_days_ago', op: '>=', value: 50 },
          { metric: 'conversions', window: '29_to_2_days_ago', op: '<=', value: 0 },
        ],
      },
    });
    expect(ruleOf({ checkKey: 'term-cpc-outlier', customerId: '1234567890' })).toMatchObject({
      name: '17 - (Google) Search terms paying far more per click than their campaign',
      level: 'search_term',
      schedule: everyDayAt6,
      conditions: {
        all: [
          { metric: 'spend', window: '7_to_1_days_ago', op: '>=', value: 20 },
          { metric: 'cpc', window: '7_to_1_days_ago', op: '>=', value: 40 },
          { metric: 'cpc', window: '7_to_1_days_ago', op: '>=', value: 5, compareTo: 'campaign' },
          { metric: 'conversions', window: '7_to_1_days_ago', op: '>=', value: 0 },
        ],
      },
    });
    expect(ruleOf({ checkKey: 'negative-conflict', customerId: '1234567890' })).toEqual(
      expect.objectContaining({
        name: '18 - (Google) Keywords blocked by our own negatives',
        level: 'keyword',
        schedule: everyDayAt6,
        filters: [{ field: 'blocked_by_negative', op: 'equals', value: true }],
        conditions: {
          all: [
            { metric: 'spend', window: '29_to_2_days_ago', op: '>=', value: 0 },
            { metric: 'conversions', window: '29_to_2_days_ago', op: '>=', value: 0 },
          ],
        },
      }),
    );
    const searchChecks = ['keyword-waste', 'search-term-waste', 'term-cpc-outlier', 'negative-conflict'];
    for (const checkKey of searchChecks) expect(ruleOf({ checkKey, customerId: 'act_1234567890' })).toBeUndefined();
    const otherLevels = madisonRules(madisonConfig())
      .filter(({ checkKey }) => !searchChecks.includes(checkKey))
      .map(({ body }) => body.level);
    expect(new Set(otherLevels)).toEqual(new Set(['campaign']));
  });

  it("judges Google frequency on Display, Video and Demand Gen only, Meta's on every campaign", () => {
    const frequencyOf = (config: MadisonConfig) => madisonRules(config).find(({ checkKey }) => checkKey === 'frequency')?.body;
    expect(frequencyOf(madisonConfig())?.filters).toEqual([
      { field: 'channel_type', op: 'in', values: ['DISPLAY', 'VIDEO', 'DEMAND_GEN'] },
    ]);
    expect(frequencyOf(madisonAccounts()[1])?.filters).toBeUndefined();
  });
});
