import { z } from 'zod';
import { type ZernioApi, ZernioApiError } from '../../zernio-api/client';
import type { MadisonConfig } from '../config';
import { cloudMode } from '../install-mode';
import {
  anotherWorkspaceAsked,
  endAskedRule,
  type KeptAskedRule,
  markAlertsBehind,
  noteMadeAlerts,
} from '../repositories/check-save.repository';
import { addOwnRuleId, anotherWorkspaceKnowsRule, anotherWorkspaceMadeOneOf, type RuleIds } from '../repositories/own-rules.repository';
import { watchesOtherAdAccount } from '../rules/adopt-rules';
import {
  CAMPAIGN_STATUS_EVENT,
  checkOf,
  checkOfRuleName,
  madisonRules,
  makesNow,
  readEveryAutomation,
  readEveryRule,
  readsHourlyWindow,
  STATUS_CHECK,
  statusAutomationOf,
} from '../rules/definitions';
import { comparable, markOf, sameJson, type StoredRule } from '../rules/plan-rule-sync';
import type { MadisonDb } from '../types';

/**
 * An alert that Madison asked Zernio to make, and whose id it does not know: its process ended before the answer was stored, or the answer
 * got lost. A name alone proves nothing, because another Madison can work on the same ad account. An alert is Madison's own only when it is
 * on the login that Madison used, it is what Madison asked for, it was made at that time, it is the only one like it, and no other workspace
 * knows its id or asked for the same at that time. An alert that is not proven stays as it is.
 */

const isSet = (value: unknown): boolean => (Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined);
const ruleSchema = z.object({
  id: z.string(),
  name: z.string(),
  level: z.string(),
  filters: z.unknown().optional(),
  conditions: z.unknown(),
  lifecycle: z.unknown().optional(),
  actions: z.unknown(),
  schedule: z.looseObject({ times: z.unknown().optional(), everyMinutes: z.number().nullable().optional() }),
  cooldownMinutes: z.number(),
  enabled: z.boolean(),
  createdAt: z.string(),
  campaignIds: z.unknown().optional(),
  groups: z.unknown().optional(),
});
const automationSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string().optional(),
  trigger: z.looseObject({ type: z.string().optional() }).optional(),
  steps: z.unknown().optional(),
  createdAt: z.string().optional(),
});
type Rule = z.infer<typeof ruleSchema>;

/** One alert of the login at Zernio. */
interface Alert {
  id: string;
  name: string;
  createdAt: string | undefined;
  /** Null for the automation that only records changes of status. */
  rule: Rule | null;
  /** What it does, without its name and without whether it is on. Null: it has a part that only a person can set. */
  does: unknown;
}

type RuleBody = Omit<Parameters<typeof comparable>[0], 'enabled'>;
const doesOfRule = (rule: RuleBody) => ({ ...comparable({ ...rule, enabled: true }), lifecycle: rule.lifecycle ?? {} });
const doesOfAutomation = ({ trigger, steps }: { trigger?: unknown; steps?: unknown }) => ({ trigger, steps });
const doesOf = (body: Record<string, unknown>): unknown =>
  'trigger' in body ? doesOfAutomation(body) : doesOfRule(body as unknown as RuleBody);

const hasPartOfPerson = ({ campaignIds, groups, schedule }: Rule) =>
  [campaignIds, groups, schedule.startsAt, schedule.endsAt, schedule.quietHours].some(isSet);

type Look = { config: MadisonConfig; api: Pick<ZernioApi, 'get'> };

async function readAlerts({ config, api }: Look): Promise<Alert[]> {
  const { socialAccountId: accountId, customerId: adAccountId } = config;
  const [rules, automations] = await Promise.all([
    readEveryRule(
      async ({ limit, skip }) =>
        (
          await api.get(
            '/api/v1/ads/rules',
            { accountId, adAccountId, limit: String(limit), skip: String(skip) },
            z.object({ rules: z.array(ruleSchema) }),
          )
        ).rules,
    ),
    readEveryAutomation((cursor) =>
      api.get(
        '/api/v1/automations',
        { accountId, limit: '100', ...(cursor && { cursor }) },
        z.object({ automations: z.array(automationSchema), nextCursor: z.string().nullable() }),
      ),
    ),
  ]);
  return [
    ...rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      createdAt: rule.createdAt,
      rule,
      does: hasPartOfPerson(rule) ? null : doesOfRule(rule),
    })),
    ...automations
      // This list has each ad rule too, also those of other ad accounts.
      .filter(({ trigger }) => trigger?.type === CAMPAIGN_STATUS_EVENT && !watchesOtherAdAccount({ trigger, config }))
      .map((one) => ({
        id: one.id,
        name: one.name,
        createdAt: one.createdAt,
        rule: null,
        does: doesOfAutomation(one),
      })),
  ];
}

/** Zernio's clock and Madison's can differ by this much. */
const CLOCKS_DIFFER_MS = 2 * 60_000;
/** Zernio makes an alert long before this, also when Madison did not wait for the answer. */
const MADE_WITHIN_MS = 5 * 60_000;
/** Whether Zernio made it when Madison asked, at `at`. */
const isOfThatTime = (createdAt: string | undefined, at: Date): boolean => {
  const after = createdAt === undefined ? NaN : Date.parse(createdAt) - at.getTime();
  return after >= -CLOCKS_DIFFER_MS && after <= MADE_WITHIN_MS + CLOCKS_DIFFER_MS;
};

type Wanted = { config: MadisonConfig; check: string; body: Record<string, unknown> };
const hasNameOf =
  ({ config, check, body }: Wanted) =>
  ({ name }: Alert) =>
    name === body.name || checkOfRuleName({ name, config }) === check;

/** The one alert that is what Madison asked for, or null. A person can have given it another name since, or turned it off. */
function askedAmong(unknown: Alert[], { at, ...wanted }: Wanted & { at: Date }): Alert | null {
  const does = doesOf(wanted.body);
  const [same, ...more] = unknown.filter((alert) => sameJson(alert.does, does) && isOfThatTime(alert.createdAt, at));
  if (!same || more.length > 0) return null;
  const hasItsName = hasNameOf(wanted);
  return unknown.some((alert) => alert !== same && hasItsName(alert)) ? null : same;
}

interface Asked {
  workspaceId: string;
  customerId: string;
  ruleId: string;
  check: string;
  createdAt: string;
}
/** The alerts of the ad account that this workspace does not know: did another one make one of them for this check? */
interface Unknown {
  workspaceId: string;
  customerId: string;
  check: string;
  ruleIds: readonly string[];
}
/** Whether the alert can be of another workspace of this hosted Madison; of `Unknown`, only whether one is. */
export type IsElsewhere = (alert: Asked | Unknown) => Promise<boolean>;

/** The answer from the rows of all workspaces, which only the `staff` login sees: another one knows the alert, or asked for one like it then. */
export async function isAlertElsewhere(staff: Pick<MadisonDb, 'select'>, alert: Asked | Unknown): Promise<boolean> {
  if ('ruleIds' in alert) return anotherWorkspaceMadeOneOf(staff, alert);
  const { workspaceId, customerId, ruleId, check, createdAt } = alert;
  const made = Date.parse(createdAt);
  const from = new Date(made - MADE_WITHIN_MS - CLOCKS_DIFFER_MS);
  // The note first: the other one stores the id before it ends its note, so one of the two reads always sees it.
  if (await anotherWorkspaceAsked(staff, { workspaceId, customerId, check, from, to: new Date(made + CLOCKS_DIFFER_MS) })) return true;
  return anotherWorkspaceKnowsRule(staff, { workspaceId, customerId, ruleId });
}

/** Only a process that sees the rows of all workspaces can say whose the alert is: a later try does. */
class CannotTellYet extends Error {}

type RuleNow = Parameters<typeof markOf>[0];
type Taking = Look & { db: MadisonDb; isElsewhere?: IsElsewhere };

/** Stores the alert as Madison's own. False: it can be of another workspace. */
async function take(
  { db, config, isElsewhere }: Omit<Taking, 'api'>,
  {
    alert,
    check,
    name,
  }: {
    alert: Pick<Alert, 'id' | 'name' | 'createdAt'> & { rule: RuleNow | null };
    check: string;
    /** As Madison asked for it. */ name: unknown;
  },
): Promise<boolean> {
  const { workspaceId, customerId } = config;
  if (cloudMode()) {
    if (!isElsewhere) throw new CannotTellYet(`Not known yet if "${alert.name}" is an alert of another workspace`);
    if (await isElsewhere({ workspaceId, customerId, ruleId: alert.id, check, createdAt: alert.createdAt ?? '' })) return false;
  }
  await addOwnRuleId(db, { workspaceId, customerId, ruleId: alert.id, check });
  // So that it follows the settings of the ad account. One that a person turned off, or gave another name, is theirs now.
  if (cloudMode() && alert.rule?.enabled)
    await noteMadeAlerts(db, workspaceId, { [alert.id]: [markOf({ ...alert.rule, name: String(name) })] });
  return true;
}

/** Takes a rule that an earlier try asked for with no note of it (up to 0.1.9), when it is exactly this one. False: it is not proven. */
export async function takeSameRule(
  context: Omit<Taking, 'api'>,
  { rule, check, body }: { rule: StoredRule; check: string; body: RuleNow },
): Promise<boolean> {
  return markOf(rule) === markOf(body) && (await take(context, { alert: { ...rule, rule }, check, name: body.name }));
}

const unknownOf = (alerts: Alert[], own: RuleIds) => alerts.filter(({ id }) => !Object.hasOwn(own, id));

/** Zernio says that this login sees no such connection. */
const isGone = (error: unknown) =>
  error instanceof ZernioApiError && error.reason === 'http' && [400, 403, 404].includes(error.details.status ?? 0);

/**
 * Takes the alerts of these notes that are at Zernio, each on the login that Madison asked for, and gives their ids. `unproven`: the names
 * of the alerts, by check, that are there for a note and stay as they are.
 */
export async function takeAskedAlerts(
  context: Taking,
  { own, asked }: { own: RuleIds; asked: ReadonlyMap<string, KeptAskedRule> },
): Promise<{ taken: RuleIds; unproven: Record<string, string> }> {
  const taken: RuleIds = {};
  const unproven: Record<string, string> = {};
  const lists = new Map<string, Alert[]>();
  const { db } = context;
  const { workspaceId, customerId } = context.config;
  for (const [check, note] of asked) {
    const { body, login, at } = note;
    const end = () => endAskedRule(db, { workspaceId, customerId, check }, note);
    const here = context.config.socialAccountId;
    const config = { ...context.config, socialAccountId: login ?? here };
    const { socialAccountId } = config;
    // The person can have removed the other connection since: then nobody can read its alerts, and they watch nothing.
    const list =
      lists.get(socialAccountId) ??
      (await readAlerts({ ...context, config }).catch((error: unknown) => {
        if (socialAccountId === here || !isGone(error)) throw error;
        return [];
      }));
    lists.set(socialAccountId, list);
    // The process ended after the id was stored.
    if (list.some(({ id }) => Object.hasOwn(own, id) && own[id] === check)) {
      await end();
      continue;
    }
    const unknown = unknownOf(list, own);
    // A note of an older version has only the time.
    const now = bodiesOf(config).find((one) => one.check === check)?.body;
    const wanted = body ?? now;
    if (!wanted) continue;
    const alert = askedAmong(unknown, { config, check, body: wanted, at });
    if (!alert || !(await take(context, { alert, check, name: wanted.name }))) {
      // One that a person gave another name leaves the place free.
      const there = unknown.find(hasNameOf({ config, check, body: wanted }));
      if (there) unproven[check] = there.name;
      continue;
    }
    taken[alert.id] = check;
    // The settings changed since, and that save did not know this alert.
    if (cloudMode() && now && !sameJson(doesOf(wanted), doesOf(now))) await markAlertsBehind(db, workspaceId);
    await end();
  }
  return { taken, unproven };
}

/** All that Madison makes on an ad account, in the order in which it makes them. */
const bodiesOf = (config: MadisonConfig): { check: string; body: Record<string, unknown>; isHourly: boolean }[] => [
  ...madisonRules(config)
    .filter(({ checkKey }) => makesNow(checkKey))
    .map((rule) => ({ check: checkOf(rule), body: { ...rule.body }, isHourly: readsHourlyWindow(rule.body) })),
  { check: STATUS_CHECK, body: { ...statusAutomationOf(config) }, isHourly: false },
];

/**
 * The alert of a try that ended before Madison noted what it asks for (up to 0.1.9). Then the first set itself tells: Madison began to make
 * it, it is not whole, and the one alert with a name of Madison that it does not know is the next one after the last that it stored, made
 * right after that. Another Madison would have more of them. `none`: no alert of Madison is unknown here. `renamed`: the same, and the one
 * that had the name is of another workspace and has another name now, as the page asked, so the place is free.
 */
export async function takeAlertOfCutSet(
  context: Taking,
  { own, storedAt, saidName }: { own: RuleIds; /** When the last id was stored. */ storedAt: Date; saidName: string | null },
): Promise<{ taken: RuleIds } | 'none' | 'renamed' | 'not-proven'> {
  const { config, isElsewhere } = context;
  const alerts = await readAlerts(context);
  const unknown = unknownOf(alerts, own);
  const named = unknown.filter(({ name }) => checkOfRuleName({ name, config }) !== null);
  if (named.length > 1) return 'not-proven';
  const check = checkOfRuleName({ name: named[0]?.name ?? saidName ?? '', config });
  if (!check) return 'none';
  const set = bodiesOf(config);
  const place = set.findIndex((one) => one.check === check);
  if (place < 0) return 'not-proven';
  const made = new Set(Object.values(own));
  const last = set.reduce((found, one, index) => (made.has(one.check) ? index : found), -1);
  // An hourly one between them can have been left out.
  const isNext = place > last && set.slice(last + 1, place).every(({ isHourly }) => isHourly);
  const alert = isNext ? askedAmong(unknown, { config, check, body: set[place]!.body, at: storedAt }) : null;
  if (alert && (await take(context, { alert, check, name: set[place]!.body.name }))) return { taken: { [alert.id]: check } };
  if (named.length > 0 || alert) return 'not-proven';
  if (!cloudMode() || unknown.length === 0) return 'none';
  if (!isElsewhere) throw new CannotTellYet(`Not known yet if the alert for "${check}" has another name now`);
  const { workspaceId, customerId } = config;
  return (await isElsewhere({ workspaceId, customerId, check, ruleIds: unknown.map(({ id }) => id) })) ? 'renamed' : 'none';
}
