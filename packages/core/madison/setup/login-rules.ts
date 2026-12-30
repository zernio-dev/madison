import { z } from 'zod';
import type { ZernioApi } from '../../zernio-api/client';
import type { MadisonConfig } from '../config';
import { cloudMode } from '../install-mode';
import { readCheckSave } from '../repositories/check-save.repository';
import {
  type LoginEnd,
  type LoginNote,
  readLoginNote,
  readLoginSight,
  replaceLoginNote,
  saveLoginSight,
} from '../repositories/login-rules.repository';
import { findRulesSetup } from '../repositories/rules-setup.repository';
import { addOwnRuleId, type RuleIds } from '../repositories/own-rules.repository';
import {
  checkOf,
  checkOfRuleName,
  madisonRules,
  type MadisonRuleDefinition,
  makesNow,
  readEveryAutomation,
  readEveryRule,
  readsHourlyWindow,
  STATUS_CHECK,
  statusAutomationOf,
} from '../rules/definitions';
import { comparable, markOf, sameJson, type StoredRule } from '../rules/plan-rule-sync';
import { createOwnRule, hasNoPlace, newRule, newStatusAutomation, type NewOwnRule } from '../services/create-own-rule';
import type { IsElsewhere } from '../services/lost-alerts';
import { readHourlyWindows } from '../services/read-hourly-windows';
import { storedRuleSchema } from '../services/sync-rules';
import type { MadisonDb } from '../types';
import { ownRulesApis } from '../user-rules/zernio-rules-api';
import { refuseDeleted } from '../workspace-exit/refuse-deleted';
import { isConnectionListed } from './listed-connection';
import { isChosenNow, seeConnection } from './setup-access';

/**
 * Madison's alerts when a person chooses the ad account through another login. Zernio keeps a rule on the connection that it was made on,
 * so the alerts are still there, and no check reads them. Madison looks once at what Zernio shows now:
 * - the ones that are on are all on one other login: it makes them here, with the limits, the name and the times that a person gave them;
 * - some are here and none is missing: nothing to do;
 * - anything else: it makes nothing, and the person decides.
 * It changes and deletes no alert that is there, and the page names each one that is not on here.
 */

type Body = MadisonRuleDefinition['body'];
type OldRule = StoredRule & { accountId: string; campaignIds?: unknown; groups?: unknown; schedule: Record<string, unknown> };

const rulesSchema = z.object({
  rules: z.array(
    storedRuleSchema.and(
      z.object({ accountId: z.string(), campaignIds: z.unknown().optional(), groups: z.unknown().optional(), schedule: z.looseObject({}) }),
    ),
  ),
});
const automationsSchema = z.object({
  automations: z.array(z.object({ id: z.string(), name: z.string(), status: z.string() })),
  nextCursor: z.string().nullable(),
});

/** On an id of another login: Zernio had no place for this alert here, so it counts as one that was never made (left-out-rules.ts). */
const LEFT_OUT = ' (left out)';
const plainCheck = (check: string) => (check.endsWith(LEFT_OUT) ? check.slice(0, -LEFT_OUT.length) : check);

/** `value` without its limits: two rules that are equal then look for the same thing, with other numbers. */
function withoutLimits(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutLimits);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      typeof item === 'number' && (key === 'value' || key === 'confirmChecks') ? null : withoutLimits(item),
    ]),
  );
}
/** What a person can set on a rule and Madison never does. */
const hasMore = ({ campaignIds, groups, schedule }: OldRule) =>
  [campaignIds, groups, schedule.startsAt, schedule.endsAt, schedule.quietHours].some(isSet);
const isSet = (value: unknown) => (Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined);

/**
 * The alert of now, with what a person changed on the old one: its limits, its name, its times. `all`: false when the old one has more
 * than that, such as a filter or another condition. That stays on the old one, and so does an action: Madison only makes alerts
 * that tell.
 */
function takeOver({ old, definition, config }: { old: OldRule; definition: MadisonRuleDefinition; config: MadisonConfig }): {
  body: Body;
  all: boolean;
} {
  const { body } = definition;
  const sameLook = (field: 'conditions' | 'lifecycle') => sameJson(withoutLimits(old[field] ?? {}), withoutLimits(body[field] ?? {}));
  const taken = { conditions: sameLook('conditions'), lifecycle: sameLook('lifecycle') };
  return {
    body: {
      ...body,
      // A name that Madison gave once is not a person's.
      name: checkOfRuleName({ name: old.name, config }) === checkOf(definition) ? body.name : old.name,
      ...(taken.conditions ? { conditions: old.conditions as Body['conditions'] } : {}),
      ...(taken.lifecycle ? { lifecycle: (old.lifecycle ?? {}) as Body['lifecycle'] } : {}),
      // How often it looks, and nothing else of the schedule: Zernio refuses a rule whose end is in the past.
      schedule: (isSet(old.schedule.times)
        ? { times: old.schedule.times }
        : { everyMinutes: old.schedule.everyMinutes }) as Body['schedule'],
      cooldownMinutes: old.cooldownMinutes,
    },
    all:
      taken.conditions && taken.lifecycle && old.level === body.level && sameJson(old.filters ?? [], body.filters ?? []) && !hasMore(old),
  };
}

/** One of Madison's alerts at Zernio. `rule`: null for the one that only records changes of status. */
interface OwnAlert {
  id: string;
  check: string;
  login: string;
  name: string;
  on: boolean;
  rule: OldRule | null;
}

type Told = Omit<LoginEnd, 'state' | 'login' | 'at'>;
const nothingTold: Told = { elsewhere: false, off: [], absent: [], notMade: [], notAll: [], onlyTell: [] };

export type LoginLook =
  /** `changed`: the names of the ones to make that have something of a person. `strangers`: the names here that Madison does not know. */
  | { do: 'make'; from: string | null; make: NewOwnRule[]; changed: ReadonlySet<string>; strangers: ReadonlySet<string>; told: Told }
  | { do: 'ask'; problem: string; usual: boolean }
  /** `finish`: the first set stopped in the middle here, and the rest of it is to be made. */
  | { do: 'nothing'; finish: boolean; told: Told };

type Login = Pick<MadisonConfig, 'socialAccountId'>;

/** Whether a try is still to look at this login, or to end what it began here. */
export const isOpen = (note: LoginNote | null): boolean => note !== null && note.state !== 'done' && note.state !== 'asks';
/** Madison looked last at another login than this one, so it has not looked here yet. */
export const isOfAnother = (note: LoginNote | null, { socialAccountId }: Login): boolean => note !== null && note.login !== socialAccountId;

export const lookEnded = ({ socialAccountId: login }: Login, told: Told = nothingTold): LoginEnd => ({
  state: 'done',
  login,
  at: new Date(),
  ...told,
});

/**
 * Before a choice is saved: the note of an ad account that has none gets the login of the settings as the last one, or none at all. It is
 * true whatever happens after. Without it, nobody would see that the login of the settings is another one now.
 */
export async function noteLastLogin(db: MadisonDb, account: { workspaceId: string; customerId: string }, login = ''): Promise<void> {
  // False: a try wrote its own note meanwhile, which counts.
  if (!(await readLoginNote(db, account))) await replaceLoginNote(db, account, { seen: null, next: lookEnded({ socialAccountId: login }) });
}

/** The look that a try starts at the login of now. `usual`: the person pressed the button, which only counts where Madison asked. */
export const startLook = (seen: LoginNote | null, { socialAccountId: login }: Login, usual: boolean): LoginNote => ({
  state: usual && seen?.state === 'asks' && seen.login === login ? 'usual' : 'look',
  login,
  before: (seen?.state === 'done' ? seen.login : seen?.before) || null,
  at: new Date(),
});

/**
 * Whether alerts of Madison, on or off, are among all rules of a login. Null, not known, when only ones that read hourly numbers are there:
 * Madison added these by itself later (left-out-rules.ts), so they do not say that the others came along.
 */
export function hasAlertsOf(config: MadisonConfig, { rules, own }: { rules: { id: string }[]; own: RuleIds }): boolean | null {
  const mine = rules.flatMap(({ id }) => (Object.hasOwn(own, id) ? [own[id]!] : []));
  if (mine.length === 0) return false;
  const hourly = new Set(madisonRules(config).flatMap((rule) => (readsHourlyWindow(rule.body) ? [checkOf(rule)] : [])));
  return mine.every((check) => hourly.has(check)) ? null : true;
}

/** Two looks of one hour count as one. */
const NEXT_CHECK_MS = 30 * 60_000;

/**
 * An hourly check read the whole list of the login: `any` alert of Madison is in it (`hasAlertsOf`). For an ad account whose login changed
 * with no choice that Madison noted: after two checks in a row without one, the page asks. It asks nothing where a check saw them before,
 * because a person deleted them then, and nothing over the note of a choice. It makes no alert.
 */
export async function noteCheckOfLogin(
  db: MadisonDb,
  config: MadisonConfig,
  { any, now }: { any: boolean | null; now: Date },
): Promise<void> {
  if (any === null) return;
  const { socialAccountId: login } = config;
  const { seen, none } = await readLoginSight(db, config);
  if (any) {
    if (seen !== login || none) await saveLoginSight(db, config, { seen: login, none: null });
    const note = await readLoginNote(db, config);
    if (note?.state === 'asks' && note.byCheck && note.login === login)
      await replaceLoginNote(db, config, { seen: note, next: lookEnded(config) });
    return;
  }
  if (none?.login !== login) return saveLoginSight(db, config, { seen, none: { login, at: now } });
  if (seen === login || now.getTime() - none.at.getTime() < NEXT_CHECK_MS || (await readLoginNote(db, config))) return;
  // Without a set that was made, the row has its own words.
  if ((await findRulesSetup(db, config))?.state !== 'ready' || !(await isChosenNow(db, config))) return;
  // A key that does not see the login gets an empty list too. It throws then, and the page says nothing that is not true.
  await seeConnection({ config, v2: ownRulesApis().v2 });
  const byCheck = seen ? 'changed' : 'unknown';
  // False: a person chose meanwhile, which counts.
  await replaceLoginNote(db, config, { seen: null, next: { state: 'asks', login, before: seen, at: now, usual: true, byCheck } });
}

/** The last check found no alert of Madison on the login. */
export const hadNoAlerts = async (db: MadisonDb, config: MadisonConfig): Promise<boolean> =>
  (await readLoginSight(db, config)).none?.login === config.socialAccountId;

const quoted = (names: string[]) => names.map((name) => `“${name}”`).join(', ');

/** The names of the alerts of now that Madison never made on this ad account, by the ids that it knows. One that only ever had no place counts. */
export function neverMade(config: MadisonConfig, own: RuleIds): string[] {
  const made = new Set(Object.values(own));
  const rules = madisonRules(config).filter((definition) => makesNow(definition.checkKey) && !made.has(checkOf(definition)));
  return [...rules.map(({ body }) => body.name), ...(made.has(STATUS_CHECK) ? [] : [statusAutomationOf(config).name])];
}

/**
 * Whether one of these logins is still a connection at Zernio. Zernio keeps the alerts of a connection that was removed, also as on, but they
 * watch no ads then: no alert comes twice, and there is no login to turn them off at. A list that Madison cannot read counts as yes.
 */
async function areWatching({ platform }: MadisonConfig, v2: Pick<ZernioApi, 'get'>, logins: string[]): Promise<boolean> {
  for (const socialAccountId of new Set(logins))
    if (await isConnectionListed({ platform, socialAccountId }, v2).catch(() => true)) return true;
  return false;
}

/** Reads where Madison's alerts of the ad account are at Zernio, and decides what happens on the login of now. It makes nothing. */
export async function lookAtLogin({
  db,
  config,
  api,
  v2,
  own,
  note,
  finish,
}: {
  db: MadisonDb;
  config: MadisonConfig;
  api: Pick<ZernioApi, 'get'>;
  v2: Pick<ZernioApi, 'get'>;
  own: RuleIds;
  note: Exclude<LoginNote, LoginEnd>;
  /** A try that made the first set here stopped in the middle, and Madison may make the rest. */
  finish: boolean;
}): Promise<LoginLook> {
  const { workspaceId, customerId, socialAccountId: here } = config;
  const checkOfId = (id: string) => (Object.hasOwn(own, id) ? plainCheck(own[id]!) : undefined);
  // With no connection in the question, Zernio gives the rules of all of them.
  const rules: OldRule[] = await readEveryRule(
    async ({ limit, skip }) =>
      (await api.get('/api/v1/ads/rules', { adAccountId: customerId, limit: String(limit), skip: String(skip) }, rulesSchema)).rules,
  );
  const definitions = madisonRules(config).filter(({ checkKey }) => makesNow(checkKey));
  const wanted = [
    ...definitions.map((definition) => ({ check: checkOf(definition), name: definition.body.name, definition })),
    { check: STATUS_CHECK, name: statusAutomationOf(config).name, definition: null },
  ];
  const alerts: OwnAlert[] = [];
  for (const rule of [...rules].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const check = checkOfId(rule.id);
    if (check === undefined || !wanted.some((one) => one.check === check)) continue;
    alerts.push({ id: rule.id, check, login: rule.accountId, name: rule.name, on: rule.enabled, rule });
    // It was left out on another login, and is here.
    if (rule.accountId === here && own[rule.id] !== check) await addOwnRuleId(db, { workspaceId, customerId, ruleId: rule.id, check });
  }
  for (const login of new Set([here, ...alerts.map((alert) => alert.login)])) {
    const automations = await readEveryAutomation((cursor) =>
      api.get('/api/v1/automations', { accountId: login, limit: '100', ...(cursor && { cursor }) }, automationsSchema),
    );
    for (const { id, name, status } of automations)
      if (checkOfId(id) === STATUS_CHECK) alerts.push({ id, check: STATUS_CHECK, login, name, on: status === 'active', rule: null });
  }

  /** The alert of a check on a login: the oldest one that is on, else one that is off. */
  const alertOn = (login: string, check: string) => {
    const there = alerts.filter((alert) => alert.login === login && alert.check === check);
    return there.find(({ on }) => on) ?? there[0];
  };
  // The one that only records does not count: it stays on when a person turns the ad rules of a login off.
  const watches = ({ on, rule }: OwnAlert) => on && (rule !== null || definitions.length === 0);
  const elsewhere = await areWatching(
    config,
    v2,
    alerts.filter(({ login, on }) => on && login !== here).map(({ login }) => login),
  );
  const others = elsewhere ? ' The alerts on your other login stay as they are.' : '';
  const strangers = new Set(rules.filter(({ id, accountId }) => accountId === here && !Object.hasOwn(own, id)).map(({ name }) => name));
  // An alert that only ever had no place counts as one that was never made.
  const wasMade = new Set(Object.values(own));
  const off = wanted.flatMap(({ check }) => {
    const alert = alertOn(here, check);
    return alert && !alert.on ? [alert.name] : [];
  });
  const isHere = alerts.some(({ login }) => login === here);
  const watchesHere = alerts.some((alert) => alert.login === here && watches(alert));
  const allOff: LoginLook = {
    do: 'ask',
    problem: 'Madison’s alerts on this login are off in Zernio. Turn them on there, then choose the ad account again.',
    usual: false,
  };

  if (note.state === 'usual') {
    const make = wanted
      .filter(({ check }) => !alertOn(here, check))
      .map(({ check, definition }) => (definition ? newRule({ check, body: definition.body }) : newStatusAutomation(config)));
    if (make.length === 0 && !watchesHere) return allOff;
    return { do: 'make', from: null, make, changed: new Set(), strangers, told: { ...nothingTold, elsewhere, off } };
  }

  const sources = [...new Set(alerts.filter((alert) => alert.login !== here && watches(alert)).map(({ login }) => login))];
  // Not from a login that the person left before the last one: what is on there says nothing of what they deleted since.
  const only = sources.length === 1 && (note.before === null || note.before === sources[0]) ? sources[0]! : null;
  const from = note.state === 'copies' && sources.includes(note.from) ? note.from : isHere ? null : only;
  if (from) {
    const { written } = await readCheckSave(db, workspaceId);
    const told: Told = { ...nothingTold, elsewhere, off, notMade: [], notAll: [], onlyTell: [] };
    const make: NewOwnRule[] = [];
    const changed = new Set<string>();
    for (const { check, name, definition } of wanted) {
      const old = alertOn(from, check);
      const isMade = alertOn(here, check) !== undefined;
      if (!old?.on) {
        // Zernio turns no rule off by itself: one that is off or deleted is a person's choice. One that was never made is not.
        if (!isMade && wasMade.has(check)) told.notMade.push(old?.name ?? name);
        else if (!isMade) make.push(definition ? newRule({ check, body: definition.body }) : newStatusAutomation(config));
        continue;
      }
      if (!definition || !old.rule) {
        if (!isMade) make.push(newStatusAutomation(config));
        continue;
      }
      const { rule } = old;
      const isMadisons =
        !hasMore(rule) &&
        (written[rule.id]?.includes(markOf(rule)) ||
          (rule.name === definition.body.name && sameJson(comparable(rule), comparable(definition.body))));
      const { body, all } = isMadisons ? { body: definition.body, all: true } : takeOver({ old: rule, definition, config });
      // Also of one that an earlier try made: the person is told at the end.
      if (!sameJson(rule.actions, definition.body.actions)) told.onlyTell.push(rule.name);
      if (!all) told.notAll.push(rule.name);
      if (isMade) continue;
      if (!isMadisons) changed.add(body.name);
      make.push(newRule({ check, body }));
    }
    return { do: 'make', from, make, changed, strangers, told };
  }

  if (!isHere) return { do: 'ask', problem: `Madison has no alerts on this login yet.${others}`, usual: true };
  const missing = wanted.filter(({ check }) => !alertOn(here, check));
  // An hourly one that was never made comes by itself in the cloud, when Zernio has a place for it.
  const absent = missing.filter(
    ({ check, definition }) => wasMade.has(check) || !cloudMode() || !definition || !readsHourlyWindow(definition.body),
  );
  const names = (list: typeof wanted) => list.map(({ name }) => name);
  if (absent.length > 0 && note.before !== here && alerts.some(({ login }) => login !== here))
    return { do: 'ask', problem: `These alerts are not on this login: ${quoted(names(absent))}.${others}`, usual: true };
  if (finish)
    return {
      do: 'nothing',
      finish: true,
      told: { ...nothingTold, elsewhere, off, absent: names(missing.filter(({ check }) => wasMade.has(check))) },
    };
  if (!watchesHere) return allOff;
  return { do: 'nothing', finish: false, told: { ...nothingTold, elsewhere, off, absent: names(absent) } };
}

/**
 * Makes the alerts of the look, one after the other, and gives what to tell. Each one's id is stored at once, so a try that stops goes on
 * with the rest. An alert that Zernio has no place for is left out, and the hourly check of the cloud adds it when there is one.
 */
export async function makeOnLogin({
  db,
  config,
  api,
  look: { make, changed, told },
  own,
  mayGoOn,
  log,
  isElsewhere,
  clock,
}: {
  db: MadisonDb;
  config: MadisonConfig;
  api: ZernioApi;
  look: Extract<LoginLook, { do: 'make' }>;
  own: RuleIds;
  /** Throws when another try took the ad account, or the person chose another login. */
  mayGoOn: () => Promise<void>;
  log: (line: string) => void;
  isElsewhere?: IsElsewhere;
  clock?: () => Date;
}): Promise<Told> {
  const { workspaceId, customerId } = config;
  const isHourly = (rule: NewOwnRule) => rule.kind === 'rule' && readsHourlyWindow(rule.body);
  let hasPlace = !make.some(isHourly) || (await readHourlyWindows({ config, client: api }));
  const notAll = new Set(told.notAll);
  const absent = [...told.absent];
  const leaveOut = async ({ check, name }: NewOwnRule) => {
    // An own server has no check that adds it. The cloud's adds it as Madison's own, without what a person changed.
    if (!cloudMode()) absent.push(name);
    else if (changed.has(name)) notAll.add(name);
    log(`${customerId}: left out, not possible here: ${name}. Zernio does not keep hourly numbers for this ad account`);
    for (const [ruleId, one] of Object.entries(own))
      if (one === check) await addOwnRuleId(db, { workspaceId, customerId, ruleId, check: `${check}${LEFT_OUT}` });
  };
  for (const rule of make) {
    if (isHourly(rule) && !hasPlace) {
      await leaveOut(rule);
      continue;
    }
    await mayGoOn();
    await refuseDeleted(db, workspaceId);
    try {
      await createOwnRule({ config, db, api, rule, known: own, isElsewhere, clock });
      log(`${customerId}: create ${rule.name}, on another login than before`);
    } catch (error) {
      if (!isHourly(rule) || !(await hasNoPlace({ error, config, client: api }))) throw error;
      hasPlace = false;
      await leaveOut(rule);
    }
  }
  return { ...told, absent, notAll: [...notAll] };
}
