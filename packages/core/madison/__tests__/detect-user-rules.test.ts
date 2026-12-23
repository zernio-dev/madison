import { describe, expect, it } from 'vitest';
import { isTriageProblem } from '../decide-triage';
import { detectUserRules } from '../detectors/detect-user-rules';
import { describeFinding } from '../feed/describe-finding';
import { reconcileFindings } from '../reconcile-findings';
import type { DetectedFinding, LiveFinding, UserRuleAlert, UserRuleState } from '../types';
import { context } from './fixtures';

const alert = (overrides: Partial<UserRuleAlert> = {}): UserRuleAlert => ({
  objectId: 'c1',
  objectName: 'Brand',
  campaignId: 'c1',
  campaignName: 'Brand',
  severity: 'warning',
  openedAt: '2026-11-12T07:00:00.000Z',
  matched: true,
  conditions: [{ metric: 'spend', window: 'last_3d', actual: 120.456 }],
  ...overrides,
});
const rule = (overrides: Partial<UserRuleState> = {}): UserRuleState => ({
  ruleId: 'r1',
  name: 'Spend watch',
  level: 'campaign',
  changes: [],
  openAlerts: [alert()],
  ...overrides,
});
const NOW = new Date('2026-11-12T10:07:00Z');
const liveOf = (finding: DetectedFinding, state: LiveFinding['state'] = 'open'): LiveFinding => ({
  id: 'f1',
  key: finding.key,
  checkKey: finding.checkKey,
  lifecycle: finding.lifecycle,
  scope: finding.scope,
  severity: finding.severity,
  evidence: finding.evidence,
  state,
  firstSeenAt: NOW,
  lastSeenAt: NOW,
  occurrences: 1,
  snoozedUntil: null,
});
const detect = (...rules: UserRuleState[]) => detectUserRules.detect({ 'user-rules': rules }, context());
const words = (finding: ReturnType<typeof detect>[number]) =>
  describeFinding({ finding: { ...finding, scope: finding.scope }, currency: 'EUR' });

describe('detectUserRules', () => {
  it('opens one finding per rule and campaign, marked as a user rule', () => {
    const findings = detect(
      rule(),
      rule({
        ruleId: 'r2',
        openAlerts: [alert(), alert({ objectId: 'c2', campaignId: 'c2', campaignName: 'Generic', severity: 'critical' })],
      }),
    );
    expect(findings.map(({ key, severity }) => [key, severity])).toEqual([
      ['user-rule:r1:c1', 'warn'],
      ['user-rule:r2:c1', 'warn'],
      ['user-rule:r2:c2', 'critical'],
    ]);
    expect(findings[0]).toMatchObject({
      checkKey: 'user-rule',
      strength: 'open',
      scope: { campaignId: 'c1', campaignName: 'Brand' },
      evidence: { userRule: true, ruleId: 'r1', readings: 'spend last_3d 120.46' },
    });
    expect(words(findings[0])).toEqual({
      headline: 'User rule "Spend watch": open alert on Brand',
      detail:
        "A person on your team made this rule. It is not one of Madison's checks. It only sends alerts. Last reading: spend last_3d 120.46.",
    });
  });

  it('keeps what a number is compared with, and puts the conditions that held first', () => {
    const conditions = [
      { metric: 'roas', window: 'last_7d', actual: 5, met: false },
      { metric: 'spend', window: 'yesterday', compareTo: 'usual', actual: 2.154, met: true },
      { metric: 'clicks', window: 'yesterday', actual: null, met: true },
    ];
    expect(detect(rule({ today: '2026-11-12', openAlerts: [alert({ conditions })] }))[0]!.evidence).toMatchObject({
      readings: 'spend yesterday 2.15; roas last_7d 5',
      comparedTo: 'usual; ',
      readOn: '2026-11-12',
      metReadings: 1,
    });
  });

  it('gives the alerts that opened in one check of a rule below the campaign one finding, so that they cannot fill the triage', () => {
    const ads = Array.from({ length: 60 }, (_, n) => alert({ objectId: `ad${n}`, objectName: `Ad ${n}` }));
    const [finding, ...rest] = detect(rule({ level: 'ad', changes: ['pause'], openAlerts: ads }));
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({
      key: 'user-rule:r1:2026-11-12T07:00',
      scope: { campaignId: 'c1' },
      evidence: { objects: 60, changes: 'pause', readings: null },
    });
    expect(words(finding)).toEqual({
      headline: 'User rule "Spend watch": open alert on 60 ads in Brand',
      detail:
        "A person on your team made this rule. It is not one of Madison's checks. It can also change ads (pause). Matched: Ad 0; Ad 1; Ad 2; Ad 3; Ad 4 and more.",
    });
  });

  it('names the campaign the alerts agree on, also next to one the last run did not match', () => {
    const ad = (objectId: string, campaignId: string | null) => alert({ objectId, campaignId, matched: campaignId !== null });
    const campaignOf = (...alerts: UserRuleAlert[]) => detect(rule({ level: 'ad', openAlerts: alerts }))[0].scope.campaignId;
    expect(campaignOf(ad('a1', null), ad('a2', 'c1'))).toBe('c1');
    expect(campaignOf(ad('a1', 'c1'), ad('a2', 'c2'))).toBeUndefined();
    expect(campaignOf(ad('a1', null))).toBeUndefined();
    // The text claims the campaign only when every alert says it.
    expect(words(detect(rule({ level: 'ad', openAlerts: [ad('a1', null), ad('a2', 'c1')] }))[0]).headline).toBe(
      'User rule "Spend watch": open alert on 2 ads',
    );
  });

  const sweep = (detected: ReturnType<typeof detect>, live: LiveFinding[] = []) =>
    reconcileFindings({
      detected,
      live,
      ranChecks: ['user-rule'],
      now: NOW,
      eventTtlMs: 1,
      resolveAfterMisses: 2,
      missesToResolve: { 'user-rule': 1 },
    });

  it('opens a finding for an alert Zernio only holds open, and keeps the last reading of a live one', () => {
    const held = detect(rule({ openAlerts: [alert({ matched: false, conditions: [] })] }));
    expect(sweep(held).inserts.map(({ key }) => key)).toEqual(['user-rule:r1:c1']);
    const { inserts, updates } = sweep(held, [liveOf(detect(rule())[0])]);
    expect(inserts).toEqual([]);
    expect(updates[0].set).not.toHaveProperty('evidence');
  });

  it('names an object by its id when the last run did not give its name', () => {
    const [finding] = detect(
      rule({ level: 'ad', openAlerts: [alert({ objectId: 'a1', objectName: null, campaignId: null, matched: false, conditions: [] })] }),
    );
    expect(words(finding).detail).toContain('Matched: a1.');
  });

  it('shows the objects with a name before the ones with only an id', () => {
    const nameless = Array.from({ length: 5 }, (_, n) => alert({ objectId: `id${n}`, objectName: null }));
    const [finding] = detect(rule({ level: 'ad', openAlerts: [...nameless, alert({ objectId: 'a9', objectName: 'Ad nine' })] }));
    expect(words(finding).detail).toContain('Matched: Ad nine; id0;');
  });

  it('drops the old reading and keeps the name of the campaign when an alert that only holds brings back a resolved finding', () => {
    const resolved = { ...liveOf(detect(rule())[0], 'resolved'), resolvedAt: NOW };
    const held = detect(
      rule({
        openAlerts: [alert({ matched: false, conditions: [], campaignName: null, objectName: null, openedAt: '2026-11-12T09:00:00.000Z' })],
      }),
    );
    const plan = reconcileFindings({
      detected: held,
      live: [],
      ranChecks: ['user-rule'],
      now: NOW,
      eventTtlMs: 1,
      resolveAfterMisses: 2,
      recentlyResolved: [resolved],
    });
    expect(plan.updates[0].set).toMatchObject({
      state: 'open',
      evidence: { openedAt: '2026-11-12T09:00:00.000Z', readings: null },
      scope: { campaignId: 'c1', campaignName: 'Brand' },
    });
  });

  it('opens a new finding for an ad whose alert opens after a person cleared the first one', () => {
    const first = alert({ objectId: 'a1' });
    const cleared = liveOf(detect(rule({ level: 'ad', openAlerts: [first] }))[0], 'acked');
    const later = alert({ objectId: 'a2', openedAt: '2026-11-12T08:00:00.000Z' });
    const plan = sweep(detect(rule({ level: 'ad', openAlerts: [first, later] })), [cleared]);
    expect(plan.inserts.map(({ key }) => key)).toEqual(['user-rule:r1:2026-11-12T08:00']);
    expect(plan.counts.resolved).toBe(0);
  });

  it("keeps Zernio's severity one to one: an alert with none stays info, and the highest alert of a group counts", () => {
    const findings = detect(
      rule({ ruleId: 'quiet', openAlerts: [alert({ severity: null })] }),
      rule({ ruleId: 'warned', openAlerts: [alert({ severity: 'warning' })] }),
      rule({ ruleId: 'urgent', openAlerts: [alert({ severity: 'critical' })] }),
      rule({
        ruleId: 'ads',
        level: 'ad',
        openAlerts: [alert({ objectId: 'a1', severity: null }), alert({ objectId: 'a2', severity: 'warning' })],
      }),
      rule({ ruleId: 'ads-quiet', level: 'ad', openAlerts: [alert({ objectId: 'a1', severity: null })] }),
    );
    expect(findings.map(({ key, severity }) => [key.split(':')[1], severity])).toEqual([
      ['quiet', 'info'],
      ['warned', 'warn'],
      ['urgent', 'critical'],
      ['ads', 'warn'],
      ['ads-quiet', 'info'],
    ]);
    const { config } = context();
    expect(isTriageProblem({ checkKey: 'user-rule', severity: findings[0].severity }, config)).toBe(false);
  });

  it("reaches the triage, whatever the account's list of triage checks says", () => {
    const { config } = context();
    const quiet = { ...config, triage: { ...config.triage, checks: [] } };
    expect(isTriageProblem({ checkKey: 'user-rule', severity: 'warn' }, quiet)).toBe(true);
    expect(isTriageProblem({ checkKey: 'spend-pace', severity: 'warn' }, quiet)).toBe(false);
  });
});
