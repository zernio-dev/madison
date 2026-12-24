import { describe, expect, it, vi } from 'vitest';
import type { ZodType } from 'zod';
import { madisonConfig } from '@madison/core/madison/config';
import { madisonRules } from '@madison/core/madison/rules/definitions';
import { accountClock } from '@madison/core/madison/schedule';
import { fetchRuleChecks } from './fetch-rule-checks';
import { fetchUserRules } from './fetch-user-rules';
import type { SourceContext } from './types';

const NOW = new Date('2026-11-12T10:07:00Z');

const rule = (id: string, name: string, overrides: { enabled?: boolean; createdAt?: string } = {}) => ({
  id,
  name,
  enabled: true,
  createdAt: '2026-11-01T00:00:00.000Z',
  ...overrides,
});
const rules = [
  rule('r-zero', 'Madison: Google zero-delivery'),
  rule('r-drift', 'Madison: Google cpc-drift'),
  rule('r-mine', 'Pause losers'),
  rule('r-lookalike', '2 - (Google) Spending faster than usual or twice its daily budget'),
  rule('r-kw', '15 - (Google) Keywords spending without conversions'),
];
const silent = [
  { metric: 'impressions', window: 'last_3h', op: '<=', value: 0, actual: 0, met: true },
  { metric: 'impressions', window: 'last_3h', of: 'usual', op: '>=', value: 50, actual: 310, met: true },
];
const run = {
  id: 'k1',
  ranAt: '2026-11-12T10:00:00.000Z',
  outcome: 'no_match',
  objectsEvaluated: 4,
  actedObjectIds: [],
  error: null,
  evaluation: {
    today: '2026-11-12',
    timezone: 'Europe/Madrid',
    hourlyThrough: '2026-11-12T08:00:00.000Z',
    matched: [{ id: 'c1', name: 'Brand', campaignId: 'c1', matched: true, conditions: silent }],
    actions: [],
  },
};
const alert = {
  id: 'a1',
  ruleId: 'r-zero',
  objectId: 'c1',
  state: 'open',
  severity: 'warning',
  openedAt: '2026-11-12T07:00:20.000Z',
  lastMatchedAt: '2026-11-12T10:00:20.000Z',
  lastEvaluatedAt: '2026-11-12T10:00:20.000Z',
};

type Call = { path: string; params: Record<string, string | undefined> };
/** What madison_own_rules holds: r-lookalike has a Madison name, but a person made it. */
const OWN_IDS = { 'r-zero': 'zero-delivery', 'r-drift': 'cpc-drift', 'r-kw': 'keyword-waste' };
interface Responses {
  ownIds?: Record<string, string>;
  rules?: unknown[];
  runs?: unknown[] | ((ruleId: string) => unknown[]);
  alertPages?: Array<{ alerts: unknown[]; nextCursor: string | null }>;
  kind?: SourceContext['kind'];
}

function contextWith(responses: Responses): { context: SourceContext; calls: Call[]; paths: () => string[] } {
  const calls: Call[] = [];
  const alertPages = [...(responses.alertPages ?? [{ alerts: [], nextCursor: null }])];
  const allRules = responses.rules ?? rules;
  const get = async <T>(path: string, params: Record<string, string | undefined>, schema: ZodType<T>): Promise<T> => {
    calls.push({ path, params });
    if (path.endsWith('/runs')) {
      const runs = typeof responses.runs === 'function' ? responses.runs(path.split('/').at(-2)!) : (responses.runs ?? []);
      return schema.parse({ runs: runs.slice(0, Number(params.limit)) });
    }
    if (path === '/api/v1/ads/rules/alerts') return schema.parse(alertPages.shift());
    return schema.parse({ rules: allRules.slice(Number(params.skip), Number(params.skip) + Number(params.limit)) });
  };
  const context: SourceContext = {
    kind: responses.kind ?? 'hourly',
    client: { get },
    config: madisonConfig(),
    now: NOW,
    clock: accountClock({ now: NOW, timeZone: madisonConfig().timeZone }),
    logger: { info: vi.fn(), warn: vi.fn() },
    sleep: async () => {},
    changeEventCursor: null,
    readOwnRuleIds: async () => responses.ownIds ?? OWN_IDS,
    unfollowedRuleIds: new Set(),
  };
  return { context, calls, paths: () => calls.map(({ path }) => path) };
}

describe("Madison's own rules and people's rules", () => {
  it("reads each rule once: Madison's own one as its check, and a rule a person made on the Rules page as a user rule", async () => {
    // A rule made on the Rules page, from words or from a starter rule is a person's: its id is not in madison_own_rules.
    const both = [
      { ...rule('r-zero', 'Madison: Google zero-delivery'), level: 'campaign', actions: [{ type: 'notify' }] },
      { ...rule('r-page', 'Spend watch'), level: 'campaign', actions: [{ type: 'notify' }] },
    ];
    const alerts = [alert, { ...alert, id: 'a2', ruleId: 'r-page' }];
    const read = () => contextWith({ rules: both, runs: [run], alertPages: [{ alerts, nextCursor: null }] }).context;
    expect((await fetchRuleChecks.fetch(read(), {})).map(({ ruleId }) => ruleId)).toEqual(['r-zero']);
    const people = await fetchUserRules.fetch(read(), {});
    expect(people.map(({ ruleId }) => ruleId)).toEqual(['r-page']);
    expect(people[0].openAlerts.map(({ objectId }) => objectId)).toEqual(['c1']);
  });
});

describe('fetchRuleChecks', () => {
  it("reads Madison's rules of the sweep's kind, each with its last run, and the account's open alerts in one call", async () => {
    const { context, calls, paths } = contextWith({
      runs: [run],
      alertPages: [{ alerts: [alert, { ...alert, id: 'a2', ruleId: 'r-other', objectId: 'c9' }], nextCursor: null }],
    });

    expect(await fetchRuleChecks.fetch(context, {})).toEqual([
      {
        checkKey: 'zero-delivery',
        variant: null,
        ruleId: 'r-zero',
        madeAt: '2026-11-01T00:00:00.000Z',
        asMade: false,
        lastRun: { ranAt: '2026-11-12T10:00:00.000Z', outcome: 'no_match', today: '2026-11-12', hourlyThrough: '2026-11-12T08:00:00.000Z' },
        openAlerts: [
          {
            campaignId: 'c1',
            severity: 'warning',
            openedAt: '2026-11-12T07:00:20.000Z',
            lastEvaluatedAt: '2026-11-12T10:00:20.000Z',
            campaignName: 'Brand',
            matched: true,
            conditions: [
              { metric: 'impressions', window: 'last_3h', actual: 0, met: true },
              { metric: 'impressions', window: 'last_3h', of: 'usual', actual: 310, met: true },
            ],
          },
        ],
      },
    ]);
    expect(paths()).toEqual(['/api/v1/ads/rules', '/api/v1/ads/rules/alerts', '/api/v1/ads/rules/r-zero/runs']);
    expect(calls[1].params).toMatchObject({ accountId: madisonConfig().socialAccountId, adAccountId: madisonConfig().customerId });
  });

  it('says of each rule whether it still judges what Madison wrote', async () => {
    const definition = madisonRules(madisonConfig()).find(({ checkKey }) => checkKey === 'zero-delivery')!;
    const asWritten = { ...rule('r-zero', 'Any name'), ...definition.body, id: 'r-zero' };
    const asMade = async (stored: object) => {
      const { context } = contextWith({ rules: [stored], runs: [run], alertPages: [{ alerts: [], nextCursor: null }] });
      return (await fetchRuleChecks.fetch(context, {}))[0]!.asMade;
    };
    expect(await asMade(asWritten)).toBe(true);
    expect(await asMade({ ...asWritten, filters: [], cooldownMinutes: 60 })).toBe(true);
    expect(await asMade({ ...asWritten, lifecycle: { confirmChecks: 3 } })).toBe(false);
    expect(await asMade({ ...asWritten, conditions: { all: [] } })).toBe(false);
  });

  it('reads every page of the open alerts, and an alert its run did not match as held', async () => {
    const second = { ...alert, id: 'a0', objectId: 'c7' };
    const { context, calls } = contextWith({
      runs: [{ ...run, evaluation: null }],
      alertPages: [
        { alerts: [alert], nextCursor: 'a1' },
        { alerts: [second], nextCursor: null },
      ],
    });

    const [state] = await fetchRuleChecks.fetch(context, {});
    expect(state.lastRun).toMatchObject({ today: null, hourlyThrough: null });
    expect(state.openAlerts.map(({ campaignId, matched, conditions }) => ({ campaignId, matched, conditions }))).toEqual([
      { campaignId: 'c1', matched: false, conditions: [] },
      { campaignId: 'c7', matched: false, conditions: [] },
    ]);
    expect(calls.filter(({ path }) => path.endsWith('/alerts')).map(({ params }) => params.cursor)).toEqual([undefined, 'a1']);
  });

  it('reads every page of the rules list', async () => {
    const filler = Array.from({ length: 100 }, (_, index) => rule(`r-${index}`, `Customer rule ${index}`));
    const { context, calls } = contextWith({ rules: [...filler, ...rules], runs: [run] });

    expect((await fetchRuleChecks.fetch(context, {})).map(({ ruleId }) => ruleId)).toEqual(['r-zero']);
    expect(calls.filter(({ path }) => path === '/api/v1/ads/rules').map(({ params }) => params.skip)).toEqual(['0', '100']);
  });

  it('counts only enabled rules, and of a rule two syncs created at once reads the oldest, the one the sync keeps', async () => {
    const name = '1 - (Google) No impressions for 3 hours or all of yesterday';
    const duplicated = [
      rule('r-newer', name, { createdAt: '2026-11-02T00:00:00.000Z' }),
      rule('r-disabled', name, { enabled: false, createdAt: '2026-10-01T00:00:00.000Z' }),
      rule('r-older', name, { createdAt: '2026-11-01T00:00:00.000Z' }),
    ];
    const turnedOff = new Set<string>();
    const { context } = contextWith({
      rules: duplicated,
      runs: [run],
      ownIds: { 'r-newer': 'zero-delivery', 'r-disabled': 'zero-delivery', 'r-older': 'zero-delivery' },
    });

    expect((await fetchRuleChecks.fetch({ ...context, turnedOff }, {})).map(({ ruleId }) => ruleId)).toEqual(['r-older']);
    expect([...turnedOff]).toEqual(['zero-delivery']);
  });

  it('reads an event rule from its runs within the lookback: a spike an earlier run matched is still there after it cleared', async () => {
    const spiked = [{ metric: 'cpc', window: 'last_complete_hour', op: '>=', value: 5, actual: 7, met: true }];
    const hourRun = (hoursAgo: number, matched: unknown[]) => {
      const ranAt = new Date(Date.parse('2026-11-12T10:00:00.000Z') - hoursAgo * 60 * 60 * 1000).toISOString();
      return { ...run, ranAt, evaluation: { ...run.evaluation, hourlyThrough: ranAt, matched } };
    };
    const spike = { id: 'c1', name: 'Brand', campaignId: 'c1', matched: true, conditions: spiked };
    const runs = [
      hourRun(0, []),
      hourRun(1, [spike]),
      hourRun(2, []),
      hourRun(3, []),
      hourRun(4, []),
      hourRun(5, []),
      hourRun(7, [{ ...spike, id: 'c-old' }]),
    ];
    const { context, calls } = contextWith({
      rules: [rule('r-blowout', 'Renamed in Zernio')],
      runs,
      ownIds: { 'r-blowout': 'cpc-blowout' },
    });

    const [state] = await fetchRuleChecks.fetch(context, {});
    expect(state.lastRun).toMatchObject({ ranAt: '2026-11-12T10:00:00.000Z' });
    expect(state.recentMatches).toEqual([
      {
        id: 'c1',
        name: 'Brand',
        campaignId: 'c1',
        campaignName: null,
        conditions: [{ metric: 'cpc', window: 'last_complete_hour', actual: 7, met: true }],
        today: '2026-11-12',
        hourlyThrough: '2026-11-12T09:00:00.000Z',
      },
    ]);
    expect(calls.find(({ path }) => path.endsWith('/runs'))?.params.limit).toBe('6');
  });

  it('reads a keyword rule from its last run alone: every match with its campaign, how many it matched in all, and no alerts', async () => {
    const spent = [{ metric: 'spend', window: '29_to_2_days_ago', op: '>=', value: 50, actual: 180, met: true }];
    const keywordRun = {
      ...run,
      outcome: 'triggered',
      evaluation: {
        today: '2026-11-12',
        timezone: 'Europe/Madrid',
        matchedTotal: 230,
        actions: [],
        matched: [
          {
            id: 'g1~k1',
            name: 'road bike',
            campaignId: 'c1',
            campaignName: 'Brand',
            matched: true,
            conditions: spent,
            readings: [{ metric: 'clicks', window: '29_to_2_days_ago', actual: 30 }],
          },
        ],
      },
    };
    const { context, paths } = contextWith({ runs: [keywordRun], kind: 'weekly' });

    expect(await fetchRuleChecks.fetch(context, {})).toEqual([
      {
        checkKey: 'keyword-waste',
        variant: null,
        ruleId: 'r-kw',
        madeAt: '2026-11-01T00:00:00.000Z',
        asMade: false,
        openAlerts: [],
        lastRun: { ranAt: '2026-11-12T10:00:00.000Z', outcome: 'triggered', today: '2026-11-12', hourlyThrough: null, matchedTotal: 230 },
        matches: [
          {
            id: 'g1~k1',
            name: 'road bike',
            campaignId: 'c1',
            campaignName: 'Brand',
            conditions: [
              { metric: 'spend', window: '29_to_2_days_ago', actual: 180, met: true },
              { metric: 'clicks', window: '29_to_2_days_ago', actual: 30 },
            ],
          },
        ],
      },
    ]);
    expect(paths()).toEqual(['/api/v1/ads/rules', '/api/v1/ads/rules/r-kw/runs']);
  });

  it('reads the time at which a daily rule runs first, and leaves out a rule with no time', async () => {
    const times = [
      { days: ['mon'], at: '09:00' },
      { days: ['mon'], at: '04:30' },
    ];
    const read = async (schedule: unknown) =>
      (await fetchRuleChecks.fetch(contextWith({ kind: 'daily', rules: [{ ...rule('r-drift', 'Any'), schedule }] }).context, {}))[0];
    expect((await read({ times }))?.runsAt).toBe('04:30');
    for (const none of [{ times: null, everyMinutes: 60 }, undefined, { times: [{ at: 'soon' }] }])
      expect(await read(none)).toMatchObject({ checkKey: 'cpc-drift' });
    expect(await read({ times: null, everyMinutes: 60 })).not.toHaveProperty('runsAt');
  });
});

describe('whether an alert of Madison is on the login', () => {
  const look = async (responses: Responses) => {
    const { context, calls } = contextWith(responses);
    context.madisonRulesHere = { any: null };
    await fetchRuleChecks.fetch(context, {}).catch(() => {});
    return { any: context.madisonRulesHere.any, lists: calls.filter(({ path }) => path === '/api/v1/ads/rules').length };
  };
  it.each<[string, Responses, boolean | null]>([
    ['one of them is there', {}, true],
    ['one is there and turned off', { rules: [rule('r-drift', 'x', { enabled: false })] }, true],
    ["only a person's rules are there", { rules: [rule('r-mine', 'Pause losers')] }, false],
    [
      'only one that reads hourly numbers is there',
      { rules: [rule('r-hourly', 'x')], ownIds: { 'r-hourly': 'zero-delivery', 'r-other': 'cpc-drift' } },
      null,
    ],
    ['the list is empty', { rules: [] }, false],
    ['Madison knows none of its own', { ownIds: {}, rules: [] }, null],
  ])('%s', async (_name, responses, any) => {
    expect(await look(responses)).toEqual({ any, lists: 1 });
  });
  it('is not known when a page of the list fails', async () => {
    const { context } = contextWith({ rules: Array.from({ length: 150 }, (_, index) => rule(`r-${index}`, 'x')) });
    context.madisonRulesHere = { any: null };
    const { get } = context.client;
    context.client = {
      ...context.client,
      get: async (path, params, schema) => {
        if (params?.skip && params.skip !== '0') throw new Error('the second page did not come');
        return get(path, params, schema);
      },
    };
    await expect(fetchRuleChecks.fetch(context, {})).rejects.toThrow('the second page');
    expect(context.madisonRulesHere.any).toBeNull();
  });
});
