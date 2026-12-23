import { beforeEach, describe, expect, it, vi } from 'vitest';
import { madisonAccounts } from '../config';
import type { ScorecardRow } from '../types';

const h = vi.hoisted(() => ({
  listLatestScorecards: vi.fn(),
  draftRule: vi.fn(),
  readRuleCatalog: vi.fn(),
  createUserRule: vi.fn(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
vi.mock('../repositories/scorecards.repository', () => ({ listLatestScorecards: h.listLatestScorecards }));
vi.mock('../chat/agent-backend', () => ({ agentBackend: () => ({ draftRule: h.draftRule }) }));
vi.mock('../user-rules/manage-rules', async (original) => ({
  ...(await original<typeof import('../user-rules/manage-rules')>()),
  readRuleCatalog: h.readRuleCatalog,
  createUserRule: h.createUserRule,
}));

import { ruleFromWordsSchema, RULE_WORDS_MAX } from '../user-rules/contract';
import { catalogProblem, draftContext, draftRuleFromWords } from '../user-rules/rule-from-words';
import { catalogSchema, ruleOptionsOf } from '../user-rules/rule-options';

const [google] = madisonAccounts();
const meta = madisonAccounts().find(({ platform }) => platform === 'meta')!;
const caller = { workspaceId: google.workspaceId, email: 'person@example.com' };

/** A small catalogue in Zernio's shape: Google has keywords, both have campaigns that can pause. */
const catalog = catalogSchema.parse({
  triggers: [{ kind: 'ad_rule', every: ['1h', '1d'] }],
  subjects: [
    {
      each: 'campaign',
      platforms: ['google', 'facebook'],
      metrics: ['spend', 'cpa', 'clicks'].map((metric) => ({ metric, platforms: ['google', 'facebook'] })),
      steps: [
        { type: 'notify.send', platforms: ['google', 'facebook'] },
        { type: 'ads.pause', platforms: ['google', 'facebook'] },
      ],
    },
    {
      each: 'keyword',
      platforms: ['google'],
      compareTo: ['campaign'],
      metrics: [{ metric: 'cpc', platforms: ['google'] }],
      steps: [{ type: 'notify.send', platforms: ['google'] }],
    },
  ],
  conditions: {
    operators: ['>', '>=', '<', '<=', 'top', 'bottom'],
    windows: ['today', 'last_7d', '<from>_to_<to>_days_ago'],
    hourlyWindows: { windows: ['last_3h'], each: ['campaign'], platforms: ['google'] },
    compareTo: ['usual', 'previous_period', 'campaign', '<window>'],
  },
});
const BUSY = [
  {
    date: '2026-12-18',
    campaignId: 'c1',
    customerId: google.customerId,
    windows: {
      w0: { spend: 2100, impressions: 70000, clicks: 1400, conversions: 84, cpa: null, ctr: null },
      w1: { spend: 0, impressions: 0, clicks: 0, conversions: 0, cpa: null, ctr: null },
      w2: { spend: 0, impressions: 0, clicks: 0, conversions: 0, cpa: null, ctr: null },
    },
  },
] as unknown as ScorecardRow[];

const rule = (over: Record<string, unknown> = {}) => ({
  why: 'Your campaigns spend about 100 a day.',
  customerId: 'made-up',
  name: 'Spend twice the usual',
  level: 'campaign',
  every: '1h',
  conditions: [{ metric: 'spend', window: 'today', op: '>', value: 2, compareTo: 'usual' }],
  ...over,
});
const ask = (text = 'tell me when a campaign spends twice its usual in a day', customerId = google.customerId) =>
  draftRuleFromWords({ caller, input: ruleFromWordsSchema.parse({ customerId, text }) });

describe('a rule from plain words', () => {
  beforeEach(() => {
    h.listLatestScorecards.mockReset().mockResolvedValue(BUSY);
    h.readRuleCatalog.mockReset().mockResolvedValue(catalog);
    h.draftRule.mockReset();
    h.createUserRule.mockReset();
  });

  it('sends the words with the catalogue of the platform and the figures, and answers a draft for the form, saved nowhere', async () => {
    h.draftRule.mockResolvedValue({ rule: rule(), problem: null });
    const answer = await ask();

    expect(answer).toEqual({
      why: 'Your campaigns spend about 100 a day.',
      problem: null,
      draft: expect.objectContaining({
        customerId: google.customerId,
        name: 'Spend twice the usual',
        level: 'campaign',
        every: '1h',
        conditions: [{ metric: 'spend', window: 'today', op: '>', value: 2, compareTo: 'usual' }],
        change: null,
      }),
    });
    const [sent] = h.draftRule.mock.calls[0];
    expect(sent).toMatchObject({
      text: 'tell me when a campaign spends twice its usual in a day',
      userEmail: caller.email,
      customerId: google.customerId,
      context: {
        platform: 'google',
        every: ['1h', '1d'],
        figures: { campaignDailySpend: 100, cpa: 25, cpc: 1.5, ctr: 2 },
      },
    });
    const levels = (sent.context as { levels: Array<{ level: string; operators: string[] }> }).levels;
    expect(levels.map(({ level }) => level)).toEqual(['campaign', 'keyword']);
    // propose_rule writes comparisons only.
    expect(levels[0].operators).toEqual(['>', '>=', '<', '<=']);
    expect(h.createUserRule).not.toHaveBeenCalled();
  });

  it("answers the run's one line when the words make no rule", async () => {
    h.draftRule.mockResolvedValue({ rule: null, problem: 'Madison cannot watch reach on Google Ads.' });
    expect(await ask('tell me about reach')).toEqual({ draft: null, why: null, problem: 'Madison cannot watch reach on Google Ads.' });
  });

  it('refuses a draft that the catalogue of the platform does not hold, in one line', async () => {
    const cases: Array<[Record<string, unknown>, string, RegExp]> = [
      [rule({ conditions: [{ metric: 'reach', window: 'today', op: '>', value: 1 }] }), google.customerId, /cannot watch reach/],
      [rule({ conditions: [{ metric: 'spend', window: 'last_90d', op: '>', value: 1 }] }), google.customerId, /no window last_90d/],
      [
        rule({ conditions: [{ metric: 'spend', window: 'today', op: '>', value: 1, compareTo: 'campaign' }] }),
        google.customerId,
        /cannot compare spend with campaign/,
      ],
      [rule({ every: '15m' }), google.customerId, /does not check every 15m/],
      [
        rule({ level: 'keyword', conditions: [{ metric: 'cpc', window: 'today', op: '>', value: 1 }] }),
        meta.customerId,
        /keywords cannot send an alert/,
      ],
      // An hourly window is only for Google here.
      [rule({ conditions: [{ metric: 'spend', window: 'last_3h', op: '>', value: 1 }] }), meta.customerId, /no window last_3h/],
    ];
    for (const [proposed, customerId, problem] of cases) {
      h.draftRule.mockResolvedValueOnce({ rule: proposed, problem: null });
      const answer = await ask('words', customerId);
      expect(answer.draft).toBeNull();
      expect(answer.problem).toMatch(problem);
    }
    h.draftRule.mockResolvedValueOnce({ rule: rule({ conditions: [] }), problem: null });
    expect((await ask()).problem).toMatch(/could not make a valid rule/);
  });

  it('keeps a change the words asked for, as a rule that asks first: the form shows it before any save', async () => {
    const change = { step: { type: 'ads.pause' }, cooldown: '1d', maxChangesPerDay: 2 };
    h.draftRule.mockResolvedValue({ rule: rule({ change }), problem: null });
    expect((await ask('pause a campaign that spends twice its usual')).draft?.change).toEqual({ ...change, approval: 'ask' });
  });

  it('takes a window of days a person writes, and one to compare with', () => {
    const options = ruleOptionsOf({ catalog, platform: 'google' });
    const base = {
      customerId: '1',
      name: 'n',
      level: 'campaign',
      every: '1h',
      times: [],
      scope: { campaignIds: [], excludedCampaignIds: [], adSetIds: [], adIds: [] },
      quietHours: null,
      filters: [],
      match: 'all' as const,
      confirmChecks: 1,
      change: null,
    };
    const condition = { metric: 'spend', window: '14_to_8_days_ago', op: '>' as const, value: 1, compareTo: 'last_7d' };
    expect(catalogProblem({ ...base, conditions: [condition] }, options)).toBeNull();
    expect(
      catalogProblem(
        { ...base, conditions: [{ ...condition, op: 'top' }] },
        ruleOptionsOf({ catalog: { ...catalog, conditions: { ...catalog.conditions, operators: ['>'] } }, platform: 'google' }),
      ),
    ).toMatch(/cannot compare/);
  });

  it('says which figures are missing, for a new account', () => {
    const context = draftContext({
      account: { platform: 'meta', currency: 'EUR' },
      options: ruleOptionsOf({ catalog, platform: 'meta' }),
      figures: { values: {}, missing: { campaignDailySpend: 'none', cpa: 'none', cpc: 'none', ctr: 'none' } },
      period: null,
    });
    expect(context).toMatchObject({ currency: 'EUR', figures: {}, figuresNote: { period: null, missing: { cpa: 'none' } } });
  });

  it('refuses empty and long words before any read', () => {
    expect(ruleFromWordsSchema.safeParse({ customerId: '1', text: '   ' }).success).toBe(false);
    expect(ruleFromWordsSchema.safeParse({ customerId: '1', text: 'x'.repeat(RULE_WORDS_MAX + 1) }).success).toBe(false);
    expect(ruleFromWordsSchema.safeParse({ customerId: '1', text: 'x', extra: 1 }).success).toBe(false);
  });

  it('refuses an ad account that Madison does not watch, with no run', async () => {
    await expect(ask('words', 'nobody')).rejects.toThrow();
    expect(h.draftRule).not.toHaveBeenCalled();
  });
});
