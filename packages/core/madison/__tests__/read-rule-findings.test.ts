import { describe, expect, it } from 'vitest';
import { runDetectors } from '../detectors';
import { readRuleFindings } from '../rules/read-rule-findings';
import type { RuleCheckState } from '../types';
import { madisonAccount } from '../config';
import { accountClock } from '../schedule';
import { context, NOW } from './fixtures';

const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString();

function ruleState(overrides: Partial<RuleCheckState> = {}): RuleCheckState {
  return {
    checkKey: 'cpc-drift',
    ruleId: 'r1',
    lastRun: { ranAt: hoursAgo(3), outcome: 'triggered', today: '2026-10-08' },
    openAlerts: [
      {
        campaignId: 'c2',
        severity: 'critical',
        openedAt: hoursAgo(3),
        campaignName: 'Brand',
        matched: true,
        conditions: [
          { metric: 'cpc', window: 'yesterday', actual: 3.4 },
          { metric: 'spend', window: 'yesterday', actual: 340 },
          { metric: 'clicks', window: 'yesterday', actual: 10 },
        ],
      },
    ],
    ...overrides,
  };
}

// cpc-drift is two rules, the goal watch one alerting on nothing unless a test says so.
const goalWatch = (overrides: Partial<RuleCheckState> = {}) => ruleState({ ruleId: 'r-watch', openAlerts: [], ...overrides });
const withGoalWatch = (states: RuleCheckState[]) =>
  states.some(({ checkKey, ruleId }) => checkKey === 'cpc-drift' && ruleId === 'r-watch') ? states : [...states, goalWatch()];
const read = (states: RuleCheckState[], extra = {}) =>
  readRuleFindings({ kind: 'daily', inputs: { 'rule-checks': withGoalWatch(states), ...extra }, context: context() });

describe('readRuleFindings', () => {
  it('turns each open alert into a finding with the evidence its feed description reads', () => {
    expect(read([ruleState()])).toEqual({
      findings: [
        expect.objectContaining({
          key: 'cpc-drift:campaign:c2',
          severity: 'critical',
          strength: 'open',
          evidence: expect.objectContaining({
            ruleId: 'r1',
            date: '2026-10-07',
            spend: 340,
            clicks: 10,
            cpc: 34,
            ratio: 3.4,
            usualCpc: 10,
          }),
        }),
      ],
      ran: ['cpc-drift'],
      skipped: ['conversion-health', 'frequency', 'term-cpc-outlier', 'budget-limited'],
      skipReasons: {
        'conversion-health': 'rule-missing',
        frequency: 'rule-missing',
        'term-cpc-outlier': 'rule-missing',
        'budget-limited': 'rule-missing',
      },
    });
  });

  it('only keeps a live finding alive, with its reading, for an alert the rule holds open without matching it', () => {
    const held = ruleState({
      openAlerts: [{ campaignId: 'c2', severity: 'warning', openedAt: hoursAgo(30), campaignName: null, matched: false, conditions: [] }],
    });
    expect(read([held]).findings).toEqual([expect.objectContaining({ severity: 'warn', strength: 'hold', keepsReading: true })]);
  });

  it("skips a daily check whose last run judged another account day, however recent: yesterday's alerts are not today's", () => {
    const yesterdayRun = ruleState({ lastRun: { ranAt: hoursAgo(20), outcome: 'triggered', today: '2026-10-07' } });
    expect(read([yesterdayRun])).toMatchObject({ findings: [], ran: [], skipReasons: { 'cpc-drift': 'run-stale' } });
  });

  it("takes yesterday's run as current in a sweep before today's rules come due", () => {
    const yesterdayRun = ruleState({ lastRun: { ranAt: hoursAgo(20), outcome: 'triggered', today: '2026-10-07' } });
    const before = readRuleFindings({
      kind: 'daily',
      inputs: { 'rule-checks': withGoalWatch([yesterdayRun]) },
      context: { ...context({ hour: 5 }), now: new Date('2026-10-08T03:30:00.000Z') },
    });
    expect(before.ran).toEqual(['cpc-drift']);
  });

  it('counts the time that the rule has in Zernio, which a person may have changed, and gives a rule that starts now some minutes', () => {
    // The account is in Madrid, two hours before UTC in October. The last run judged the 7th; it is the 8th.
    const reasonAt = (utc: string, runsAt?: string) => {
      const now = new Date(`2026-10-08T${utc}:00.000Z`);
      const lastRun = { ranAt: '2026-10-07T04:00:30.000Z', outcome: 'triggered' as const, today: '2026-10-07' };
      return readRuleFindings({
        kind: 'daily',
        inputs: { 'rule-checks': [ruleState({ lastRun, runsAt }), goalWatch({ lastRun, runsAt })] },
        context: { ...context(), now, clock: accountClock({ now, timeZone: 'Europe/Madrid' }) },
      }).skipReasons['cpc-drift'];
    };
    // The rule of the settings runs at 06:00.
    expect(reasonAt('04:00')).toBeUndefined();
    expect(reasonAt('04:14')).toBeUndefined();
    expect(reasonAt('04:15')).toBe('run-stale');
    expect(reasonAt('06:00', '09:00')).toBeUndefined();
    expect(reasonAt('07:20', '09:00')).toBe('run-stale');
    expect(reasonAt('02:00', '03:00')).toBe('run-stale');
  });

  it('takes the day that a rule came due from now, also for a check that keeps the day before', () => {
    // 00:40 on the 9th in Madrid. The check is of the 8th, and the rule runs at 20:00: it last came due on the 8th.
    const now = new Date('2026-10-08T22:40:00.000Z');
    const clock = accountClock({ now: new Date('2026-10-08T21:59:00.000Z'), timeZone: 'Europe/Madrid' });
    const reasonOf = (today: string) => {
      const lastRun = { ranAt: `${today}T18:00:30.000Z`, outcome: 'triggered' as const, today };
      return readRuleFindings({
        kind: 'daily',
        inputs: { 'rule-checks': [ruleState({ lastRun, runsAt: '20:00' }), goalWatch({ lastRun, runsAt: '20:00' })] },
        context: { ...context(), now, clock },
      }).skipReasons['cpc-drift'];
    };
    expect(clock.date).toBe('2026-10-08');
    expect(reasonOf('2026-10-08')).toBeUndefined();
    expect(reasonOf('2026-10-07')).toBe('run-stale');
  });

  it('reads the account day of a run that recorded no evaluation from when it ran, in the account time zone', () => {
    const quiet = (ranAt: string) => ruleState({ lastRun: { ranAt, outcome: 'no_match', today: null }, openAlerts: [] });
    expect(read([quiet(hoursAgo(3))]).ran).toEqual(['cpc-drift']);
    // 22:30 UTC on the 7th is already the 8th in Berlin.
    expect(read([quiet('2026-10-07T22:30:00.000Z')]).ran).toEqual(['cpc-drift']);
    expect(read([quiet('2026-10-07T21:30:00.000Z')]).skipReasons['cpc-drift']).toBe('run-stale');
  });

  it('skips a check whose rule failed, missed its slot or does not exist, with the reason, so nothing resolves', () => {
    const cases = [
      { lastRun: { ranAt: hoursAgo(3), outcome: 'failed' as const, today: null }, reason: 'run-failed' },
      { lastRun: { ranAt: hoursAgo(30), outcome: 'triggered' as const, today: null }, reason: 'run-stale' },
      { lastRun: null, reason: 'run-stale' },
    ];
    for (const { lastRun, reason } of cases) {
      expect(read([ruleState({ lastRun })])).toMatchObject({ findings: [], ran: [], skipReasons: { 'cpc-drift': reason } });
    }
    const none = readRuleFindings({ kind: 'daily', inputs: { 'rule-checks': [] }, context: context() });
    expect(none.skipped).toEqual(['cpc-drift', 'conversion-health', 'frequency', 'term-cpc-outlier', 'budget-limited']);
    expect(none.skipReasons['cpc-drift']).toBe('rule-missing');
    expect(readRuleFindings({ kind: 'daily', inputs: { 'rule-checks': [ruleState()] }, context: context() }).skipReasons['cpc-drift']).toBe(
      'rule-missing',
    );
  });

  it("drops an open alert the last run did not evaluate: its campaign moved to the check's other rule", () => {
    const alert = {
      campaignId: 'c2',
      severity: 'warning' as const,
      openedAt: hoursAgo(50),
      campaignName: null,
      matched: false,
      conditions: [],
    };
    const leftBehind = ruleState({ openAlerts: [{ ...alert, lastEvaluatedAt: hoursAgo(27) }] });
    expect(read([leftBehind])).toMatchObject({ findings: [], ran: ['cpc-drift'] });
    const held = ruleState({ openAlerts: [{ ...alert, lastEvaluatedAt: hoursAgo(2.9) }] });
    expect(read([held]).findings).toEqual([expect.objectContaining({ strength: 'hold', keepsReading: true })]);
    const unknown = ruleState({ openAlerts: [{ ...alert, lastEvaluatedAt: null }] });
    expect(read([unknown]).findings).toHaveLength(1);
  });

  it('counts cpc-drift only once both of its rules ran, and gives one finding per campaign, the matched reading first', () => {
    expect(readRuleFindings({ kind: 'daily', inputs: { 'rule-checks': [ruleState()] }, context: context() }).ran).toEqual([]);
    expect(read([ruleState(), goalWatch({ lastRun: { ranAt: hoursAgo(30), outcome: 'triggered', today: null } })]).ran).toEqual([]);
    const heldOnUsual = ruleState({
      openAlerts: [{ campaignId: 'c2', severity: 'warning', openedAt: hoursAgo(30), campaignName: null, matched: false, conditions: [] }],
    });
    const matchedOnWatch = goalWatch({ openAlerts: ruleState().openAlerts });
    const { findings } = read([heldOnUsual, matchedOnWatch]);
    expect(findings).toEqual([
      expect.objectContaining({
        key: 'cpc-drift:campaign:c2',
        strength: 'open',
        severity: 'critical',
        evidence: expect.objectContaining({ ruleId: 'r-watch' }),
      }),
    ]);
  });

  it('says on cpc-drift evidence when the campaign goals changed', () => {
    const ctx = { ...context(), goalChangedAt: { c2: '2026-10-01T09:00:00.000Z' } };
    const [finding] = readRuleFindings({ kind: 'daily', inputs: { 'rule-checks': withGoalWatch([ruleState()]) }, context: ctx }).findings;
    expect(finding.evidence.goalChangedAt).toBe('2026-10-01T09:00:00.000Z');
  });

  it('reads each check in the sweep of its kind: a daily rule in the daily sweep, an hourly one in the hourly sweep', () => {
    const hourly = (states: RuleCheckState[]) =>
      readRuleFindings({ kind: 'hourly', inputs: { 'rule-checks': states }, context: context() });
    expect(hourly([ruleState()])).toMatchObject({ findings: [], ran: [], skipped: ['zero-delivery', 'cpc-blowout', 'spend-pace'] });
    expect(read([ruleState({ checkKey: 'zero-delivery' })]).ran).toEqual([]);
  });

  it('counts an hourly rule as current for 2 hours after its run, not a day', () => {
    const zero = (ranHoursAgo: number) =>
      ruleState({
        checkKey: 'zero-delivery',
        lastRun: { ranAt: hoursAgo(ranHoursAgo), outcome: 'no_match', today: '2026-10-08' },
        openAlerts: [],
      });
    const hourly = (states: RuleCheckState[]) =>
      readRuleFindings({ kind: 'hourly', inputs: { 'rule-checks': states }, context: context() });
    expect(hourly([zero(1)]).ran).toEqual(['zero-delivery']);
    expect(hourly([zero(3)]).ran).toEqual([]);
  });

  describe('zero-delivery', () => {
    const silentHours = [
      { metric: 'impressions', window: 'last_3h', actual: 0 },
      { metric: 'impressions', window: 'last_3h', of: 'usual', actual: 250.5 },
    ];
    const zero = ({
      conditions,
      openedHoursAgo = 1,
    }: {
      conditions: RuleCheckState['openAlerts'][number]['conditions'];
      openedHoursAgo?: number;
    }) =>
      ruleState({
        checkKey: 'zero-delivery',
        lastRun: { ranAt: hoursAgo(1), outcome: 'no_match', today: '2026-10-08' },
        openAlerts: [
          { campaignId: 'c2', severity: 'warning', openedAt: hoursAgo(openedHoursAgo), campaignName: 'Brand', matched: true, conditions },
        ],
      });
    const evidenceOf = (state: RuleCheckState) =>
      readRuleFindings({ kind: 'hourly', inputs: { 'rule-checks': [state] }, context: context() }).findings[0];

    it('reads the usual impressions of a campaign that stopped serving in the last 3 hours', () => {
      expect(evidenceOf(zero({ conditions: silentHours }))).toMatchObject({
        key: 'zero-delivery:campaign:c2',
        lifecycle: 'condition',
        severity: 'warn',
        evidence: { window: 'last_3h', hoursWithoutImpressions: 3, expectedImpressions: 251 },
      });
    });

    it('counts the hours without impressions from when the alert opened', () => {
      expect(evidenceOf(zero({ conditions: silentHours, openedHoursAgo: 5.99 })).evidence.hoursWithoutImpressions).toBe(8);
    });

    it('says the campaign was silent all of yesterday when the last 3 hours did not fire', () => {
      const yesterday = [
        { metric: 'impressions', window: 'yesterday', actual: 0 },
        { metric: 'impressions', window: 'yesterday', of: 'usual', actual: 4000.5 },
      ];
      const quietHours = [
        { metric: 'impressions', window: 'last_3h', actual: 0 },
        { metric: 'impressions', window: 'last_3h', of: 'usual', actual: 12 },
      ];
      expect(evidenceOf(zero({ conditions: [...quietHours, ...yesterday], openedHoursAgo: 9 })).evidence).toMatchObject({
        window: 'yesterday',
        hoursWithoutImpressions: null,
        expectedImpressions: 4001,
      });
      expect(evidenceOf(zero({ conditions: [...silentHours, ...yesterday] })).evidence).toMatchObject({
        window: 'last_3h',
        expectedImpressions: 251,
      });
    });
  });

  describe('cpc-blowout', () => {
    type Match = NonNullable<RuleCheckState['recentMatches']>[number];
    const paid = [
      { metric: 'cpc', window: 'last_complete_hour', actual: 6 },
      { metric: 'spend', window: 'last_complete_hour', actual: 120 },
      { metric: 'clicks', window: 'last_complete_hour', actual: 2 },
    ];
    const match = (overrides: Partial<Match> = {}): Match => ({
      id: 'c2',
      name: 'Brand',
      campaignId: 'c2',
      campaignName: null,
      conditions: paid,
      today: '2026-10-08',
      hourlyThrough: null,
      ...overrides,
    });
    const blowout = (overrides: Partial<RuleCheckState> = {}) =>
      ruleState({
        checkKey: 'cpc-blowout',
        lastRun: { ranAt: hoursAgo(1), outcome: 'no_match', today: '2026-10-08' },
        openAlerts: [],
        recentMatches: [match()],
        ...overrides,
      });
    const hourly = (states: RuleCheckState[]) =>
      readRuleFindings({ kind: 'hourly', inputs: { 'rule-checks': states }, context: context() }).findings;

    it('turns a spike into a critical event named for what the rule says, also once its alert has closed', () => {
      expect(hourly([blowout()])).toEqual([
        expect.objectContaining({
          key: 'cpc-blowout:campaign:c2:2026-10-08',
          lifecycle: 'event',
          severity: 'critical',
          title: 'Brand: cost per click spiked in the last hour',
          evidence: expect.objectContaining({ date: '2026-10-08', spend: 120, clicks: 2, cpc: 60, ratio: 6, usualCpc: 10, openedAt: null }),
        }),
      ]);
      expect(hourly([blowout({ recentMatches: [] })])).toEqual([]);
    });

    it('reports a spike a skipped sweep never read: the newest run matched nothing, an earlier one within the lookback did', () => {
      const earlier = match({
        conditions: [{ metric: 'cpc', window: 'last_complete_hour', actual: 9 }, ...paid.slice(1)],
        hourlyThrough: '2026-10-08T05:00:00.000Z',
      });
      expect(hourly([blowout({ recentMatches: [earlier] })])).toEqual([
        expect.objectContaining({ key: 'cpc-blowout:campaign:c2:2026-10-08', evidence: expect.objectContaining({ ratio: 9 }) }),
      ]);
    });

    it('keeps one event per campaign and day over several matching hours, with the newest reading', () => {
      const findings = hourly([
        blowout({ recentMatches: [match(), match({ conditions: [{ metric: 'cpc', window: 'last_complete_hour', actual: 9 }] })] }),
      ]);
      expect(findings.map(({ key, evidence }) => [key, evidence.ratio])).toEqual([['cpc-blowout:campaign:c2:2026-10-08', 6]]);
    });

    it('dates the event on the account day of the hour it judged, not the day the run fell on', () => {
      // The hour that ended at 23:00 in Berlin on the 7th, read by a run just after midnight.
      const [finding] = hourly([blowout({ recentMatches: [match({ hourlyThrough: '2026-10-07T21:00:00.000Z' })] })]);
      expect(finding).toMatchObject({ key: 'cpc-blowout:campaign:c2:2026-10-07', evidence: { date: '2026-10-07' } });
    });

    it('prices an hour that spent without a click as one click, with no ratio to its usual', () => {
      const clickless = [
        { metric: 'clicks', window: 'last_complete_hour', actual: 0 },
        { metric: 'spend', window: 'last_complete_hour', actual: 140 },
      ];
      const [finding] = hourly([blowout({ recentMatches: [match({ conditions: clickless })] })]);
      expect(finding.evidence).toMatchObject({ spend: 140, clicks: 0, cpc: 140, ratio: null, usualCpc: null });
    });
  });

  it('reports a rule-checks read that failed as a failed read, not as missing rules', () => {
    const failed = readRuleFindings({ kind: 'daily', inputs: {}, context: context() });
    expect(failed).toMatchObject({ findings: [], ran: [] });
    expect(new Set(Object.values(failed.skipReasons))).toEqual(new Set(['read-failed']));
  });

  it('rebuilds the pace reading through the hour the rule read up to, on the account clock', () => {
    const pace = (conditions: RuleCheckState['openAlerts'][number]['conditions'], ruleId = 'r-pace') =>
      ruleState({
        checkKey: 'spend-pace',
        ruleId,
        lastRun: { ranAt: hoursAgo(1), outcome: 'triggered', today: '2026-10-08', hourlyThrough: '2026-10-08T08:00:00.000Z' },
        openAlerts: [{ campaignId: 'c2', severity: 'warning', openedAt: hoursAgo(1), campaignName: 'Brand', matched: true, conditions }],
      });
    const budgetChange = pace([], 'r-budget');
    const under = { ...pace([], 'r-under'), openAlerts: [] };
    const settling = { ...pace([], 'r-settling'), openAlerts: [] };
    const hourly = (states: RuleCheckState[]) =>
      readRuleFindings({ kind: 'hourly', inputs: { 'rule-checks': states }, context: context() }).findings;
    const [finding] = hourly([
      pace([
        { metric: 'budget_used', window: 'today', actual: 90 },
        { metric: 'daily_budget', window: 'today', actual: 50 },
        { metric: 'spend', window: 'today_so_far', compareTo: 'usual_deviation', actual: 4.5 },
        { metric: 'spend', window: 'today_so_far', compareTo: 'usual', actual: 1.8 },
        { metric: 'spend', window: 'today_so_far', of: 'usual', actual: 20 },
        { metric: 'clicks', window: 'today_so_far', actual: 6 },
      ]),
      under,
      { ...budgetChange, openAlerts: [] },
      settling,
    ]);
    expect(finding).toMatchObject({
      key: 'spend-pace:campaign:c2',
      lifecycle: 'condition',
      evidence: { hour: 9, spentSoFar: 36, baselineSoFar: 20, ratio: 1.8, dailyBudget: 50, overBudget: false, clicksSoFar: 6, cpcSoFar: 6 },
    });
    const [overBudget] = hourly([
      { ...pace([]), openAlerts: [] },
      under,
      pace(
        [
          { metric: 'budget_used', window: 'today', actual: 240 },
          { metric: 'daily_budget', window: 'today', actual: 50 },
        ],
        'r-budget',
      ),
      settling,
    ]);
    expect(overBudget.evidence).toMatchObject({ overBudget: true, dailyBudget: 50, spentSoFar: null, ratio: null });
  });

  it('reads the pace hour on a Meta account behind UTC, which has no budget rule and never reads over budget', () => {
    const meta = madisonAccount('act_1234567890');
    const pace = (ruleId: string, openAlerts: RuleCheckState['openAlerts']) =>
      ruleState({
        checkKey: 'spend-pace',
        ruleId,
        lastRun: { ranAt: hoursAgo(1), outcome: 'no_match', today: '2026-10-08', hourlyThrough: '2026-10-08T05:00:00.000Z' },
        openAlerts,
      });
    const matched = pace('r-pace', [
      {
        campaignId: 'c2',
        severity: 'warning',
        openedAt: hoursAgo(1),
        campaignName: 'Leads',
        matched: true,
        conditions: [
          { metric: 'spend', window: 'today_so_far', compareTo: 'usual', actual: 2 },
          { metric: 'spend', window: 'today_so_far', of: 'usual', actual: 20 },
        ],
      },
    ]);
    const result = readRuleFindings({
      kind: 'hourly',
      inputs: { 'rule-checks': [matched, pace('r-under', [])] },
      context: { ...context(), config: meta },
    });
    expect(result.ran).toContain('spend-pace');
    // 05:00 UTC is 01:00 in New York: the last hour read is hour 0.
    expect(result.findings[0].evidence).toMatchObject({ hour: 0, spentSoFar: 40, overBudget: false, dailyBudget: null });

    const leftBehind = (hours: number) =>
      pace('r-pace', [
        {
          campaignId: 'c2',
          severity: 'warning',
          openedAt: hoursAgo(9),
          campaignName: 'Leads',
          matched: true,
          conditions: [],
          lastEvaluatedAt: hoursAgo(hours),
        },
      ]);
    const during = readRuleFindings({
      kind: 'hourly',
      inputs: { 'rule-checks': [leftBehind(2), pace('r-under', [])] },
      context: { ...context(), config: meta },
    });
    expect(during.findings).toEqual([expect.objectContaining({ key: 'spend-pace:campaign:c2', strength: 'hold', keepsReading: true })]);
    const after = readRuleFindings({
      kind: 'hourly',
      inputs: { 'rule-checks': [leftBehind(6), pace('r-under', [])] },
      context: { ...context(), config: meta },
    });
    expect(after.findings).toEqual([]);
  });

  describe('budget-limited', () => {
    const window = '8_to_2_days_ago';
    const shares = ({ budget, rank }: { budget: number; rank: number }) => [
      { metric: 'search_budget_lost_impression_share', window, actual: budget },
      { metric: 'search_rank_lost_impression_share', window, actual: rank },
      { metric: 'search_impression_share', window, actual: 100 - budget - rank },
      { metric: 'impressions', window, actual: 4000 },
      { metric: 'spend', window, actual: 200 },
    ];
    const budgetRule = (campaignId = 'c1') =>
      ruleState({
        checkKey: 'budget-limited',
        ruleId: 'r-budget',
        openAlerts: [
          {
            campaignId,
            severity: 'warning',
            openedAt: hoursAgo(3),
            campaignName: 'Search',
            matched: true,
            conditions: shares({ budget: 25.04, rank: 10 }),
          },
        ],
      });
    const rankRule = () =>
      ruleState({
        checkKey: 'budget-limited',
        variant: 'rank',
        ruleId: 'r-rank',
        openAlerts: [
          {
            campaignId: 'c1',
            severity: 'warning',
            openedAt: hoursAgo(3),
            campaignName: 'Search',
            matched: true,
            conditions: shares({ budget: 25, rank: 55 }),
          },
        ],
      });
    const budgetFindings = (states: RuleCheckState[], extra = {}) =>
      read([...states], extra).findings.filter(({ checkKey }) => checkKey === 'budget-limited');

    it('keeps the budget and rank findings apart, under the keys the detector used, rank as info', () => {
      expect(budgetFindings([budgetRule(), rankRule()])).toEqual([
        expect.objectContaining({
          key: 'budget-limited:campaign:c1:budget',
          severity: 'warn',
          evidence: expect.objectContaining({
            days: 7,
            lostToBudget: 25,
            lostToRank: 10,
            searchImpressionShare: 65,
            impressions: 4000,
            spend: 200,
            pricedOut: false,
          }),
        }),
        expect.objectContaining({ key: 'budget-limited:campaign:c1:rank', severity: 'info' }),
      ]);
    });

    it('turns to info on a campaign the cpc-drift rule of the same run found overpriced', () => {
      const result = runDetectors({
        kind: 'daily',
        inputs: { 'rule-checks': withGoalWatch([ruleState(), budgetRule('c2'), rankRule()]) },
        context: context(),
      });
      expect(result.findings.filter(({ key }) => !key.endsWith(':rank')).map((finding) => [finding.checkKey, finding.severity])).toEqual([
        ['cpc-drift', 'critical'],
        ['budget-limited', 'info'],
      ]);
    });
  });

  describe('keyword and search-term checks', () => {
    const AUDIT_DAYS = '29_to_2_days_ago';
    const WEEK = '7_to_1_days_ago';
    const match = ({
      id,
      name,
      campaignId = 'c1',
      campaignName = 'Brand',
      window = AUDIT_DAYS,
      spend,
      clicks,
      cpc,
      ratio,
      conversions = 0,
    }: {
      id: string;
      name: string;
      campaignId?: string;
      campaignName?: string;
      window?: string;
      spend: number;
      clicks: number;
      cpc?: number;
      ratio?: number;
      conversions?: number;
    }) => ({
      id,
      name,
      campaignId,
      campaignName,
      conditions: [
        { metric: 'spend', window, actual: spend },
        { metric: 'conversions', window, actual: conversions },
        ...(cpc === undefined
          ? []
          : [
              { metric: 'cpc', window, actual: cpc },
              { metric: 'cpc', window, compareTo: 'campaign', actual: ratio ?? null },
            ]),
        { metric: 'clicks', window, actual: clicks },
      ],
    });
    const searchRule = (overrides: Partial<RuleCheckState>): RuleCheckState => ({
      checkKey: 'keyword-waste',
      ruleId: 'r-kw',
      openAlerts: [],
      matches: [],
      lastRun: { ranAt: hoursAgo(4), outcome: 'triggered', today: '2026-10-08', matchedTotal: 0 },
      ...overrides,
    });
    const weekly = (states: RuleCheckState[]) =>
      readRuleFindings({ kind: 'weekly', inputs: { 'rule-checks': states }, context: context() });
    const wasteRules = (keywords: RuleCheckState['matches'], terms: RuleCheckState['matches'] = [], matchedTotal?: number) => [
      searchRule({
        matches: keywords,
        lastRun: { ranAt: hoursAgo(4), outcome: 'triggered', today: '2026-10-08', matchedTotal: matchedTotal ?? keywords?.length ?? 0 },
      }),
      searchRule({ checkKey: 'search-term-waste', ruleId: 'r-st', matches: terms }),
    ];

    it("gives one finding per campaign from the last run's matches, with the detector's evidence and severity from its spend", () => {
      const result = weekly(
        wasteRules([
          match({ id: 'g1~k1', name: 'road bike', spend: 180, clicks: 30 }),
          match({ id: 'g1~k2', name: 'bike rental', spend: 150, clicks: 12 }),
          match({ id: 'g9~k3', name: 'bike stand', campaignId: 'c9', campaignName: 'Generic', spend: 60, clicks: 4 }),
        ]),
      );
      expect(result.ran).toEqual(['keyword-waste', 'search-term-waste']);
      expect(result.findings).toEqual([
        expect.objectContaining({
          key: 'keyword-waste:campaign:c1',
          severity: 'critical',
          strength: 'open',
          lifecycle: 'condition',
          title: 'Brand spent 330.00 on 2 keywords with no conversions in 28 days',
          evidence: {
            ruleId: 'r-kw',
            spend: 330,
            keywords: 2,
            topKeywords: 'road bike (180.00), bike rental (150.00)',
            clicks: 42,
            conversions: 0,
            days: 28,
            truncated: false,
          },
        }),
        expect.objectContaining({
          key: 'keyword-waste:campaign:c9',
          severity: 'warn',
          evidence: expect.objectContaining({ spend: 60, keywords: 1 }),
        }),
      ]);
    });

    it('lists each search term of a campaign once, as the rule summed it over its ad groups, and always warns', () => {
      const [finding, other] = weekly(
        wasteRules(
          [],
          [
            match({ id: 'c1~free bikes', name: 'free bikes', spend: 400, clicks: 60 }),
            match({ id: 'c1~bike lights', name: 'bike lights', spend: 55, clicks: 9 }),
            match({ id: 'c9~free bikes', name: 'free bikes', campaignId: 'c9', campaignName: 'Generic', spend: 70, clicks: 8 }),
          ],
        ),
      ).findings;
      expect(finding).toMatchObject({
        key: 'search-term-waste:campaign:c1',
        severity: 'warn',
        title: 'Brand spent 455.00 on 2 search terms with no conversions in 28 days',
        evidence: { spend: 455, terms: 2, topTerms: 'free bikes (400.00), bike lights (55.00)', clicks: 69, conversions: 0, days: 28 },
      });
      expect(other).toMatchObject({ key: 'search-term-waste:campaign:c9', evidence: { spend: 70, terms: 1 } });
    });

    it('says when the run matched more than it recorded', () => {
      const [finding] = weekly(wasteRules([match({ id: 'g1~k1', name: 'road bike', spend: 180, clicks: 30 })], [], 340)).findings;
      expect(finding.evidence.truncated).toBe(true);
    });

    it('finds nothing on a run that matched nothing, so its findings resolve', () => {
      const quiet = [
        searchRule({ lastRun: { ranAt: hoursAgo(4), outcome: 'no_match', today: null } }),
        searchRule({ checkKey: 'search-term-waste', ruleId: 'r-st' }),
      ];
      expect(weekly(quiet)).toMatchObject({ findings: [], ran: ['keyword-waste', 'search-term-waste'] });
    });

    it('skips a weekly check whose rule did not run today, or failed while its history loads', () => {
      const yesterday = searchRule({ lastRun: { ranAt: hoursAgo(28), outcome: 'triggered', today: '2026-10-07' } });
      expect(weekly([yesterday, searchRule({ checkKey: 'search-term-waste', ruleId: 'r-st' })]).skipReasons).toMatchObject({
        'keyword-waste': 'run-stale',
      });
      const loading = searchRule({ lastRun: { ranAt: hoursAgo(4), outcome: 'failed', today: null } });
      expect(weekly([loading, searchRule({ checkKey: 'search-term-waste', ruleId: 'r-st' })]).skipReasons).toMatchObject({
        'keyword-waste': 'run-failed',
      });
    });

    it('names the negative that blocks each keyword, converting ones first, critical when one converted', () => {
      const negatives = [
        { text: 'used', matchType: 'BROAD', campaignId: 'c1', adGroupId: null },
        { text: 'bike jobs', matchType: 'EXACT', campaignId: 'c1', adGroupId: 'g2' },
        { text: 'free', matchType: 'PHRASE', campaignId: null, adGroupId: null },
      ];
      const blocked = searchRule({
        checkKey: 'negative-conflict',
        ruleId: 'r-neg',
        matches: [
          match({ id: 'g1~k1', name: 'used bike parts', spend: 120, clicks: 60 }),
          match({ id: 'g2~k2', name: 'bike jobs', spend: 50, clicks: 20, conversions: 2 }),
          match({ id: 'g1~k3', name: 'quiet bike', spend: 0, clicks: 0 }),
          match({ id: 'g5~k4', name: 'free city bike', campaignId: 'c2', campaignName: 'Competitor', spend: 0, clicks: 0 }),
        ],
      });
      const result = readRuleFindings({
        kind: 'weekly',
        inputs: { 'rule-checks': [...wasteRules([]), blocked], negatives },
        context: context(),
      });
      expect(result.findings.map(({ key, severity, title }) => [key, severity, title])).toEqual([
        ['negative-conflict:campaign:c1', 'critical', '3 keywords in Brand are blocked by our own negatives'],
        ['negative-conflict:campaign:c2', 'warn', '1 keyword in Competitor is blocked by our own negatives'],
      ]);
      expect(result.findings[0].evidence).toEqual({
        ruleId: 'r-neg',
        keywords: 3,
        topKeywords: 'bike jobs <- "bike jobs" (exact, ad group); used bike parts <- "used" (broad, campaign); quiet bike',
        spend: 170,
        clicks: 80,
        conversions: 2,
        days: 28,
        truncated: false,
      });
      expect(result.findings[1].evidence.topKeywords).toBe('free city bike <- "free" (phrase, shared list)');
    });

    it("names the priciest terms of the week and the campaign's own cost per click in the daily sweep", () => {
      const outlier = searchRule({
        checkKey: 'term-cpc-outlier',
        ruleId: 'r-out',
        matches: [
          match({ id: 'c1~ebike battery', name: 'ebike battery', window: WEEK, spend: 90, clicks: 2, cpc: 45, ratio: 15 }),
          match({ id: 'c1~cargo trike', name: 'cargo trike', window: WEEK, spend: 240, clicks: 1, cpc: 240, ratio: 80, conversions: 0.5 }),
        ],
      });
      const result = readRuleFindings({ kind: 'daily', inputs: { 'rule-checks': [outlier] }, context: context() });
      expect(result.ran).toEqual(['term-cpc-outlier']);
      expect(result.findings).toEqual([
        expect.objectContaining({
          key: 'term-cpc-outlier:campaign:c1',
          severity: 'critical',
          title: 'Brand paid up to 240.00 a click on 2 search terms, against 3.00 for the campaign',
          evidence: {
            ruleId: 'r-out',
            terms: 2,
            spend: 330,
            clicks: 3,
            conversions: 0.5,
            topTerms: 'cargo trike (240.00/click), ebike battery (45.00/click)',
            campaignCpc: 3,
            days: 7,
            truncated: false,
          },
        }),
      ]);
    });
  });
});
