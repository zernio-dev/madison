import { z } from 'zod';
import { readEveryRule } from '@madison/core/madison/rules/definitions';
import type { UserRuleState } from '@madison/core/madison/types';
import { type Alert, conditionsOf, readOpenAlerts, readRuns } from './fetch-rule-checks';
import type { Source, SourceContext } from './types';

const rulesSchema = z.object({
  rules: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      enabled: z.boolean(),
      level: z.string(),
      actions: z.array(z.object({ type: z.string() })),
    }),
  ),
});
type UserRule = z.infer<typeof rulesSchema>['rules'][number];

async function readUserRules(context: SourceContext): Promise<UserRule[]> {
  const { socialAccountId: accountId, customerId: adAccountId } = context.config;
  const ownIds = await context.readOwnRuleIds('rules');
  const rules = await readEveryRule(
    async ({ limit, skip }) =>
      (await context.client.get('/api/v1/ads/rules', { accountId, adAccountId, limit: String(limit), skip: String(skip) }, rulesSchema))
        .rules,
  );
  return rules.filter(({ id, enabled }) => enabled && !Object.hasOwn(ownIds, id) && !context.unfollowedRuleIds.has(id));
}

async function readState({ context, rule, alerts }: { context: SourceContext; rule: UserRule; alerts: Alert[] }): Promise<UserRuleState> {
  const [lastRun] = await readRuns({ context, ruleId: rule.id, limit: 1 });
  const matched = new Map((lastRun?.evaluation?.matched ?? []).map((object) => [object.id, object]));
  return {
    ruleId: rule.id,
    name: rule.name,
    level: rule.level,
    changes: rule.actions.flatMap(({ type }) => (type === 'notify' ? [] : [type])),
    today: lastRun?.evaluation?.today ?? null,
    openAlerts: alerts.map(({ objectId, severity, openedAt }) => {
      const object = matched.get(objectId);
      const isCampaign = rule.level === 'campaign';
      return {
        objectId,
        severity,
        openedAt,
        objectName: object?.name ?? null,
        campaignId: isCampaign ? objectId : (object?.campaignId ?? null),
        campaignName: isCampaign ? (object?.name ?? null) : (object?.campaignName ?? null),
        matched: object !== undefined,
        conditions: conditionsOf(object),
      };
    }),
  };
}

/**
 * The open alerts of the enabled rules that a person made on the ad account: every rule whose id Madison did not store. A rule with no
 * open alert is left out, and so is a rule that a person switched off on the Rules page ("Madison follows this rule"). It is a source of its own, so that a failed read here never stops Madison's own checks.
 */
export const fetchUserRules: Source<'user-rules'> = {
  key: 'user-rules',
  async fetch(context): Promise<UserRuleState[]> {
    const rules = await readUserRules(context);
    if (rules.length === 0) return [];
    const alerts = await readOpenAlerts(context);
    const alertsOf = (rule: UserRule) => alerts.filter(({ ruleId }) => ruleId === rule.id);
    return Promise.all(
      rules.filter((rule) => alertsOf(rule).length > 0).map((rule) => readState({ context, rule, alerts: alertsOf(rule) })),
    );
  },
};
