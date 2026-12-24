import { type MadisonConfig, readAccounts, RULE_CHECK_KIND } from '../config';
import { cloudMode } from '../install-mode';
import { endAskedRule, findAskedRule, noteAskedRule } from '../repositories/check-save.repository';
import { addOwnRuleId, findOwnRuleIds, isMissingTable, type RuleIds } from '../repositories/own-rules.repository';
import { claimLeftOutRules, findRulesSetup, finishLeftOutRules, tryLeftOutRulesAgain } from '../repositories/rules-setup.repository';
import { hadNoHourlyNumbers } from '../repositories/sweeps.repository';
import { checkOf, checkOfRuleName, madisonRules, type MadisonRuleDefinition, makesNow, readsHourlyWindow } from '../rules/definitions';
import { comparable, sameJson } from '../rules/plan-rule-sync';
import { createOwnRule, hasNoPlace, newRule, UnconfirmedRuleError } from '../services/create-own-rule';
import { readStoredRules } from '../services/sync-rules';
import { noteOwnAlerts } from '../services/update-own-alerts';
import type { CheckKey, MadisonDb, SweepRow } from '../types';
import { ownRulesApis, whyReadOnly } from '../user-rules/zernio-rules-api';
import { workspaceContext } from '../workspace-context';
import { refuseDeleted } from '../workspace-exit/refuse-deleted';
import { previewWorkspaceSettings } from '../workspace-settings-write';
import { readZernioSource } from '../zernio-login/known-workspace';
import { hadNoAlerts, hasAlertsOf } from './login-rules';
import { seeConnection, textOf } from './setup-access';
import { HOLD_MS, nextTryAfter, retryWaits, type RulesLog } from './setup-rules';

/**
 * Zernio keeps hourly numbers for some ad accounts only, and refuses a rule that reads them on the others: Madison leaves such a rule
 * out when it makes its rules. Zernio can start to keep them later. Then a hosted Madison adds the rules that were left out, after the
 * hourly check that saw it, and changes nothing else: no rule that is there gets an update, a new name, a pause or a start.
 * A self-hosted Madison adds nothing by itself: there a person runs `sync-rules`.
 */

/** After the waits of `retryWaits` comes one last try, this long after the one before it. */
const LAST_WAIT_MS = 24 * 3_600_000;
/** Something that is no failure stands in the way (Zernio has no place now, or Madison may only read): then it looks again. */
const LOOK_AGAIN_MS = 6 * 3_600_000;

/** Zernio's clock and Madison's can differ by this much. */
const CLOCKS_DIFFER_MS = 2 * 60_000;
/** Zernio makes a rule long before this, also when Madison did not wait for the answer. */
const MADE_WITHIN_MS = 5 * 60_000;
const isOfThatTime = (createdAt: string, asked: Date): boolean => {
  const after = Date.parse(createdAt) - asked.getTime();
  return after >= -CLOCKS_DIFFER_MS && after <= MADE_WITHIN_MS + CLOCKS_DIFFER_MS;
};

const mostTries = () => retryWaits().length + 2;
const nextTry = (failures: number, now: Date): Date =>
  failures <= retryWaits().length ? nextTryAfter(failures, now) : new Date(now.getTime() + LAST_WAIT_MS);

/**
 * The hourly rules that Madison never made here. The stored ids tell it: an id stays when its rule is deleted at Zernio, so a check with an
 * id was made once, and a person deleted its rule.
 */
function neverMade(config: MadisonConfig, own: RuleIds): MadisonRuleDefinition[] {
  const made = new Set(Object.values(own));
  return madisonRules(config).filter((rule) => makesNow(rule.checkKey) && readsHourlyWindow(rule.body) && !made.has(checkOf(rule)));
}

/**
 * The rules that were left out on an ad account whose rules are made. Rules that Madison took as its own by name say nothing about one
 * that a person deleted before: there a check of the ad account must also have said that Zernio kept no hourly numbers.
 * Nothing is left out on a login without the other alerts: a person decides about the whole set there (login-rules.ts).
 */
async function findLeftOut(db: MadisonDb, config: MadisonConfig) {
  if (!cloudMode()) return null;
  const own = await findOwnRuleIds(db, config);
  if (!own || Object.keys(own).length === 0) return null;
  const rules = neverMade(config, own);
  if (rules.length === 0) return null;
  const row = await findRulesSetup(db, config);
  if (row?.state !== 'ready') return null;
  if (!((row.made ?? 0) > 0) && !(await hadNoHourlyNumbers(db, config))) return null;
  if (await hadNoAlerts(db, config)) return null;
  return { rules, row };
}

/** For the words of a check that has no rule yet: the rules that Madison adds by itself soon, and those that wait until it may change rules. */
interface ToAdd {
  comes: ReadonlySet<string>;
  waits: ReadonlySet<string>;
}

export async function checksToAdd(db: MadisonDb, config: MadisonConfig): Promise<ToAdd> {
  const found = await findLeftOut(db, config);
  const checks = new Set(found && found.row.failures < mostTries() ? found.rules.map(checkOf) : []);
  const none = new Set<string>();
  // The only problem that is stored for them: Madison may only read.
  return found?.row.problem ? { comes: none, waits: checks } : { comes: checks, waits: none };
}

/**
 * A finished hourly check with the words of now for the rules that Madison adds: a person can have given or taken the right to change rules
 * since that check. A check that ran before Madison knew that it adds these rules itself stored them as missing: the page says the truth at
 * once, and not only after the next check.
 */
export async function withReasonsOfNow(db: MadisonDb, config: MadisonConfig, sweep: SweepRow): Promise<SweepRow> {
  const reasons = sweep.summary?.skipReasons ?? {};
  const hourly = config.ruleChecks.filter((check) => RULE_CHECK_KIND[check] === 'hourly');
  const toAdd = hourly.filter((check) => reasons[check] === 'rule-comes' || reasons[check] === 'rule-waits');
  const missing = hourly.filter((check) => reasons[check] === 'rule-missing');
  if (!sweep.summary || toAdd.length + missing.length === 0) return sweep;
  // A self-hosted Madison whose update did not finish has no table for these yet: the words of the check stay.
  const known = await Promise.all([checksToAdd(db, config), findOwnRuleIds(db, config)]).catch((error: unknown) => {
    if (isMissingTable(error)) return null;
    throw error;
  });
  if (!known) return sweep;
  const [{ comes, waits }, own] = known;
  const rulesOf = (check: CheckKey) => madisonRules(config).filter((rule) => rule.checkKey === check);
  const now: Partial<Record<CheckKey, 'not-made' | 'rule-comes' | 'rule-waits'>> = {};
  // A rule that was made since then has no run yet: it comes.
  for (const check of toAdd) now[check] = rulesOf(check).some((rule) => waits.has(checkOf(rule))) ? 'rule-waits' : 'rule-comes';
  const made = new Set(Object.values(own ?? {}));
  // This check knew which rules Madison adds: it said so of one. Then where it still said "missing", a rule that was made is gone, also
  // while others of the same alert come. "Not made" proves nothing: a check says it too after the last try to add them.
  const looked = toAdd.length > 0;
  for (const check of missing) {
    // A rule with an id was made: what happened to it, only a check can see.
    const rules = rulesOf(check);
    const never = rules.filter((rule) => !made.has(checkOf(rule)));
    const allIn = (checks: ReadonlySet<string>) => never.every((rule) => checks.has(checkOf(rule)));
    if (never.length === 0 || (looked && never.length < rules.length)) continue;
    if (!makesNow(check)) now[check] = 'not-made';
    else if (allIn(comes)) now[check] = 'rule-comes';
    else if (allIn(waits)) now[check] = 'rule-waits';
  }
  return { ...sweep, summary: { ...sweep.summary, skipReasons: { ...reasons, ...now } } };
}

/**
 * Makes the rules one after the other. `no-place`: Zernio took another ad account first, or stopped to keep the numbers. `none-here`: the
 * other alerts are not on this login.
 * A rule with the name of one of them that Madison does not know stops only that one: a second one would tell everything twice. It is
 * Madison's own only when Madison asked Zernio for it and got no clear answer, and the one rule there is exactly that one, made at that time.
 */
async function addRules({
  db,
  config,
  log,
  clock,
}: {
  db: MadisonDb;
  config: MadisonConfig;
  log: RulesLog;
  clock: () => Date;
}): Promise<'added' | 'no-place' | 'none-here'> {
  const { api, v2 } = ownRulesApis();
  // A login that cannot see the connection gets an empty list of rules.
  await seeConnection({ config, v2 });
  const own = (await findOwnRuleIds(db, config)) ?? {};
  const rules = neverMade(config, own);
  const stored = await readStoredRules({ config, api });
  if (!hasAlertsOf(config, { rules: stored, own })) return 'none-here';
  const unknown = stored.filter(({ id }) => !Object.hasOwn(own, id));
  const inTheWay: string[] = [];
  const { workspaceId, customerId } = config;
  for (const rule of rules) {
    const check = checkOf(rule);
    const asked = { workspaceId, customerId, check };
    const [there, ...more] = unknown.filter(({ name }) => checkOfRuleName({ name, config }) === check);
    if (there) {
      const same = more.length === 0 && there.name === rule.body.name && sameJson(comparable(there), comparable(rule.body));
      const askedAt = same ? await findAskedRule(db, asked) : null;
      if (askedAt && isOfThatTime(there.createdAt, askedAt)) {
        await addOwnRuleId(db, { workspaceId, customerId, ruleId: there.id, check });
        await endAskedRule(db, asked);
      } else inTheWay.push(there.id);
      continue;
    }
    await refuseDeleted(db, workspaceId);
    await noteAskedRule(db, asked, clock());
    try {
      await createOwnRule({ config, db, api, rule: newRule({ check, body: rule.body }) });
      await endAskedRule(db, asked);
    } catch (error) {
      // Zernio can have made it all the same: the note stays for the next try.
      if (!(error instanceof UnconfirmedRuleError)) await endAskedRule(db, asked).catch(() => undefined);
      if (await hasNoPlace({ error, config, client: api })) return 'no-place';
      throw error;
    }
    log.info(`[setup] ${config.customerId}: create ${rule.body.name}`);
  }
  if (inTheWay.length > 0)
    throw new Error(`Madison does not know these rules as its own, and they have the name of one that it makes: ${inTheWay.join(', ')}`);
  return 'added';
}

/** The ad account as the settings are now: an owner can have changed or removed it since the check began. */
async function accountNow({ workspaceId, customerId }: MadisonConfig): Promise<MadisonConfig | undefined> {
  const accounts = readAccounts(await previewWorkspaceSettings((settings) => settings), workspaceId);
  return accounts.find((account) => account.customerId === customerId && account.enabled);
}

/** Whether a person connected Zernio again since the check began: what the login of the check may not do says nothing now. */
async function hasNewLogin(db: MadisonDb, workspaceId: string): Promise<boolean> {
  const before = workspaceContext()?.zernioSource;
  return before != null && (await readZernioSource(db, workspaceId, process.env))?.since !== before.since;
}

/**
 * Adds the hourly rules that were left out, when the hourly check just heard that Zernio keeps the hourly numbers of the ad account. With
 * nothing to add it asks Zernio nothing. The tries wait as in `retryWaits`, then comes one last try. A person who gives Madison the right
 * to change rules, or chooses the ad account again, starts them again. The ad account stays `ready`: its other rules work.
 */
export async function addLeftOutRules({
  db,
  config,
  log,
  clock = () => new Date(),
}: {
  db: MadisonDb;
  config: MadisonConfig;
  log: RulesLog;
  clock?: () => Date;
}): Promise<void> {
  const found = await findLeftOut(db, config);
  if (!found || found.row.failures >= mostTries()) return;
  const { failures } = found.row;
  const { platform, customerId } = config;
  const name = `Madison's hourly rules for ${platform} account ${customerId}`;
  const now = clock();
  const next = nextTry(failures + 1, now);
  const lease = await claimLeftOutRules(db, { ...config, failures, nextTryAt: next, now, holdMs: HOLD_MS });
  if (!lease) return;
  const lookAgain = new Date(now.getTime() + LOOK_AGAIN_MS);
  let added = false;
  // What the new rules were made from, before the row is free: a save after it finds the marks. Also after a failure: some can be made.
  let note = async () => {};
  try {
    // After the claim: no save of the settings changes the alerts while this run holds the ad account.
    const current = await accountNow(config);
    if (!current) return await finishLeftOutRules(db, lease, { waits: now, problem: null });
    const checks = new Set(neverMade(current, (await findOwnRuleIds(db, current)) ?? {}).map(checkOf));
    note = () => noteOwnAlerts(db, current, checks);
    const problem = await whyReadOnly();
    const outcome = problem ? 'read-only' : await addRules({ db, config: current, log, clock });
    await note();
    await finishLeftOutRules(db, lease, outcome === 'added' ? 'added' : { waits: lookAgain, problem });
    added = outcome === 'added';
    if (added) log.info(`${name}: added`, { platform, customerId });
    else log.info(`${name}: not added now (${outcome}); Madison looks again at ${lookAgain.toISOString()}`, { platform, customerId });
  } catch (error) {
    const last = failures + 1 >= mostTries();
    log.warn(`${name}: failed: ${textOf(error)}; ${last ? 'no next try' : `next try at ${next.toISOString()}`}`, { platform, customerId });
    await note();
    await finishLeftOutRules(db, lease, 'failed').catch((failed: unknown) =>
      log.warn(`${name}: how the try ended is not stored`, { platform, customerId, error: textOf(failed) }),
    );
  }
  // After the end of the run: a login that comes later finds a row that nobody holds. A new login also ends the one of this run, which
  // then fails.
  if (!added && (await hasNewLogin(db, config.workspaceId))) await tryLeftOutRulesAgain(db, { ...config, now: clock() });
}
