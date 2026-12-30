import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ErrorCodes } from '../../api/error-codes';
import { type ZernioApi, ZernioApiError } from '../../zernio-api/client';
import type { MadisonConfig } from '../config';
import { type AskedRule, endAskedRule, readAskedRules, replaceAskedRule } from '../repositories/check-save.repository';
import { addOwnRuleId, findOwnRuleIds, type RuleIds } from '../repositories/own-rules.repository';
import { sameJson } from '../rules/plan-rule-sync';
import { CAMPAIGN_STATUS_EVENT, STATUS_CHECK, statusAutomationOf, type MadisonRuleDefinition } from '../rules/definitions';
import type { MadisonDb } from '../types';
import { type IsElsewhere, takeAskedAlerts } from './lost-alerts';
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

/** Another try asked Zernio for this alert a moment ago, and its answer can still come: a later try looks again. */
class AskedJustNowError extends Error {}

/** No call to Zernio waits longer for its answer, and Zernio shows a new alert in its lists before this. */
const CALL_MS = 2 * 60_000;
/** Zernio forgets a key after 24 hours. */
const KEY_MS = 23 * 3_600_000;

const isConflict = (error: ZernioApiError) => error.details.code === ErrorCodes.IDEMPOTENCY_CONFLICT;

/** A create with no clear answer may have made the rule all the same, and Madison has no id for it: so the error says what to look for. */
async function send({ api, rule, key }: { api: Pick<ZernioApi, 'post'>; rule: NewOwnRule; key: string }): Promise<string> {
  try {
    const { id } =
      rule.kind === 'rule'
        ? await api.post('/api/v1/ads/rules', rule.body, createdRuleSchema, key)
        : await api.post('/api/v1/automations', rule.body, createdAutomationSchema, key);
    return id;
  } catch (error) {
    const refused =
      error instanceof ZernioApiError &&
      !isConflict(error) &&
      (error.reason === 'rate-limited' || (error.reason === 'http' && (error.details.status ?? 500) < 500));
    if (refused) throw error;
    throw new UnconfirmedRuleError(`Zernio did not confirm that it created "${rule.name}"`, { cause: error });
  }
}

/**
 * Makes one rule in Zernio, stores its id and gives it. What Madison asks for is stored before the call, and stays until the id is stored:
 * a process can end at any point between. The next try then looks for the rule at Zernio first, and takes the one that is there. Of two tries
 * at the same time only one makes it. Throws Zernio's own error when it refused.
 */
export async function createOwnRule({
  config,
  db,
  api,
  rule,
  known,
  isElsewhere,
  clock = () => new Date(),
}: {
  config: MadisonConfig;
  db: MadisonDb;
  api: Pick<ZernioApi, 'post' | 'get'>;
  rule: NewOwnRule;
  /** The ids that Madison knew when it decided to make this rule. */
  known: RuleIds;
  isElsewhere?: IsElsewhere;
  clock?: () => Date;
}): Promise<string> {
  assertOnlyTells(rule);
  const { workspaceId, customerId, socialAccountId: login } = config;
  const place = { workspaceId, customerId, check: rule.check };
  const seen = (await readAskedRules(db, place)).get(rule.check) ?? null;
  const now = clock();
  // The one on another login is no answer here: the person chose this one since.
  if (seen && (seen.login === null || seen.login === login)) {
    const own = { ...known, ...(await findOwnRuleIds(db, place)) };
    const { taken, unproven } = await takeAskedAlerts({ db, config, api, isElsewhere }, { own, asked: new Map([[rule.check, seen]]) });
    const [there] = Object.keys(taken);
    if (there) return there;
    if (unproven[rule.check])
      throw new Error(
        `Zernio has the alert "${unproven[rule.check]}" already, and Madison cannot tell if it is its own: no second one is made`,
      );
    if (!seen.isOver && now.getTime() - seen.at.getTime() < CALL_MS)
      throw new AskedJustNowError(`Madison asked Zernio for "${rule.name}" a moment ago, and has no answer yet`);
  }
  const isSame = seen !== null && seen.key !== '' && seen.login === login && sameJson(seen.body, rule.body);
  const goesOn = isSame && now.getTime() - seen.keyAt.getTime() < KEY_MS;
  const asked: AskedRule = {
    at: now,
    key: goesOn ? seen.key : randomUUID(),
    keyAt: goesOn ? seen.keyAt : now,
    login,
    body: { ...rule.body },
    isOver: false,
  };
  const note = await replaceAskedRule(db, place, { seen, next: asked });
  if (!note) throw new AskedJustNowError(`Another try asks Zernio for "${rule.name}" now`);
  // Another try can have made it, and ended its note, since this one read what Madison knows.
  const made = Object.entries((await findOwnRuleIds(db, place)) ?? {}).find(
    ([id, check]) => check === rule.check && !Object.hasOwn(known, id),
  );
  if (made) {
    await endAskedRule(db, place, note);
    return made[0];
  }
  const end = () => endAskedRule(db, place, note);
  let ruleId: string;
  try {
    ruleId = await send({ api, rule, key: asked.key });
  } catch (error) {
    const cause = error instanceof UnconfirmedRuleError ? error.cause : null;
    // The first error is the one to tell. A note that stays costs the next try one look.
    if (!(error instanceof UnconfirmedRuleError)) await end().catch(() => undefined);
    // An error of a gateway has no code, and says nothing about the call.
    else if (cause instanceof ZernioApiError && cause.details.code !== undefined) {
      // With a conflict the first call still runs, or Zernio does not know how it ended: it takes this key no more for some hours.
      const next = isConflict(cause) ? { ...asked, key: '' } : { ...asked, isOver: true };
      await replaceAskedRule(db, place, { seen: note, next }).catch(() => undefined);
    }
    throw error;
  }
  try {
    await addOwnRuleId(db, { ...place, ruleId });
  } catch (error) {
    throw new UnconfirmedRuleError(`Madison made "${rule.name}" in Zernio, but could not note it`, { cause: error });
  }
  await end().catch(() => undefined);
  return ruleId;
}
