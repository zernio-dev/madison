import { describe, expect, it } from 'vitest';
import { madisonAccounts, madisonConfig } from '../config';
import { reconcileFindings } from '../reconcile-findings';
import { checkOf, madisonRules, makesNow, readsHourlyWindow } from '../rules/definitions';
import { readRuleFindings } from '../rules/read-rule-findings';
import type { LiveFinding, RuleCheckState } from '../types';
import { context, liveFinding, NOW } from './fixtures';

// What a person gets from the hourly alerts when Madison adds the ones that were left out.

const config = madisonConfig();
const HOUR_MS = 3_600_000;
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR_MS).toISOString();
const rules = madisonRules(config).filter(({ checkKey }) => checkKey === 'spend-pace' || checkKey === 'zero-delivery');
type Conditions = RuleCheckState['openAlerts'][number]['conditions'];

const FASTER: Conditions = [
  { metric: 'spend', window: 'today_so_far', compareTo: 'usual', actual: 2.4 },
  { metric: 'spend', window: 'today_so_far', of: 'usual', actual: 50 },
];
const STOPPED: Conditions = [
  { metric: 'impressions', window: 'last_3h', actual: 0 },
  { metric: 'impressions', window: 'last_3h', of: 'usual', actual: 900 },
];
const SLOWER: Conditions = [
  { metric: 'spend', window: 'today_so_far', compareTo: 'usual', actual: 0 },
  { metric: 'spend', window: 'today_so_far', of: 'usual', actual: 50 },
];

const resolvedOf = ({ events }: ReturnType<typeof reconcileFindings>, live: LiveFinding[]) =>
  events.flatMap(({ type, findingId }) => (type === 'resolved' ? [live.find(({ id }) => id === findingId)!.key] : []));

/** One hourly check with every rule there: `open` has the open alerts, rule -> campaigns. */
function check(
  open: Record<string, { campaigns: string[]; conditions: Conditions; matched?: boolean }>,
  live: LiveFinding[] = [],
  over: (rule: string) => Partial<RuleCheckState> = () => ({}),
) {
  const states = rules.map((rule): RuleCheckState => {
    const { campaigns = [], conditions = [], matched = true } = open[checkOf(rule)] ?? {};
    return {
      checkKey: rule.checkKey,
      variant: rule.variant,
      ruleId: checkOf(rule),
      asMade: true,
      lastRun: { ranAt: ago(0.5), outcome: campaigns.length > 0 ? 'triggered' : 'no_match', today: '2026-10-08', hourlyThrough: ago(2) },
      openAlerts: campaigns.map((campaignId) => ({
        campaignId,
        campaignName: campaignId,
        severity: 'warning' as const,
        openedAt: ago(0.5),
        matched,
        conditions,
      })),
      ...over(checkOf(rule)),
    };
  });
  const { findings, ran, skipReasons } = readRuleFindings({ kind: 'hourly', inputs: { 'rule-checks': states }, context: context() });
  const plan = reconcileFindings({
    detected: findings,
    live,
    ranChecks: ran,
    now: NOW,
    eventTtlMs: 7 * 24 * HOUR_MS,
    resolveAfterMisses: 1,
  });
  return { ran, skipReasons, opened: plan.inserts.map(({ key }) => key), resolved: resolvedOf(plan, live), counts: plan.counts };
}
const lives = (keys: string[]) =>
  keys.map((key, index) => {
    const [checkKey, , campaignId] = key.split(':') as [LiveFinding['checkKey'], string, string];
    return liveFinding({ id: `f${index}`, key, checkKey, scope: { campaignId } });
  });

describe('the hourly alerts', () => {
  it('open one problem when more than one rule of the pace finds the same campaign, and none again at the next check', () => {
    const open = Object.fromEntries(
      ['spend-pace', 'spend-pace (budget change)', 'spend-pace (budget settling)'].map((rule) => [
        rule,
        { campaigns: ['c1'], conditions: FASTER },
      ]),
    );
    const first = check(open);
    expect(first.ran.sort()).toEqual(['spend-pace', 'zero-delivery']);
    expect(first.opened).toEqual(['spend-pace:campaign:c1']);
    expect(check(open, lives(first.opened))).toMatchObject({ opened: [], counts: { opened: 0, refreshed: 1 } });
  });

  it('add nothing to a problem that the one pace rule without hourly numbers found before the others were there', () => {
    const open = { 'spend-pace': { campaigns: ['c1'], conditions: FASTER } };
    expect(check(open, lives(['spend-pace:campaign:c1'])).opened).toEqual([]);
  });

  it('open one problem for a campaign that stopped, which also spends less than usual, and none again at the next check', () => {
    const open = {
      'zero-delivery': { campaigns: ['c1'], conditions: STOPPED },
      'spend-pace (under)': { campaigns: ['c1', 'c2'], conditions: SLOWER },
    };
    const first = check(open);
    // The other campaign is slow and did not stop: that is its own problem.
    expect(first.opened.sort()).toEqual(['spend-pace:campaign:c2', 'zero-delivery:campaign:c1']);
    expect(check(open, lives(first.opened)).opened).toEqual([]);
    // Slower came first: it closes when the campaign is told as stopped, and the other campaign stays.
    const both = check(open, lives(['spend-pace:campaign:c1', 'spend-pace:campaign:c2']));
    expect(both).toMatchObject({ opened: ['zero-delivery:campaign:c1'], resolved: ['spend-pace:campaign:c1'] });
  });

  it('tell the slow pace when the impressions are back and it is still slow, and always when nothing else tells the campaign', () => {
    const slower = { 'spend-pace (under)': { campaigns: ['c1'], conditions: SLOWER } };
    expect(check(slower, lives(['zero-delivery:campaign:c1'])).opened).toEqual(['spend-pace:campaign:c1']);
    const unmatched = { campaigns: ['c1'], conditions: STOPPED, matched: false };
    expect(check({ ...slower, 'zero-delivery': unmatched }).opened).toEqual(['spend-pace:campaign:c1']);
  });

  it('always tell what a rule finds that a person changed, also beside a campaign that stopped', () => {
    const open = {
      'zero-delivery': { campaigns: ['c1'], conditions: STOPPED },
      'spend-pace (under)': { campaigns: ['c1'], conditions: SLOWER },
    };
    const changed = check(open, [], (rule) => ({ asMade: rule !== 'spend-pace (under)' }));
    expect(changed.opened.sort()).toEqual(['spend-pace:campaign:c1', 'zero-delivery:campaign:c1']);
    // Past a budget limit that a person made lower, and slower than usual at the same time.
    const main = { 'zero-delivery': open['zero-delivery'], 'spend-pace': { campaigns: ['c1'], conditions: SLOWER } };
    expect(check(main).opened).toContain('spend-pace:campaign:c1');
  });

  it('keep a pace that was past its limit beside a campaign that stopped, also when the slower pace finds the campaign too', () => {
    const open = {
      'zero-delivery': { campaigns: ['c1'], conditions: STOPPED },
      'spend-pace (under)': { campaigns: ['c1'], conditions: SLOWER },
      // Its alert is still open, and the last run did not match.
      'spend-pace': { campaigns: ['c1'], conditions: FASTER, matched: false },
    };
    expect(check(open, lives(['spend-pace:campaign:c1']))).toMatchObject({ opened: ['zero-delivery:campaign:c1'], resolved: [] });
  });

  it('say of a rule that Zernio just made that its first run comes, and only later that it missed one', () => {
    const made = (hours: number) => check({}, [], () => ({ lastRun: null, madeAt: ago(hours) })).skipReasons;
    expect(made(0.9)).toEqual({ 'zero-delivery': 'first-run', 'cpc-blowout': 'rule-missing', 'spend-pace': 'first-run' });
    expect(made(2.1)).toEqual({ 'zero-delivery': 'run-stale', 'cpc-blowout': 'rule-missing', 'spend-pace': 'run-stale' });
  });

  it('always tell a pace that is faster than usual, or past its budget, beside a campaign that stopped', () => {
    const stopped = { campaigns: ['c1'], conditions: STOPPED };
    const pastBudget: Conditions = [
      { metric: 'budget_used', window: 'today', actual: 240 },
      { metric: 'daily_budget', window: 'today', actual: 50 },
      ...SLOWER,
    ];
    for (const conditions of [FASTER, pastBudget])
      expect(check({ 'zero-delivery': stopped, 'spend-pace': { campaigns: ['c1'], conditions } }).opened).toContain(
        'spend-pace:campaign:c1',
      );
  });

  it('open nothing at the first check after they are made when no campaign has a problem now', () => {
    expect(check({})).toMatchObject({ ran: expect.arrayContaining(['spend-pace', 'zero-delivery']), opened: [] });
  });

  it.each(madisonAccounts())(
    'judge only the hours of now on $platform, so a problem that is over gives no alert, and Zernio sends nothing',
    (account) => {
      const added = madisonRules(account).filter(({ checkKey, body }) => makesNow(checkKey) && readsHourlyWindow(body));
      const windows = new Set<string>();
      const collect = (value: unknown): void => {
        if (value === null || typeof value !== 'object') return;
        for (const [key, item] of Object.entries(value)) {
          if (key === 'window') windows.add(String(item));
          else collect(item);
        }
      };
      for (const { body } of added) {
        collect([body.conditions, body.lifecycle]);
        // No `send`: no mail and no message from Zernio.
        expect(body.actions).toEqual([{ type: 'notify' }]);
      }
      const NOW_ONLY = ['last_3h', 'today', 'today_so_far', 'yesterday'];
      expect([...windows].filter((window) => !NOW_ONLY.includes(window))).toEqual([]);
      // A day without impressions counts only while the campaign still has none today.
      const silent = added.find(({ checkKey }) => checkKey === 'zero-delivery')!.body.conditions as { any: { all: object[] }[] };
      const day = silent.any.find(({ all }) => all.some((leaf) => 'window' in leaf && leaf.window === 'yesterday'))!;
      expect(day.all).toContainEqual({ metric: 'impressions', window: 'today_so_far', op: '<=', value: 0 });
      // The pace opens on the second hour in a row.
      for (const { checkKey, body } of added) if (checkKey === 'spend-pace') expect(body.lifecycle).toMatchObject({ confirmChecks: 2 });
    },
  );
});
