import { z } from 'zod';

import { type ZernioApi, ZernioApiError } from '../../zernio-api/client';
import type { MadisonConfig } from '../config';
import {
  claimCheckSave,
  endCheckSave,
  holdCheckSave,
  noteMadeAlerts,
  noteSettledRules,
  readAskedRules,
  readCheckSave,
  readSettledRules,
} from '../repositories/check-save.repository';
import { findOwnRuleIds, ownRulesSince } from '../repositories/own-rules.repository';
import { forgetRemovedRule, noteRemovedRule, readRemovedRules, type RemovedRule } from '../repositories/removed-rules.repository';
import { checkOf, checkOfRuleName, madisonRules, makesNow, type MadisonRuleDefinition } from '../rules/definitions';
import { markOf, type StoredRule } from '../rules/plan-rule-sync';
import { createOwnRule, newRule } from '../services/create-own-rule';
import { type IsElsewhere, takeAskedAlerts, takeSameRule } from '../services/lost-alerts';
import { readStoredRules } from '../services/sync-rules';
import type { MadisonDb } from '../types';
import { ownRulesApis, whyReadOnly } from '../user-rules/zernio-rules-api';
import { refuseDeleted } from '../workspace-exit/refuse-deleted';
import { hasPartOfPerson, ruleNowSchema } from './follow-spend';
import { seeConnection, textOf } from './setup-access';
import type { RulesLog } from './setup-rules';

/** Only a `cpc-blowout` rule that Madison made since this time is a late one. An older rule is on an ad account that has used it: it stays. */
const HOURLY_FOR_ALL = Date.parse('2026-12-23T18:00:00Z');
/** The save of the check settings writes the same rules: one of the two at a time. */
const HOLD_MS = 2 * 60_000;

const MODES = ['count', 'trial', 'take', 'put-back'] as const;
type Mode = (typeof MODES)[number];
/** The whole setting. One that differs in any part does nothing, on all ad accounts. */
const UNDERSTOOD =
  /^\s*(?:(?:count|take|put-back)\s*:\s*(?:all|(?!all\b)[^\s,:]+(?:\s*,\s*(?!all\b)[^\s,:]+)*)|trial\s*:\s*(?!all\b)[^\s,:]+)\s*$/;

/**
 * What Madison does with its late rules on this ad account, from the setting `<mode>:<ids of ad accounts with commas, or all>`. Without the
 * setting, and with one that is not understood: nothing. `count` writes nothing, here or at Zernio, and logs how many rules `take`
 * would take. `take` deletes them, and `put-back` makes the deleted ones again. `trial:<id of one ad account>` does all of it once, with
 * one rule that it makes for that. With `all`, `take` leaves out an ad account on which another workspace has such a rule: it goes only with its id.
 */
export function lateRulesMode(setting: string | undefined, customerId: string): Mode | null {
  if (!setting || !UNDERSTOOD.test(setting)) return null;
  const [word, list = ''] = setting.split(':').map((part) => part.trim());
  const mode = MODES.find((one) => one === word);
  if (!mode) return null;
  if (mode === 'trial') return list === customerId ? mode : null;
  return list === 'all' || list.split(',').some((one) => one.trim() === customerId) ? mode : null;
}

interface Settling {
  db: MadisonDb;
  config: MadisonConfig;
  log: RulesLog;
  clock?: () => Date;
  /** Whether another workspace has such a rule on the same ad account. A failed ask throws, and nothing is deleted. */
  hasOther: (checks: readonly string[]) => Promise<boolean>;
  isElsewhere?: IsElsewhere;
}

export async function settleLateRules({ setting, ...account }: Settling & { setting: string | undefined }): Promise<void> {
  const mode = lateRulesMode(setting, account.config.customerId);
  if (setting?.trim() && !UNDERSTOOD.test(setting))
    account.log.warn('[setup] LATE_RULES is not understood, so nothing is done with the late rules', placeOf(account));
  if (mode === 'count') await countLateRules(account);
  if (mode === 'trial') await tryLateRules(account);
  if (mode === 'take') await takeLateRulesAway(account, /:\s*all\s*$/.test(setting!));
  if (mode === 'put-back') await putLateRulesBack(account);
}

/** Right before a change at Zernio: throws when the workspace is being deleted, or when a save of the check settings has the row. */
type Hold = () => Promise<void>;

/** Runs `work` while no save of the check settings writes the same rules. False: a save is under way, and nothing ran. */
async function alone({ db, config, clock = () => new Date() }: Settling, work: (hold: Hold) => Promise<void>): Promise<boolean> {
  const { workspaceId } = config;
  let until = await claimCheckSave(db, { workspaceId, now: clock(), holdMs: HOLD_MS });
  if (!until) return false;
  try {
    await work(async () => {
      await refuseDeleted(db, workspaceId);
      const next = await holdCheckSave(db, { workspaceId, until: until!, now: clock(), holdMs: HOLD_MS });
      if (!next) throw new Error('a save of the check settings came between');
      until = next;
    });
  } finally {
    // The row is free by itself after the hold.
    await quietly(endCheckSave(db, { workspaceId, until, written: null }));
  }
  return true;
}

const isNotThere = (error: unknown) => error instanceof ZernioApiError && error.details.status === 404;
/** After an error: a second one does not hide the first. */
const quietly = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    () => undefined,
  );
const pathOf = (ruleId: string) => `/api/v1/ads/rules/${encodeURIComponent(ruleId)}`;
const placeOf = ({ config: { platform, customerId } }: Settling) => ({ platform, customerId });
const wholeSchema = z.object({ rule: z.record(z.string(), z.unknown()) });

/** Alone a rule also says what a person can set and Madison never does. Null: it is not there. */
async function readWhole(api: ZernioApi, ruleId: string) {
  try {
    const { rule } = await api.get(pathOf(ruleId), {}, wholeSchema);
    return { whole: rule, now: ruleNowSchema.parse({ rule }).rule };
  } catch (error) {
    if (isNotThere(error)) return null;
    throw error;
  }
}

/**
 * All that a rule of Zernio has. One with more has a part that this code does not know, and could not make again: it stays. A new part inside
 * its conditions or actions looks like a change of a person.
 */
const KNOWN = new Set(
  'id name accountId platform adAccountId level campaignIds filters groups lifecycle conditions actions schedule cooldownMinutes enabled lastRunAt nextRunAt createdAt updatedAt'.split(
    ' ',
  ),
);
const KNOWN_TIMES = new Set(['everyMinutes', 'times', 'startsAt', 'endsAt', 'quietHours']);
const isKnown = (rule: Record<string, unknown>) =>
  Object.keys(rule).every((key) => KNOWN.has(key)) && Object.keys(rule.schedule ?? {}).every((key) => KNOWN_TIMES.has(key));

const lateDefinitions = (config: MadisonConfig) => madisonRules(config).filter(({ checkKey }) => !makesNow(checkKey));

/** The rules of such a check that Madison knows as its own on the ad account and that nobody has looked at. It asks Zernio nothing. */
async function openRules({ db, config }: Settling): Promise<Array<[id: string, check: string]>> {
  const checks = new Set(lateDefinitions(config).map(checkOf));
  const own = Object.entries((await findOwnRuleIds(db, config)) ?? {}).filter(([, check]) => checks.has(check));
  if (own.length === 0) return [];
  const settled = await readSettledRules(db, config.workspaceId);
  return own.filter(([id]) => !settled.has(id));
}

/** The API of the rules, for a login that sees the ad account: to another one a rule that is there is not found. */
async function rulesApi({ config }: Settling): Promise<ZernioApi> {
  const { api, v2 } = ownRulesApis();
  await seeConnection({ config, v2 });
  return api;
}

/**
 * Why a rule stays. `no record`: Madison did not note what it wrote last, or a save of its own had no clear end. `unknown part`: Zernio says
 * something of it that this code does not know. `two clocks`: too close to the first time of the ad account to say who made it.
 */
type Why = 'gone' | 'from before' | 'changed' | OpenWhy;
/** These can end with a later version or a later save, so the rule is looked at again each hour. */
type OpenWhy = 'no record' | 'unknown part' | 'two clocks';
const OPEN: ReadonlySet<string> = new Set<OpenWhy>(['no record', 'unknown part', 'two clocks']);
/** Zernio's clock and Madison's can differ by this. */
const CLOCKS_MS = 2 * 60_000;
/** `savedAt`: when it was saved last, by anybody. It decides nothing: Madison saves its own rules too, and Zernio does not say who did. */
type Seen = { rule: Record<string, unknown>; savedAt: string } | { why: Why; savedAt?: string };

/**
 * All that Zernio says of a rule that is one to take away, else why it is none. It is one when Madison made it since `HOURLY_FOR_ALL`, and
 * it is, with its name, exactly what Madison wrote last. One that a person changed or turned off is none. The rules of a person, and of
 * another Madison on the same ad account, are older than what this one knows of the ad account: it took them by their names. It writes
 * nothing.
 */
async function readLateRule(api: ZernioApi, { db, config }: Settling, id: string): Promise<Seen> {
  const [seen, since, { written }] = await Promise.all([
    readWhole(api, id),
    ownRulesSince(db, config),
    readCheckSave(db, config.workspaceId),
  ]);
  if (!seen) return { why: 'gone' };
  const savedAt = String(seen.whole.updatedAt);
  const createdAt = Date.parse(seen.now.createdAt);
  if (!since || !(createdAt >= HOURLY_FOR_ALL && createdAt >= since.getTime() - CLOCKS_MS)) return { why: 'from before', savedAt };
  if (createdAt < since.getTime()) return { why: 'two clocks', savedAt };
  const marks = written[id] ?? [];
  // Two: a save of Madison stopped half way. An empty one is of a rule that a person changed.
  if (marks.length !== 1) return { why: 'no record', savedAt };
  if (markOf(seen.now) !== marks[0] || hasPartOfPerson(seen.now) || seen.whole.adAccountId !== config.customerId)
    return { why: 'changed', savedAt };
  if (!isKnown(seen.whole)) return { why: 'unknown part', savedAt };
  return { rule: seen.whole, savedAt };
}

/** Zernio shows one rule to both workspaces, and one of them can know the rule of the other as its own. */
const hasOtherWorkspace = ({ config, hasOther }: Settling) => hasOther(lateDefinitions(config).map(checkOf));

async function countLateRules(account: Settling): Promise<void> {
  const open = await openRules(account);
  if (open.length === 0) return;
  const api = await rulesApi(account);
  const stays: Why[] = [];
  for (const [id] of open) {
    const seen = await readLateRule(api, account, id);
    if ('why' in seen) stays.push(seen.why);
  }
  // With a login that may only read, `take` leaves them all.
  const mayDelete = (await whyReadOnly()) === null;
  account.log.info('[setup] late rules of Madison on the ad account', {
    count: open.length - stays.length,
    notTaken: stays.length,
    changed: stays.filter((why) => why === 'changed').length,
    stillOpen: stays.filter((why) => OPEN.has(why)).length,
    twoWorkspaces: await hasOtherWorkspace(account),
    mayDelete,
    ...placeOf(account),
  });
}

/** Zernio said no, and did nothing. With any other error it can have done what it was asked. */
const isRefusal = (error: unknown) =>
  error instanceof ZernioApiError && (error.reason === 'rate-limited' || (error.reason === 'http' && (error.details.status ?? 500) < 500));

type Taken = { end: 'deleted' | Why; savedAt?: string };

/**
 * Deletes one late rule at Zernio, and stores all of it before. `deleted`: it is gone, and its record says so. Else why it stays, or that it
 * went without Madison. It throws when the rule is still there and nobody knows why.
 */
async function takeRule(api: ZernioApi, account: Settling, hold: Hold, [id, check]: readonly [string, string]): Promise<Taken> {
  const { db, config, clock = () => new Date() } = account;
  const { workspaceId, customerId } = config;
  const forget = () => forgetRemovedRule(db, workspaceId, id);
  const isGone = async (note: RemovedRule): Promise<Taken> => {
    await noteRemovedRule(db, workspaceId, id, { ...note, state: 'deleted' });
    return { end: 'deleted', savedAt: String(note.rule.updatedAt) };
  };
  // The delete of an earlier hour had no clear answer.
  const before = (await readRemovedRules(db, workspaceId)).get(id);
  if (before?.state === 'asked' && !(await readWhole(api, id))) return isGone(before);
  const seen = await readLateRule(api, account, id);
  if ('why' in seen) {
    if (before?.state === 'asked') await forget();
    return { end: seen.why, savedAt: seen.savedAt };
  }
  const note: RemovedRule = { customerId, check, at: clock().toISOString(), state: 'asked', rule: seen.rule };
  await noteRemovedRule(db, workspaceId, id, note);
  // Once more, right before the delete: a person can have changed it meanwhile, or deleted it.
  const again = await hold()
    .then(() => readLateRule(api, account, id))
    .catch(async (error: unknown) => {
      if (before?.state !== 'asked') await quietly(forget());
      throw error;
    });
  if ('why' in again) {
    await forget();
    return { end: again.why, savedAt: again.savedAt };
  }
  try {
    await api.request({ method: 'DELETE', path: pathOf(id), schema: z.unknown() });
  } catch (error) {
    if (isRefusal(error)) {
      const isThere = !isNotThere(error);
      // Somebody deleted it a moment ago. After an unclear delete of an earlier hour, that can have been Madison.
      if (!isThere && before?.state === 'asked') return isGone(note);
      // First of all: with a record that stays, a rule that a person deletes later would count as deleted here.
      await quietly(forget());
      if (!isThere) return { end: 'gone' };
      throw error;
    }
    // With no answer here either, the first error is the one to tell. The record stays, and the next hour looks again.
    if (await readWhole(api, id).catch(() => true)) throw error;
  }
  return isGone(note);
}

/**
 * Deletes the late rules. Each is looked at once, but one with a doubt that can end stays open (`OpenWhy`). An ad account with
 * none asks Zernio nothing. A failure leaves it for the next hour.
 */
async function takeLateRulesAway(account: Settling, isForAll: boolean): Promise<void> {
  const open = await openRules(account);
  if (open.length === 0) return;
  if (isForAll && (await hasOtherWorkspace(account)))
    return account.log.info(
      '[setup] late rules of Madison: another workspace has them too, so `all` leaves the ad account out',
      placeOf(account),
    );
  await whenFree(account, async (hold) => {
    const api = await rulesApi(account);
    for (const rule of open) {
      const { end, savedAt } = await takeRule(api, account, hold, rule);
      if (end === 'deleted') account.log.info('[setup] a late rule of Madison is deleted', { savedAt, ...placeOf(account) });
      else account.log.info('[setup] a late rule of Madison is not taken', { why: end, savedAt, ...placeOf(account) });
      if (!OPEN.has(end)) await noteSettledRules(account.db, account.config.workspaceId, [rule[0]]);
    }
  });
}

/** `alone`, and one line when nothing can be done now. */
async function whenFree(account: Settling, work: (hold: Hold) => Promise<void>): Promise<void> {
  const why = (await whyReadOnly()) ? 'Madison may only read' : (await alone(account, work)) ? null : 'a save of the settings is under way';
  if (why) account.log.info('[setup] late rules of Madison: nothing is done in this hour', { why, ...placeOf(account) });
}

/** The rules at Zernio with this name. Each is read alone too: a list can still have one that was deleted a moment ago. */
async function rulesNamed(api: ZernioApi, { config }: Settling, name: string): Promise<StoredRule[]> {
  const named = (await readStoredRules({ config, api })).filter((rule) => rule.name === name);
  const there = await Promise.all(named.map(async (rule) => ((await readWhole(api, rule.id)) ? [rule] : [])));
  return there.flat();
}

/**
 * Makes one late rule at Zernio, and gives its id. Null: a rule of a person, or one that is turned off, has its name and keeps the place. `asked`: an earlier try had
 * no clear answer, so the rule can be the one of that try (services/lost-alerts.ts). What it was made from is stored, so that it
 * follows the settings of the ad account.
 */
async function makeRule(
  api: ZernioApi,
  account: Settling,
  hold: Hold,
  {
    check,
    body,
    asked = false,
    beforeMake,
  }: { check: string; body: MadisonRuleDefinition['body']; asked?: boolean; beforeMake?: () => Promise<void> },
): Promise<string | null> {
  const { db, config, clock, isElsewhere } = account;
  const { workspaceId } = config;
  const make = async () => {
    await hold();
    await beforeMake?.();
    return createOwnRule({ config, db, api, rule: newRule({ check, body }), known: own, clock, isElsewhere });
  };
  const own = (await findOwnRuleIds(db, config)) ?? {};
  const [same] = await rulesNamed(api, account, body.name);
  if (same && !same.enabled) return null;
  if (same && !Object.hasOwn(own, same.id)) {
    const note = asked ? (await readAskedRules(db, config)).get(check) : undefined;
    const context = { db, config, api, isElsewhere };
    const isOwn = note?.body
      ? Object.hasOwn((await takeAskedAlerts(context, { own, asked: new Map([[check, note]]) })).taken, same.id)
      : asked && (await takeSameRule(context, { rule: same, check, body }));
    if (!isOwn) return null;
  }
  const id = same?.id ?? (await make());
  await noteMadeAlerts(db, workspaceId, { [id]: [markOf(body)] });
  return id;
}

/** The rule as Madison asks Zernio to make it, from what Zernio said of it. */
function bodyOf({ rule }: RemovedRule, config: MadisonConfig): MadisonRuleDefinition['body'] {
  const { name, level, filters, conditions, lifecycle, actions, schedule, cooldownMinutes } = ruleNowSchema.parse({ rule }).rule;
  const { times, everyMinutes } = schedule;
  const body = {
    name,
    accountId: config.socialAccountId,
    adAccountId: config.customerId,
    level,
    ...(Array.isArray(filters) && filters.length > 0 && { filters }),
    conditions,
    lifecycle: lifecycle ?? {},
    actions,
    schedule: everyMinutes ? { everyMinutes } : { times },
    cooldownMinutes,
    enabled: true,
  };
  // `createOwnRule` checks every part of it before Zernio sees it.
  return body as MadisonRuleDefinition['body'];
}

/**
 * Makes one rule again from its record, and gives its new id. Null: it was never deleted, or another rule has its place. `settles`: `take`
 * never takes it a second time.
 */
async function putRuleBack(
  api: ZernioApi,
  account: Settling,
  hold: Hold,
  { id, removed, settles }: { id: string; removed: RemovedRule; settles: boolean },
): Promise<string | null> {
  const { db, config } = account;
  const { workspaceId } = config;
  // Its delete had no clear answer, and it is still there.
  if (removed.state === 'asked' && (await readWhole(api, id))) return null;
  const note = (state: RemovedRule['state']) => noteRemovedRule(db, workspaceId, id, { ...removed, state });
  const newId = await makeRule(api, account, hold, {
    check: removed.check,
    body: bodyOf(removed, config),
    asked: removed.state === 'making',
    beforeMake: () => note('making'),
  }).catch(async (error: unknown) => {
    if (isRefusal(error)) await quietly(note(removed.state === 'making' ? 'making' : 'deleted'));
    throw error;
  });
  if (!newId) return null;
  if (settles) await noteSettledRules(db, workspaceId, [newId]);
  await note('back');
  return newId;
}

async function putLateRulesBack(account: Settling): Promise<void> {
  const { db, config, log } = account;
  const read = async () =>
    [...(await readRemovedRules(db, config.workspaceId))].filter(([, one]) => one.customerId === config.customerId && one.state !== 'back');
  if ((await read()).length === 0) return;
  await whenFree(account, async (hold) => {
    const api = await rulesApi(account);
    for (const [id, removed] of await read()) {
      const isBack = (await putRuleBack(api, account, hold, { id, removed, settles: true })) !== null;
      log.info(
        isBack ? '[setup] a late rule of Madison is there again' : '[setup] a late rule of Madison is not made again: a rule has its place',
        placeOf(account),
      );
    }
  });
}

/**
 * One run of all of it on one ad account: makes one late rule with the definition and the call of a set-up, counts it, deletes it, makes it
 * again from its record, and deletes that one too. It stops at the first step that fails, and never runs a second time on the ad account.
 * One line for each step; the line of a failure says what is left at Zernio. An ad account that has such a rule, or had one, is refused.
 */
async function tryLateRules(account: Settling): Promise<void> {
  const { db, config, log } = account;
  const { workspaceId, customerId } = config;
  const [began, ended] = [`trial-${customerId}`, `trial-end-${customerId}`];
  const marks = await readSettledRules(db, workspaceId);
  const [definition] = lateDefinitions(config);
  if (!definition || marks.has(ended)) return;
  const { checkKey, body } = definition;
  const check = checkOf(definition);
  const known = async () => Object.entries((await findOwnRuleIds(db, config)) ?? {}).filter(([, one]) => one === check);
  const leftIn = async (api: ZernioApi) => (await rulesNamed(api, account, body.name)).map(({ id }) => id).join(', ');
  const failed = async (step: string, error: unknown, api: ZernioApi | null) => {
    const left = api ? await leftIn(api).catch(() => 'not known') : 'none';
    log.warn(`[setup] trial of the late rules: ${step} failed`, {
      error: textOf(error),
      leftAtZernio: left || 'none',
      ...placeOf(account),
    });
  };
  const ran = await alone(account, async (hold) => {
    if (marks.has(began)) {
      await failed('a step', new Error('Madison stopped in the middle of the trial'), await rulesApi(account));
      // Of the trial only: the ad account had no such rule before it.
      for (const [id] of await known()) await forgetRemovedRule(db, workspaceId, id);
      return noteSettledRules(db, workspaceId, [ended]);
    }
    let step = 'look';
    const ok = (next: string) => {
      log.info(`[setup] trial of the late rules: ${step} ok`, placeOf(account));
      step = next;
    };
    // Only when the ad account had no such rule: what has the name after that is of the trial.
    let api: ZernioApi | null = null;
    try {
      const readOnly = await whyReadOnly();
      if (readOnly) throw new Error(readOnly);
      const zernio = await rulesApi(account);
      if (!(await findOwnRuleIds(db, config))) throw new Error('Madison made no rules on this ad account');
      const stored = await readStoredRules({ config, api: zernio });
      const own = (await findOwnRuleIds(db, config)) ?? {};
      const isTaken = (await known()).length > 0 || stored.some(({ name }) => name === body.name);
      if (isTaken) throw new Error(`the ad account has a rule of ${checkKey}, or had one`);
      // Another workspace that works on the same ad account would lose its rules too, or get them twice. It shows only by its rules.
      if (stored.some(({ id, name }) => !Object.hasOwn(own, id) && checkOfRuleName({ name, config })))
        throw new Error('the ad account has rules of another Madison');
      // Only now: a trial that stopped before this changed nothing, and starts again.
      await noteSettledRules(db, workspaceId, [began]);
      api = zernio;
      ok('make');
      const id = await makeRule(api, account, hold, { check, body });
      if (!id) throw new Error('a rule with its name came meanwhile');
      ok('count');
      const open = await openRules(account);
      if (open.length !== 1 || 'why' in (await readLateRule(api, account, id))) throw new Error('the new rule is not one to take');
      ok('take');
      if ((await takeRule(api, account, hold, [id, check])).end !== 'deleted') throw new Error('the rule was not deleted');
      ok('put back');
      const removed = (await readRemovedRules(db, workspaceId)).get(id);
      const newId = removed ? await putRuleBack(api, account, hold, { id, removed, settles: false }) : null;
      if (!newId) throw new Error('the rule is not there again');
      ok('take again');
      if ((await takeRule(api, account, hold, [newId, check])).end !== 'deleted') throw new Error('the second rule was not deleted');
      ok('look for what is left');
      if (await leftIn(api)) throw new Error('a rule is left');
      ok('end');
    } catch (error) {
      await failed(step, error, api);
    }
    // No record of the trial stays, so a later `put-back` makes none of its rules. `take` still sees one that is left.
    if (api) for (const [id] of await known()) await forgetRemovedRule(db, workspaceId, id);
    await noteSettledRules(db, workspaceId, [ended]);
  });
  if (!ran) log.info('[setup] trial of the late rules: a save is under way, so it runs in the next hour', placeOf(account));
}
