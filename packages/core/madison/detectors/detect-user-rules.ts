import type { DetectedFinding, Detector, Severity, UserRuleAlert, UserRuleState } from '../types';

export const USER_RULE_CHECK = 'user-rule';

export const NAMES_SHOWN = 5;

/**
 * Zernio's severity of an alert, one to one: `critical` and `warning` as they are, and an alert with none (a rule with no lifecycle) is
 * info. So an info alert never counts as a triage problem (`isTriageProblem`).
 */
const SEVERITY_OF = { critical: 'critical', warning: 'warn' } as const satisfies Record<string, Severity>;
const RANK: Record<Severity, number> = { info: 0, warn: 1, critical: 2 };
const severityOf = (alerts: UserRuleAlert[]): Severity =>
  alerts
    .map(({ severity }): Severity => (severity === null ? 'info' : SEVERITY_OF[severity]))
    .reduce((highest, one) => (RANK[one] > RANK[highest] ? one : highest), 'info');

/** `spend last_3d 120.5`, per condition of the rule with a value. The ones that held come first. */
function readingsOf({ conditions }: UserRuleAlert, today: string | null): DetectedFinding['evidence'] {
  const read = conditions.filter(({ actual }) => actual !== null).sort((a, b) => Number(b.met === true) - Number(a.met === true));
  if (read.length === 0) return { readings: null };
  return {
    readings: read
      .map(({ metric, window, of, actual }) => `${of === 'usual' ? 'usual ' : ''}${metric} ${window} ${Math.round(actual! * 100) / 100}`)
      .join('; '),
    // With a comparison, the reading is no amount but a multiple of the other value, or a number of deviations.
    comparedTo: read.map(({ compareTo }) => (compareTo === undefined ? '' : String(compareTo))).join('; '),
    // The days of the readings count back from this one, also when the alert is still open days later.
    readOn: today,
    metReadings: read.filter(({ met }) => met === true).length,
  };
}

/** The one campaign the alerts name. An alert the last run did not match names none, and does not take the campaign away from the others. */
function campaignOf(alerts: UserRuleAlert[]): Pick<UserRuleAlert, 'campaignId' | 'campaignName'> | null {
  const named = alerts.filter(({ campaignId }) => campaignId !== null);
  return named.length > 0 && named.every(({ campaignId }) => campaignId === named[0].campaignId) ? named[0] : null;
}

function findingOf({ rule, alerts, key }: { rule: UserRuleState; alerts: UserRuleAlert[]; key: string }): DetectedFinding {
  const campaign = campaignOf(alerts);
  // The objects with a name first: only a few are shown.
  const names = [...alerts]
    .sort((a, b) => Number(a.objectName === null) - Number(b.objectName === null))
    .map(({ objectName, objectId }) => objectName ?? objectId);
  const opened = alerts.flatMap(({ openedAt }) => (openedAt === null ? [] : [openedAt])).sort();
  return {
    key,
    checkKey: USER_RULE_CHECK,
    lifecycle: 'condition',
    strength: 'open',
    severity: severityOf(alerts),
    title: `User rule "${rule.name}" has an open alert`,
    scope: { campaignId: campaign?.campaignId ?? undefined, campaignName: campaign?.campaignName ?? null },
    evidence: {
      userRule: true,
      ruleId: rule.ruleId,
      ruleName: rule.name,
      level: rule.level,
      changes: rule.changes.join(', ') || null,
      openedAt: opened[0] ?? null,
      objects: alerts.length,
      // False when an alert does not say its campaign: the finding is then not all in the campaign of its scope.
      allInCampaign: campaign !== null && alerts.every(({ campaignId }) => campaignId !== null),
      names: names.slice(0, NAMES_SHOWN).join('; '),
      ...(alerts.length === 1 ? readingsOf(alerts[0], rule.today ?? null) : { readings: null }),
    },
    baseline: null,
    // Zernio can hold an alert open after its last match, and then the last run has no reading: a live finding keeps the one it has.
    ...(alerts.some(({ matched }) => matched) ? {} : { keepsReading: true }),
  };
}

/** The alerts by the minute they opened in, which is one check of the rule. */
function byOpening(alerts: UserRuleAlert[]): Map<string, UserRuleAlert[]> {
  const groups = new Map<string, UserRuleAlert[]>();
  for (const alert of alerts) {
    const minute = alert.openedAt?.slice(0, 16) ?? 'unknown';
    groups.set(minute, [...(groups.get(minute) ?? []), alert]);
  }
  return groups;
}

/**
 * The open alerts of the rules a person made. A campaign rule gives one finding per campaign. A rule on ad sets, ads, keywords or search
 * terms can have hundreds of alerts, so the alerts that opened in the same check are one finding. An alert that opens later is a new
 * finding, also when a person already cleared the earlier one.
 */
export const detectUserRules: Detector = {
  key: USER_RULE_CHECK,
  kind: 'hourly',
  needs: ['user-rules'],
  detect: (inputs) =>
    (inputs['user-rules'] ?? []).flatMap((rule) => {
      const key = `${USER_RULE_CHECK}:${rule.ruleId}`;
      if (rule.level === 'campaign')
        return rule.openAlerts.map((alert) => findingOf({ rule, alerts: [alert], key: `${key}:${alert.objectId}` }));
      return [...byOpening(rule.openAlerts)].map(([minute, alerts]) => findingOf({ rule, alerts, key: `${key}:${minute}` }));
    }),
};
