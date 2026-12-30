import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { madisonAccounts } from '../config';
import type { ScorecardRow } from '../types';

const h = vi.hoisted(() => ({
  findOwnRuleIds: vi.fn(),
  findRulesSetup: async () => null,
  listLatestScorecards: vi.fn(),
  denied: new Map<string, Set<string>>(),
  insertDeniedSuggestion: vi.fn(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
// The wait for a lagging copy of Zernio's database: none in the tests.
vi.mock('node:timers/promises', () => ({ setTimeout: async () => undefined }));
vi.mock('../repositories/rules-setup.repository', () => ({ findRulesSetup: h.findRulesSetup }));
vi.mock('../repositories/own-rules.repository', () => ({ findOwnRuleIds: h.findOwnRuleIds, isMissingTable: () => false }));
vi.mock('../repositories/scorecards.repository', () => ({ listLatestScorecards: h.listLatestScorecards }));
vi.mock('../repositories/rule-suggestion-denials.repository', () => ({
  findDeniedSuggestions: async () => h.denied,
  insertDeniedSuggestion: h.insertDeniedSuggestion,
}));

import { ruleSuggestionDecisionSchema, type RuleOptions, type UserRule } from '../user-rules/contract';
import { catalogSchema, ruleOptionsOf } from '../user-rules/rule-options';
import {
  accountNumbersOf,
  decideRuleSuggestion,
  figuresOf,
  fitsCatalog,
  listRuleSuggestions,
  suggestionOf,
  suggestionsFor,
} from '../user-rules/rule-suggestions';
import { checkOf, madisonRules, makesNow } from '../rules/definitions';
import { STARTER_RULES, type StarterRule } from '../user-rules/starter-rules';

const [google] = madisonAccounts();
const meta = madisonAccounts().find(({ platform }) => platform === 'meta')!;
const caller = { workspaceId: google.workspaceId, email: 'person@example.com', isOwner: async () => true, mayApprove: async () => true };
const REQUEST_ID = '5f0c6a52-3a2e-4d0b-9d0c-0d8b4f1f2a10';
const OWN = 'b'.repeat(24);

/** Zernio's catalogue of ad rules, in its shape, as the fake Zernio API (.github/fake-zernio/server.mjs) serves it. */
function catalog({ budgetOn = ['google', 'facebook'] }: { budgetOn?: string[] } = {}) {
  const both = ['google', 'facebook'];
  const metric = (name: string) => ({ metric: name, platforms: name === 'budget_used' ? budgetOn : both });
  const level = (each: string, { platforms = both, acts = true } = {}) => ({
    each,
    platforms,
    ...(acts ? {} : { compareTo: ['campaign'] }),
    metrics: ['spend', 'impressions', 'clicks', 'conversions', 'ctr', 'cpc', 'cpm', 'cpa', 'roas', 'budget_used']
      .filter((name) => each !== 'ad' || name !== 'budget_used')
      .map(metric)
      .map((entry) => ({ ...entry, platforms: entry.platforms.filter((one) => platforms.includes(one)) })),
    steps: [{ type: 'notify.send', platforms }, ...(acts ? [{ type: 'ads.pause', platforms }] : [])],
  });
  return catalogSchema.parse({
    triggers: [{ kind: 'ad_rule', type: 'schedule', every: ['15m', '30m', '1h', '3h', '6h', '12h', '1d'] }],
    subjects: [
      level('campaign'),
      level('adset'),
      level('ad'),
      level('keyword', { platforms: ['google'], acts: false }),
      level('search_term', { platforms: ['google'], acts: false }),
    ],
    conditions: {
      operators: ['>', '>=', '<', '<=', 'top', 'bottom'],
      windows: ['today', 'yesterday', 'last_3d', 'last_7d', 'last_14d', 'last_30d', 'this_month', 'last_month', '<from>_to_<to>_days_ago'],
      hourlyWindows: { windows: ['last_complete_hour', 'last_3h', 'today_so_far'], each: ['campaign'], platforms: both },
      compareTo: ['previous_period', 'usual', 'usual_deviation', 'campaign', '<window>'],
    },
  });
}
const optionsOf = (platform: 'google' | 'meta', from = catalog()): RuleOptions => ruleOptionsOf({ catalog: from, platform });

/** One campaign's newest scorecard: its newest week holds these totals, the two weeks before it nothing. */
const scorecard = (
  totals: { spend: number; impressions: number; clicks: number; conversions: number },
  { date = '2026-12-18', campaignId = 'c1' } = {},
): ScorecardRow => {
  const empty = { spend: 0, impressions: 0, clicks: 0, conversions: 0, cpa: null, ctr: null };
  return {
    date,
    campaignId,
    customerId: google.customerId,
    windows: { w0: { ...totals, cpa: null, ctr: null }, w1: empty, w2: empty },
  } as unknown as ScorecardRow;
};
/** A busy account: 2,100 spent over 21 days by two campaigns, 84 conversions, 1,400 clicks, 70,000 impressions. */
const BUSY = [
  scorecard({ spend: 1470, impressions: 42000, clicks: 840, conversions: 60 }),
  scorecard({ spend: 630, impressions: 28000, clicks: 560, conversions: 24 }, { campaignId: 'c2' }),
];
/** A small account: 5 conversions, 60 clicks, 800 impressions in the period. */
const SMALL = [scorecard({ spend: 42, impressions: 800, clicks: 60, conversions: 5 })];

describe('the starter rules', () => {
  it("fit Zernio's catalogue on Google and on Meta, and only alert, with numbers and without", () => {
    for (const platform of ['google', 'meta'] as const) {
      const options = optionsOf(platform);
      for (const rule of STARTER_RULES) {
        expect({ platform, key: rule.key, fits: fitsCatalog(rule, options) }).toEqual({ platform, key: rule.key, fits: true });
        for (const rows of [BUSY, SMALL, []]) {
          const suggestion = suggestionOf({ rule, account: google, numbers: accountNumbersOf(rows) });
          if (rule.needs && rows !== BUSY) expect(suggestion).toBeNull();
          else expect(suggestion?.draft).toMatchObject({ change: null, name: rule.name, level: rule.level, every: rule.every });
        }
      }
    }
  });

  it('are 5 to 7 generic ones and a few extras, with keys that last and a line for each missing figure', () => {
    const keys = STARTER_RULES.map(({ key }) => key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(STARTER_RULES.filter(({ needs }) => !needs).length).toBeGreaterThanOrEqual(5);
    expect(STARTER_RULES.filter(({ needs }) => !needs).length).toBeLessThanOrEqual(7);
    for (const rule of STARTER_RULES) {
      expect(ruleSuggestionDecisionSchema.shape.key.safeParse(rule.key).success).toBe(true);
      // The rule's own metric never drops out: a first condition with no fallback is of an extra that needs its figure.
      const [first] = rule.conditions;
      if ('fit' in first && first.fallback === null) expect(first.fit.figure).toBe(rule.needs);
      for (const condition of rule.conditions)
        if ('fit' in condition && condition.fit.figure !== rule.needs) expect(rule.fallbackWhy).toBeTruthy();
    }
  });

  it('skip a platform whose catalogue lacks a metric, and fake nothing there', () => {
    const googleOnly = catalog({ budgetOn: ['google'] });
    const budget: StarterRule = {
      key: 'budget',
      name: 'Budget',
      level: 'campaign',
      every: '1h',
      conditions: [{ metric: 'budget_used', window: 'today', op: '>=', value: 90 }],
      why: 'Alerts at 90% of the daily budget.',
    };
    expect(fitsCatalog(budget, optionsOf('google', googleOnly))).toBe(true);
    expect(fitsCatalog(budget, optionsOf('meta', googleOnly))).toBe(false);
    const keys = (platform: 'google' | 'meta') =>
      suggestionsFor({
        account: platform === 'google' ? google : meta,
        options: optionsOf(platform, googleOnly),
        numbers: null,
        ownChecks: [],
        rules: [],
        denied: new Set(),
        starters: [budget],
      }).map(({ key }) => key);
    expect(keys('google')).toEqual(['budget']);
    expect(keys('meta')).toEqual([]);
  });

  it('do not name the budget that is almost spent, and ask for 2 conversions before they judge the return', () => {
    expect(STARTER_RULES.flatMap(({ conditions }) => conditions.map(({ metric }) => metric))).not.toContain('budget_used');
    const roas = suggestionOf({ rule: STARTER_RULES.find(({ key }) => key === 'roas-low')!, account: google, numbers: null })!;
    expect(roas.draft.conditions).toEqual([
      { metric: 'roas', window: 'last_7d', op: '<', value: 1 },
      { metric: 'roas', window: 'last_7d', op: '>', value: 0 },
      { metric: 'conversions', window: 'last_7d', op: '>=', value: 2 },
    ]);
    expect(roas.why).toBe('Alerts when ROAS is under 1 over 7 days, with 2 conversions or more.');
  });
});

describe('the limits', () => {
  it('come from the newest scorecards of the account: 21 days, the sums and the median campaign', () => {
    const old = scorecard({ spend: 999_999, impressions: 1, clicks: 1, conversions: 1 }, { date: '2026-12-01', campaignId: 'c3' });
    expect(accountNumbersOf([...BUSY, old])).toEqual({
      from: '2026-11-28',
      to: '2026-12-18',
      spend: 2100,
      impressions: 70000,
      clicks: 1400,
      conversions: 84,
      campaignDailySpend: 50,
    });
    expect(accountNumbersOf([])).toBeNull();
  });

  it('counts only over the weeks that the ad platform sent', () => {
    const week = (spend: number) => ({ spend, impressions: 1000, clicks: 70, conversions: 7, cpa: null, ctr: null });
    const of = (windows: object) => accountNumbersOf([{ ...BUSY[0]!, windows } as unknown as ScorecardRow]);
    expect(of({ w0: week(70), w1: week(140) })).toMatchObject({ from: '2026-12-05', spend: 210, clicks: 140, campaignDailySpend: 15 });
    expect(of({ w0: week(70) })).toMatchObject({ from: '2026-12-12', to: '2026-12-18', spend: 70, campaignDailySpend: 10 });
  });

  it('fit the account and say which numbers and days they come from', () => {
    const numbers = accountNumbersOf(BUSY);
    const cpa = suggestionOf({ rule: STARTER_RULES.find(({ key }) => key === 'cpa-high')!, account: google, numbers })!;
    expect(cpa.draft.conditions).toEqual([
      { metric: 'cpa', window: 'last_7d', op: '>', value: 37.5 },
      { metric: 'conversions', window: 'last_7d', op: '>=', value: 2 },
    ]);
    expect(cpa.why).toBe(
      'Cost per conversion was 25 EUR from 28 Nov to 18 Dec. Alerts above 37.50 EUR over 7 days, with 2 conversions or more.',
    );
    const ctr = suggestionOf({ rule: STARTER_RULES.find(({ key }) => key === 'ctr-low')!, account: google, numbers })!;
    expect(ctr.draft.conditions[0]).toEqual({ metric: 'ctr', window: 'last_7d', op: '<', value: 1 });
    expect(ctr.why).toContain('Click rate was 2.00% from 28 Nov to 18 Dec');
    const spike = suggestionOf({ rule: STARTER_RULES.find(({ key }) => key === 'spend-spike')!, account: google, numbers })!;
    expect(spike.draft.conditions).toEqual([
      { metric: 'spend', window: 'yesterday', op: '>=', value: 2, compareTo: 'usual' },
      { metric: 'spend', window: 'yesterday', op: '>=', value: 50 },
    ]);
    const extra = suggestionOf({ rule: STARTER_RULES.find(({ key }) => key === 'no-conversions')!, account: google, numbers })!;
    expect(extra.draft.conditions[1]).toEqual({ metric: 'spend', window: 'last_3d', op: '>=', value: 50 });
  });

  it('keep a safe default with no numbers, and say so', () => {
    const cpa = suggestionOf({ rule: STARTER_RULES.find(({ key }) => key === 'cpa-high')!, account: google, numbers: null })!;
    expect(cpa.draft.conditions).toEqual([
      { metric: 'cpa', window: 'last_7d', op: '>=', value: 1.5, compareTo: 'usual' },
      { metric: 'conversions', window: 'last_7d', op: '>=', value: 2 },
    ]);
    expect(cpa.why).toBe(
      'Madison has no numbers for this account yet. It alerts when a campaign with 2 conversions or more pays 1.5 times its usual cost per conversion over 7 days.',
    );
    const spike = suggestionOf({ rule: STARTER_RULES.find(({ key }) => key === 'spend-spike')!, account: google, numbers: null })!;
    expect(spike.draft.conditions).toEqual([{ metric: 'spend', window: 'yesterday', op: '>=', value: 2, compareTo: 'usual' }]);
    expect(spike.why).toMatch(/^Madison has no numbers for this account yet\. /);
  });

  it('keep a safe default on a very small account, say why, and add no extra', () => {
    const numbers = accountNumbersOf(SMALL);
    expect(figuresOf(numbers).values).toEqual({ campaignDailySpend: 2 });
    const cpa = suggestionOf({ rule: STARTER_RULES.find(({ key }) => key === 'cpa-high')!, account: google, numbers })!;
    expect(cpa.draft.conditions[0]).toMatchObject({ compareTo: 'usual' });
    expect(cpa.why).toMatch(/^Only 5 conversions from 28 Nov to 18 Dec, too few to fit a limit\. /);
    const ctr = suggestionOf({ rule: STARTER_RULES.find(({ key }) => key === 'ctr-low')!, account: google, numbers })!;
    expect(ctr.why).toMatch(/^Only 800 impressions from 28 Nov to 18 Dec/);
    const keys = suggestionsFor({
      account: google,
      options: optionsOf('google'),
      numbers,
      ownChecks: [],
      rules: [],
      denied: new Set(),
    }).map(({ key }) => key);
    expect(keys).not.toContain('no-conversions');
    expect(keys).not.toContain('cpc-high');
  });
});

describe('limits that do not fit', () => {
  it('say there were no clicks, and keep the safe default, when the impressions are there', () => {
    const numbers = accountNumbersOf([scorecard({ spend: 300, impressions: 5000, clicks: 0, conversions: 0 })]);
    const ctr = suggestionOf({ rule: STARTER_RULES.find(({ key }) => key === 'ctr-low')!, account: google, numbers })!;
    expect(ctr.why).toMatch(/^No clicks from 28 Nov to 18 Dec\. /);
    expect(ctr.draft.conditions[0]).toMatchObject({ compareTo: 'previous_period' });
  });

  it('use the safe default when a limit would round to 0, and drop an extra whose own limit would', () => {
    // A click rate of 0.005%: half of it rounds to 0.
    const numbers = accountNumbersOf([scorecard({ spend: 0.004, impressions: 100_000, clicks: 5, conversions: 20 })]);
    const ctr = suggestionOf({ rule: STARTER_RULES.find(({ key }) => key === 'ctr-low')!, account: google, numbers })!;
    expect(ctr.draft.conditions[0]).toMatchObject({ compareTo: 'previous_period' });
    expect(ctr.why).toMatch(/^The numbers from 28 Nov to 18 Dec are too small to fit a limit\. /);
    expect(suggestionOf({ rule: STARTER_RULES.find(({ key }) => key === 'no-conversions')!, account: google, numbers })).toBeNull();
  });
});

describe('suggestionsFor', () => {
  const all = (overrides: Partial<Parameters<typeof suggestionsFor>[0]> = {}) =>
    suggestionsFor({
      account: google,
      options: optionsOf('google'),
      numbers: accountNumbersOf(BUSY),
      ownChecks: [],
      rules: [],
      denied: new Set(),
      ...overrides,
    }).map(({ key }) => key);

  it('suggests every starter rule that fits, the extras too', () => {
    expect(all()).toEqual(STARTER_RULES.map(({ key }) => key));
  });

  it("drops one that a check of Madison's watches the same way, and not one that only reads the same metric", () => {
    const ownChecks = [
      // No impressions for 3 hours, or all of yesterday: the second branch watches what "Delivery stopped" does.
      {
        level: 'campaign',
        conditions: {
          any: [
            { all: [{ metric: 'impressions', window: 'last_3h', op: '<=', value: 0 }] },
            { all: [{ metric: 'impressions', window: 'yesterday', op: '<=', value: 0 }] },
          ],
        },
      },
      // A cost-per-click check with a spend floor: it does not watch a spend spike, and it is silent on a campaign that spends less.
      {
        level: 'campaign',
        conditions: {
          all: [
            { metric: 'cpc', window: 'yesterday', op: '>=', value: 2, compareTo: 'usual' },
            { metric: 'spend', window: 'yesterday', op: '>=', value: 10 },
          ],
        },
      },
    ];
    const keys = all({ ownChecks });
    expect(keys).not.toContain('delivery-stopped');
    expect(keys).toContain('cpc-high');
    expect(keys).toContain('spend-spike');
    expect(keys).toContain('ctr-low');
  });

  it('drops one the person already has, and one they denied', () => {
    const [first] = suggestionsFor({
      account: google,
      options: optionsOf('google'),
      numbers: accountNumbersOf(BUSY),
      ownChecks: [],
      rules: [],
      denied: new Set(),
    });
    const saved = { customerId: google.customerId, name: first.name, draft: first.draft } as UserRule;
    expect(all({ rules: [saved] })).not.toContain(first.key);
    expect(all({ denied: new Set(['roas-low']) })).not.toContain('roas-low');
  });

  it('drops the ROAS rule for a person who has it as it was before, also under another name', () => {
    const { draft } = suggestionOf({ rule: STARTER_RULES.find(({ key }) => key === 'roas-low')!, account: google, numbers: null })!;
    const mine = (conditions: typeof draft.conditions) =>
      ({ customerId: google.customerId, name: 'My return', draft: { ...draft, name: 'My return', conditions } }) as UserRule;
    expect(all({ rules: [mine(draft.conditions.slice(0, 2))] })).not.toContain('roas-low');
    expect(all({ rules: [mine(draft.conditions)] })).not.toContain('roas-low');
    expect(all({ rules: [mine(draft.conditions.slice(0, 1))] })).toContain('roas-low');
  });
});

interface Sent {
  method: string;
  path: string;
  body: unknown;
  key?: string;
}
const sent: Sent[] = [];
const VERIFIED = {
  access: { readOnly: false, readOnlyResourceGroups: [], disabledResourceGroups: [], restricted: false },
  user: { id: 'u', name: null, email: 'owner@example.com' },
};
/**
 * As Zernio: a key sent again gets the first answer back for a day, even when that rule was deleted since. `replays` lasts the test;
 * `live` is what Zernio has now: the rules listed, and the ones made since this call.
 */
const replays = new Map<string, Record<string, unknown>>();
let made = 0;
/** A rule as Zernio holds it: an id, and any other field of an automation. */
function zernio<Listed extends { id: string }, Unlisted extends { id: string }>(
  rules: Listed[] = [],
  { unlisted = [] }: { unlisted?: Unlisted[] } = {},
) {
  // `unlisted`: rules Zernio has that its list does not show yet.
  const live = new Map<string, unknown>([...rules, ...unlisted].map((rule) => [rule.id, rule]));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const { pathname } = new URL(url);
      const name = `${init.method} ${pathname.replace('/v2', '')}`;
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      if (name !== 'GET /auth/verify')
        sent.push({ method: init.method!, path: name, body, key: (init.headers as Record<string, string>)['Idempotency-Key'] });
      if (name === 'GET /auth/verify') return Response.json(VERIFIED);
      if (name === 'GET /automations/catalog') return Response.json(catalog());
      if (name === 'GET /automations') return Response.json({ data: rules, pagination: { nextCursor: null } });
      if (name === 'POST /automations') {
        const key = (init.headers as Record<string, string>)['Idempotency-Key'];
        const replayed = replays.get(key);
        if (replayed) return Response.json(replayed, { headers: { 'Idempotent-Replayed': 'true' } });
        const rule = { ...body, id: (++made).toString(16).padStart(24, 'f'), version: 'v1', lastCheckAt: null, kind: 'ad_rule' };
        replays.set(key, rule);
        live.set(rule.id, rule);
        return Response.json(rule, { status: 201 });
      }
      const one = /^GET \/automations\/([0-9a-f]{24})$/.exec(name);
      if (one && live.has(one[1])) return Response.json(live.get(one[1]));
      return Response.json({ error: { code: 'resource_not_found', message: 'Not found' } }, { status: 404 });
    }),
  );
}
/**
 * A check of Madison's on the Google account: no impressions for 3 hours, or all of yesterday. Without the minimum of usual impressions
 * that Madison gives it (rules/definitions.ts, zeroDelivery), so that it covers "Delivery stopped": see starter-cover.test.ts.
 */
const ownCheck = {
  id: OWN,
  name: '1 - (Google) No impressions for 3 hours or all of yesterday',
  status: 'active',
  version: 'v1',
  trigger: { type: 'schedule', every: '1h' },
  subjects: { each: 'campaign', adAccounts: [{ accountId: google.socialAccountId, adAccountId: google.customerId }] },
  conditions: {
    any: [
      { all: [{ metric: 'impressions', window: 'last_3h', op: '<=', value: 0 }] },
      { all: [{ metric: 'impressions', window: 'yesterday', op: '<=', value: 0 }] },
    ],
  },
  steps: [{ type: 'notify.send' }],
};

/** All the checks that Madison makes for the Google account, on in Zernio, and which one each is. */
const FULL_SET = madisonRules(google)
  .filter(({ checkKey }) => makesNow(checkKey))
  .map((made, index) => ({
    check: checkOf(made),
    rule: {
      ...ownCheck,
      id: (index + 1).toString(16).padStart(24, 'c'),
      name: made.body.name,
      subjects: { ...ownCheck.subjects, each: made.body.level, ...(made.body.filters && { filters: made.body.filters }) },
      conditions: made.body.conditions,
    },
  }));

describe('listRuleSuggestions and decideRuleSuggestion', () => {
  beforeEach(() => {
    sent.length = 0;
    replays.clear();
    h.denied = new Map();
    h.insertDeniedSuggestion.mockClear();
    h.insertDeniedSuggestion.mockImplementation(async (_db, { customerId, key }: { customerId: string; key: string }) => {
      h.denied.set(customerId, (h.denied.get(customerId) ?? new Set()).add(key));
    });
    // Madison knows its own rules on the Google account; on the Meta one it has not stored them yet.
    h.findOwnRuleIds.mockImplementation(async (_db, { customerId }: { customerId: string }) =>
      customerId === google.customerId ? { [OWN]: 'zero-delivery' } : null,
    );
    h.listLatestScorecards.mockResolvedValue(BUSY);
    vi.stubEnv('ZERNIO_URL', 'https://zernio.test');
    vi.stubEnv('ZERNIO_API_KEY', 'read-key');
    vi.stubEnv('ZERNIO_RULES_API_KEY', 'write-key');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('lists the suggestions of the accounts whose own checks Madison knows, without the ones its checks cover, and writes nothing', async () => {
    zernio([ownCheck]);
    const page = await listRuleSuggestions({ workspaceId: google.workspaceId });
    expect(page.canWrite).toBe(true);
    expect(new Set(page.items.map(({ customerId }) => customerId))).toEqual(new Set([google.customerId]));
    // The page groups the suggestions by account: only the accounts that have one, each with its name or null.
    expect(page.accounts).toEqual([
      { customerId: google.customerId, platform: 'google', name: expect.toBeOneOf([null, expect.any(String)]) },
    ]);
    expect(page.items.map(({ key }) => key)).toEqual(STARTER_RULES.map(({ key }) => key).filter((key) => key !== 'delivery-stopped'));
    expect(page.items[1]).toMatchObject({
      id: `${google.customerId}:cpa-high`,
      platform: 'google',
      why: expect.stringContaining('28 Nov'),
    });
    expect(sent.filter(({ method }) => method !== 'GET')).toEqual([]);
  });

  it('accepts one: saves it turned on through the create path, and it is not suggested again', async () => {
    zernio([ownCheck]);
    const { rule } = await decideRuleSuggestion({
      caller,
      input: { customerId: google.customerId, key: 'cpa-high', decision: 'accept', requestId: REQUEST_ID },
    });
    const writes = sent.filter(({ method }) => method !== 'GET');
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      path: 'POST /automations',
      body: {
        name: 'Cost per conversion too high',
        status: 'active',
        conditions: {
          all: [
            { metric: 'cpa', value: 37.5 },
            { metric: 'conversions', value: 2 },
          ],
        },
      },
    });
    expect(rule).toMatchObject({ name: 'Cost per conversion too high', active: true, monitoring: true });
    zernio([ownCheck, { ...(writes[0].body as object), id: 'f'.repeat(24), version: 'v1', kind: 'ad_rule' }]);
    const page = await listRuleSuggestions({ workspaceId: google.workspaceId });
    expect(page.items.map(({ key }) => key)).not.toContain('cpa-high');
  });

  it('does not suggest a rule whose name a rule has that Madison cannot read', async () => {
    zernio([ownCheck, { id: 'f'.repeat(24), name: 'Cost per conversion too high', version: 7 }]);
    const page = await listRuleSuggestions({ workspaceId: google.workspaceId });
    expect(page.items.map(({ key }) => key)).not.toContain('cpa-high');
    expect(page.items.length).toBeGreaterThan(0);
  });

  it('makes one rule of two accepts of the same suggestion at once: Zernio gets one Idempotency-Key', async () => {
    zernio([ownCheck]);
    const accept = (requestId: string) =>
      decideRuleSuggestion({ caller, input: { customerId: google.customerId, key: 'cpa-high', decision: 'accept', requestId } });
    await Promise.all([accept(REQUEST_ID), accept(crypto.randomUUID())]);
    const keys = sent.filter(({ method }) => method === 'POST').map(({ key }) => key);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  it('accepts again after the rule was deleted or changed: a new rule each time, never a replay of a rule that is gone', async () => {
    const accept = async () =>
      (
        await decideRuleSuggestion({
          caller,
          input: { customerId: google.customerId, key: 'cpa-high', decision: 'accept', requestId: REQUEST_ID },
        })
      ).rule!.id;
    zernio([ownCheck]);
    const first = await accept();
    // The person deletes it: Zernio replays the first answer, a rule that is gone, so Madison asks again as a new request.
    zernio([ownCheck]);
    const second = await accept();
    // Another rule of theirs on the account changed: a new request at once.
    zernio([ownCheck, { ...ownCheck, id: 'c'.repeat(24), name: 'A rule of mine', version: 'v2', status: 'paused' }]);
    const third = await accept();
    expect(new Set([first, second, third]).size).toBe(3);
    const keys = sent.filter(({ method }) => method === 'POST').map(({ key }) => key);
    expect(keys).toHaveLength(4);
    expect(keys[1]).toBe(keys[0]);
    expect(new Set(keys).size).toBe(3);
  });

  it('reads a new rule back never, and a replayed one only to see that it is gone', async () => {
    zernio([ownCheck]);
    const { rule } = await decideRuleSuggestion({
      caller,
      input: { customerId: google.customerId, key: 'cpa-high', decision: 'accept', requestId: REQUEST_ID },
    });
    expect(sent.filter(({ path }) => path === `GET /automations/${rule!.id}`)).toEqual([]);
  });

  it('keeps a replayed rule when its read fails for another reason, or finds it only on the second read', async () => {
    const accept = () =>
      decideRuleSuggestion({
        caller,
        input: { customerId: google.customerId, key: 'cpa-high', decision: 'accept', requestId: REQUEST_ID },
      });
    zernio([ownCheck]);
    const { rule: first } = await accept();
    let reads = 0;
    /** Zernio still has the rule, its list does not show it yet, and its first reads of it fail with `status`. */
    const failing = (status: number, times: number) => {
      reads = 0;
      zernio([ownCheck], { unlisted: [first!] });
      const real = globalThis.fetch;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: RequestInit) => {
          if (init.method === 'GET' && new URL(url).pathname.endsWith(`/automations/${first!.id}`) && reads++ < times)
            return Response.json({ error: { code: 'unavailable', message: 'Busy' } }, { status });
          return real(url, init);
        }),
      );
    };
    failing(503, 1);
    expect((await accept()).rule!.id).toBe(first!.id);
    // A copy that lags: the first read says not found, the second finds the rule.
    failing(404, 1);
    expect((await accept()).rule!.id).toBe(first!.id);
    // Three accepts, one rule: the two later ones were replays of the first.
    expect(new Set(sent.filter(({ method }) => method === 'POST').map(({ key }) => key)).size).toBe(1);
    expect(sent.filter(({ method }) => method === 'POST')).toHaveLength(3);
  });

  it('says so when another click is saving the same rule', async () => {
    zernio([ownCheck]);
    const real = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) =>
        init.method === 'POST'
          ? Response.json(
              { error: { code: 'idempotency_conflict', message: 'This Idempotency-Key is being processed. Retry shortly.' } },
              { status: 409 },
            )
          : real(url, init),
      ),
    );
    await expect(
      decideRuleSuggestion({
        caller,
        input: { customerId: google.customerId, key: 'cpa-high', decision: 'accept', requestId: REQUEST_ID },
      }),
    ).rejects.toMatchObject({ status: 409, message: 'This rule is being saved from another click. Look at the list in a moment.' });
  });

  it('gives up when Zernio keeps replaying rules that are gone', async () => {
    zernio([ownCheck]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const name = `${init.method} ${new URL(url).pathname.replace('/v2', '')}`;
        if (name === 'GET /auth/verify') return Response.json(VERIFIED);
        if (name === 'GET /automations/catalog') return Response.json(catalog());
        if (name === 'GET /automations') return Response.json({ data: [ownCheck], pagination: { nextCursor: null } });
        if (name === 'POST /automations') {
          sent.push({ method: 'POST', path: name, body: null });
          return Response.json(
            { ...JSON.parse(String(init.body)), id: 'a'.repeat(24), version: 'v1', kind: 'ad_rule' },
            { headers: { 'Idempotent-Replayed': 'true' } },
          );
        }
        return Response.json({ error: { code: 'resource_not_found', message: 'Not found' } }, { status: 404 });
      }),
    );
    await expect(
      decideRuleSuggestion({
        caller,
        input: { customerId: google.customerId, key: 'cpa-high', decision: 'accept', requestId: REQUEST_ID },
      }),
    ).rejects.toMatchObject({ status: 409, message: 'Zernio did not make the rule. Try again tomorrow.' });
    expect(sent).toHaveLength(5);
  });

  it("suggests a rule on the metric of one of Madison's checks that is paused", async () => {
    zernio([{ ...ownCheck, status: 'paused' }]);
    const page = await listRuleSuggestions({ workspaceId: google.workspaceId });
    expect(page.items.map(({ key }) => key)).toContain('delivery-stopped');
  });

  describe('with all the checks of Madison', () => {
    const accept = (key: string) =>
      decideRuleSuggestion({ caller, input: { customerId: google.customerId, key, decision: 'accept', requestId: REQUEST_ID } });
    const keysNow = async () => (await listRuleSuggestions({ workspaceId: google.workspaceId })).items.map(({ key }) => key);
    const GONE = {
      status: 409,
      message: 'This suggestion is no longer offered: it was saved or denied, or Madison does not suggest it for this account now.',
    };
    beforeEach(() => {
      const ids = Object.fromEntries(FULL_SET.map(({ check, rule }) => [rule.id, check]));
      h.findOwnRuleIds.mockImplementation(async (_db, { customerId }: { customerId: string }) =>
        customerId === google.customerId ? ids : null,
      );
    });

    it('on: does not suggest "Spend spike", keeps the others, and writes nothing', async () => {
      zernio(FULL_SET.map(({ rule }) => rule));
      const keys = await keysNow();
      expect(keys).not.toContain('spend-spike');
      expect(keys).toEqual(STARTER_RULES.map(({ key }) => key).filter((key) => key !== 'spend-spike'));
      expect(sent.filter(({ method }) => method !== 'GET')).toEqual([]);
      expect(h.insertDeniedSuggestion).not.toHaveBeenCalled();
    });

    it('known, but one of them paused or gone in Zernio: suggests "Spend spike"', async () => {
      const [first, ...rest] = FULL_SET.map(({ rule }) => rule);
      zernio([{ ...first!, status: 'paused' }, ...rest]);
      expect(await keysNow()).toContain('spend-spike');
      zernio(rest);
      expect(await keysNow()).toContain('spend-spike');
    });

    it('on: says a true sentence to an accept from a page that was open before, and saves nothing', async () => {
      zernio(FULL_SET.map(({ rule }) => rule));
      for (const key of ['spend-spike', 'budget-almost-spent']) await expect(accept(key)).rejects.toMatchObject(GONE);
      expect(sent.filter(({ method }) => method !== 'GET')).toEqual([]);
    });
  });

  it('keeps the denial of a suggestion that Madison made before, and says of its accept that it is no longer offered', async () => {
    zernio([ownCheck]);
    const decide = (decision: 'accept' | 'deny') =>
      decideRuleSuggestion({
        caller,
        input: { customerId: google.customerId, key: 'budget-almost-spent', decision, requestId: REQUEST_ID },
      });
    await expect(decide('accept')).rejects.toMatchObject({ status: 409, message: expect.stringContaining('no longer offered') });
    expect(await decide('deny')).toEqual({ rule: null });
    expect(h.denied.get(google.customerId)).toEqual(new Set(['budget-almost-spent']));
    expect(sent.filter(({ method }) => method !== 'GET')).toEqual([]);
  });

  it('leaves a rule alone that a person saved from an earlier suggestion, and does not suggest it a second time', async () => {
    const saved = (id: string, name: string, conditions: unknown[], every = '1d') => ({
      ...ownCheck,
      id: id.repeat(24),
      name,
      trigger: { type: 'schedule', every },
      conditions: { all: conditions },
    });
    zernio([
      ownCheck,
      saved('d', 'ROAS under break-even', [
        { metric: 'roas', window: 'last_7d', op: '<', value: 1 },
        { metric: 'roas', window: 'last_7d', op: '>', value: 0 },
      ]),
      saved('e', 'Budget almost spent', [{ metric: 'budget_used', window: 'today', op: '>=', value: 90 }], '1h'),
    ]);
    const page = await listRuleSuggestions({ workspaceId: google.workspaceId });
    expect(page.items.map(({ key }) => key)).not.toContain('roas-low');
    expect(sent.filter(({ method }) => method !== 'GET')).toEqual([]);
  });

  it('accepts all, one by one: each is its own rule', async () => {
    zernio([ownCheck]);
    const { items } = await listRuleSuggestions({ workspaceId: google.workspaceId });
    sent.length = 0;
    for (const { customerId, key } of items)
      await decideRuleSuggestion({ caller, input: { customerId, key, decision: 'accept', requestId: crypto.randomUUID() } });
    expect(sent.filter(({ method }) => method === 'POST').map(({ body }) => (body as { name: string }).name)).toEqual(
      items.map(({ name }) => name),
    );
  });

  it('denies one: stores it, touches nothing in Zernio, and does not suggest it again', async () => {
    zernio([ownCheck]);
    await decideRuleSuggestion({
      caller,
      input: { customerId: google.customerId, key: 'roas-low', decision: 'deny', requestId: REQUEST_ID },
    });
    expect(h.insertDeniedSuggestion).toHaveBeenCalledWith(expect.anything(), {
      workspaceId: google.workspaceId,
      customerId: google.customerId,
      key: 'roas-low',
      deniedBy: 'person@example.com',
    });
    expect(sent).toEqual([]);
    const page = await listRuleSuggestions({ workspaceId: google.workspaceId });
    expect(page.items.map(({ key }) => key)).not.toContain('roas-low');
  });

  it('refuses to accept what is not offered, and to deny a rule Madison does not have', async () => {
    zernio([ownCheck]);
    h.denied.set(google.customerId, new Set(['roas-low']));
    for (const key of ['roas-low', 'delivery-stopped'])
      await expect(
        decideRuleSuggestion({ caller, input: { customerId: google.customerId, key, decision: 'accept', requestId: REQUEST_ID } }),
      ).rejects.toMatchObject({ status: 409 });
    await expect(
      decideRuleSuggestion({ caller, input: { customerId: google.customerId, key: 'made-up', decision: 'deny', requestId: REQUEST_ID } }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      decideRuleSuggestion({ caller, input: { customerId: 'not-watched', key: 'roas-low', decision: 'deny', requestId: REQUEST_ID } }),
    ).rejects.toMatchObject({ status: 400 });
    expect(sent.filter(({ method }) => method !== 'GET')).toEqual([]);
    expect(h.insertDeniedSuggestion).not.toHaveBeenCalled();
  });
});
