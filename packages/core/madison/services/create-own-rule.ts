import { z } from 'zod';
import { type ZernioApi, ZernioApiError } from '../../zernio-api/client';
import type { MadisonConfig } from '../config';
import { addOwnRuleId } from '../repositories/own-rules.repository';
import { CAMPAIGN_STATUS_EVENT, STATUS_CHECK, statusAutomationOf, type MadisonRuleDefinition } from '../rules/definitions';
import type { MadisonDb } from '../types';
import { readHourlyWindows } from './read-hourly-windows';

/** A rule or automation that Madison makes for itself: the request to Zernio, and the check it stands for. */
export type NewOwnRule =
  | { kind: 'rule'; check: string; name: string; body: MadisonRuleDefinition['body'] }
  | { kind: 'automation'; check: string; name: string; body: ReturnType<typeof statusAutomationOf> };

export const newRule = ({ check, body }: { check: string; body: MadisonRuleDefinition['body'] }): NewOwnRule => ({
  kind: 'rule',
  check,
  name: body.name,
  body,
});

export function newStatusAutomation(config: MadisonConfig): NewOwnRule {
  const body = statusAutomationOf(config);
  return { kind: 'automation', check: STATUS_CHECK, name: body.name, body };
}

/**
 * What Madison may make: a rule that only tells, and an automation that only records. The lists are closed, so a body with a step that
 * changes ads, asks for an approval, sends something, or has a field nobody thought of is refused before Zernio sees it.
 */
const allowed = {
  rule: z.strictObject({
    name: z.string(),
    accountId: z.string(),
    adAccountId: z.string(),
    level: z.enum(['campaign', 'keyword', 'search_term']),
    filters: z.array(z.unknown()).optional(),
    conditions: z.unknown(),
    lifecycle: z.strictObject({ confirmChecks: z.number().optional(), hold: z.unknown().optional(), critical: z.unknown().optional() }),
    actions: z.tuple([z.strictObject({ type: z.literal('notify') })]),
    schedule: z.unknown(),
    cooldownMinutes: z.number(),
    enabled: z.literal(true),
  }),
  automation: z.strictObject({
    name: z.string(),
    status: z.literal('active'),
    steps: z.tuple([]),
    trigger: z.strictObject({
      type: z.literal(CAMPAIGN_STATUS_EVENT),
      profileId: z.string(),
      accountIds: z.array(z.string()),
      filter: z.unknown(),
    }),
  }),
};

export function assertOnlyTells({ kind, name, body }: Pick<NewOwnRule, 'kind' | 'name' | 'body'>): void {
  const parsed = allowed[kind].safeParse(body);
  if (!parsed.success)
    throw new Error(`"${name}" is not sent: Madison only makes rules that tell (${parsed.error.issues[0]?.path.join('.') || 'body'})`);
}

/**
 * Zernio refused a rule with an hourly window because it keeps no hourly numbers for the ad account: also when it said a moment ago that it
 * does, as other ad accounts can take the last places. An error of the login or of the number of calls says nothing about that.
 */
export async function hasNoPlace({
  error,
  ...account
}: {
  error: unknown;
  config: MadisonConfig;
  client: Pick<ZernioApi, 'get'>;
}): Promise<boolean> {
  if (!(error instanceof ZernioApiError) || error.reason !== 'http') return false;
  const status = error.details.status ?? 500;
  if (status < 400 || status >= 500 || status === 401 || status === 403) return false;
  return !(await readHourlyWindows(account));
}

/**
 * Zernio may have made the rule, and Madison has no id for it: a new try could make a second one. The message says only what happened: what
 * to do depends on the next try, and the place that shows it knows that. Never ask to delete the rule: it can be of another Madison.
 */
export class UnconfirmedRuleError extends Error {}

const createdRuleSchema = z.object({ rule: z.object({ id: z.string() }) }).transform(({ rule }) => rule);
const createdAutomationSchema = z.object({ automation: z.object({ id: z.string() }) }).transform(({ automation }) => automation);

/** A create with no clear answer may have made the rule all the same, and Madison has no id for it: so the error says what to look for. */
async function send({ api, rule }: { api: Pick<ZernioApi, 'post'>; rule: NewOwnRule }): Promise<string> {
  try {
    const { id } =
      rule.kind === 'rule'
        ? await api.post('/api/v1/ads/rules', rule.body, createdRuleSchema)
        : await api.post('/api/v1/automations', rule.body, createdAutomationSchema);
    return id;
  } catch (error) {
    const refused =
      error instanceof ZernioApiError &&
      (error.reason === 'rate-limited' || (error.reason === 'http' && (error.details.status ?? 500) < 500));
    if (refused) throw error;
    throw new UnconfirmedRuleError(`Zernio did not confirm that it created "${rule.name}"`, { cause: error });
  }
}

/**
 * Makes one rule in Zernio, stores its id and gives it. A rule that exists in Zernio and not in Madison's database would be a person's rule to
 * the next look, which would make another: so the error of a store that fails names it. Throws Zernio's own error when it refused.
 */
export async function createOwnRule({
  config,
  db,
  api,
  rule,
}: {
  config: MadisonConfig;
  db: MadisonDb;
  api: Pick<ZernioApi, 'post'>;
  rule: NewOwnRule;
}): Promise<string> {
  assertOnlyTells(rule);
  const ruleId = await send({ api, rule });
  try {
    await addOwnRuleId(db, { workspaceId: config.workspaceId, customerId: config.customerId, ruleId, check: rule.check });
  } catch (error) {
    throw new UnconfirmedRuleError(`Madison made "${rule.name}" in Zernio, but could not note it`, { cause: error });
  }
  return ruleId;
}
