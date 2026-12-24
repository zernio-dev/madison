import { getDb } from '../../db';
import { logger } from '../../logger';
import { ZernioApiError } from '../../zernio-api/client';
import { type MadisonConfig, type MadisonPlatform, refreshAccounts } from '../config';
import { cloudMode } from '../install-mode';
import { findOwnRuleIds, insertOwnRuleIds, isMissingTable, type RuleIds } from '../repositories/own-rules.repository';
import {
  claimRulesSetup,
  findRulesSetup,
  finishRulesSetup,
  MAKING_RULES,
  markMakingRules,
  type RulesLease,
} from '../repositories/rules-setup.repository';
import { UnconfirmedRuleError } from '../services/create-own-rule';
import { findRulesToAdopt, ruleWithMadisonName } from '../services/read-own-rules';
import { syncAccountRules } from '../services/sync-rules';
import { noteOwnAlerts } from '../services/update-own-alerts';
import type { MadisonDb } from '../types';
import { ownRulesApis } from '../user-rules/zernio-rules-api';
import type { RulesStatus } from './rules-contract';
import { chosenAccounts, problemOf, readOnlyReason, seeConnection, textOf } from './setup-access';

/**
 * Madison's own alert rules on the ad account that a person chose: knowing which rules are its own from the moment of the choice, and
 * the same sync as `pnpm sync-rules --apply` when the ad account has none. The server makes them when the ad account is chosen, and the
 * scheduler tries again after a failure: a self-hosted one in its job `rules`, the cloud's in its sweep consumer. The cloud has no
 * `sync-rules` for a person to run, so there a try also finishes a set that a failed or stopped try left part made, with creates only.
 * One row of `madison_rules_setup` per ad account holds the try that runs, so that the web app and the scheduler never make them at the
 * same time, and says how the last try ended. The rules only send alerts: none of them can change an ad. A rule that Madison did not
 * adopt, by the id it stores, is never touched.
 */

const SILENT = { info: () => undefined, warn: () => undefined };

/**
 * The rules with Madison's names, stored as Madison's own. It stores nothing when the list has none: Zernio also answers an empty list
 * to a key that cannot see the rules, and an empty row would make a later update create every rule a second time. The hourly run
 * decides then, as before. A row that is there stays.
 */
async function adopt({ config, log }: { config: MadisonConfig; log: (message: string) => void }): Promise<void> {
  const { workspaceId, customerId } = config;
  const db = getDb();
  if (await findOwnRuleIds(db, { workspaceId, customerId })) return;
  const ruleIds = await findRulesToAdopt({ config, client: ownRulesApis().api, logger: { info: log, warn: log } });
  const found = Object.keys(ruleIds).length;
  if (found === 0) return log('no rule of Madison was found on the ad account: nothing is stored, and the next hourly run looks again');
  await insertOwnRuleIds(db, { workspaceId, customerId, ruleIds });
  log(`${found} rules of Madison were taken as its own, from now on known by id`);
}

/** The save of the choice is the answer that counts: a slow read of Zernio does not hold it back. */
const ADOPT_WAIT_MS = 20_000;

/**
 * Takes the rules of the ad account that was just chosen as Madison's own, with the same database and settings as the hourly run,
 * and the key that the rules page uses. A failure never undoes the choice: it is one line in the log, and the next hourly run does
 * the same.
 */
export async function adoptRulesAfterChoice({ platform, customerId }: { platform: MadisonPlatform; customerId: string }): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let adopting: Promise<void>;
  try {
    // madison-agentd wrote madison.yaml: this process reads it again to see the account.
    refreshAccounts();
    const config = chosenAccounts().find((account) => account.platform === platform && account.customerId === customerId);
    if (!config) throw new Error('the web app does not see the ad account in madison.yaml yet');
    const log = (message: string) => logger.info(`[setup] ${message}`, { customerId });
    adopting = adopt({ config, log });
    adopting.catch(() => undefined); // when the wait ends first, a later failure has no one to tell
    await Promise.race([
      adopting,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Zernio took too long to answer')), ADOPT_WAIT_MS);
      }),
    ]);
  } catch (error) {
    logger.warn('[setup] Madison did not take the rules of the chosen ad account as its own; the next hourly run tries again', {
      customerId,
      error: textOf(error),
    });
  } finally {
    clearTimeout(timer);
  }
}

/** The ids that are Madison's: the stored ones, else (without a row) the same rules that the hourly run would take as Madison's. */
export async function ownIdsOf({
  db,
  config,
  api,
}: {
  db: MadisonDb;
  config: MadisonConfig;
  api: ReturnType<typeof ownRulesApis>['api'];
}): Promise<RuleIds> {
  const stored = await findOwnRuleIds(db, { workspaceId: config.workspaceId, customerId: config.customerId });
  return stored ?? (await findRulesToAdopt({ config, client: api, logger: SILENT }));
}

/**
 * What to tell a person when the sync stopped. A rule that Zernio may have made, with no id of it stored here, is found by its name at
 * the next try, which then makes nothing. Any other stop is safe to try again: the next try does what is left.
 */
function whyNotMade(error: unknown): string {
  // The sync reads the table before it writes anything.
  if (isMissingTable(error)) return problemOf(error);
  if (error instanceof UnconfirmedRuleError) return `Madison could not make its rules. ${error.message}.`;
  if (error instanceof ZernioApiError && error.reason === 'rate-limited') return 'Zernio was busy, so some alerts can be missing.';
  if (error instanceof ZernioApiError && (error.details.status === 401 || error.details.status === 403))
    return `Madison could not make its rules. ${problemOf(error)}`;
  return `Madison could not make all its rules, and some may be made already.${cloudMode() ? ' Madison tries again later.' : ''}`;
}

/** Self-hosted, a person makes the rest of a set that a try left part made: no next try does. */
const REST_BY_HAND = "The self-hosting guide has the command that makes the rest: see Madison's rules.";

/** A try that failed: `problem` is for a person, `reason` (Zernio's own message) for the log. `final`: a new try would do the same, so a person must act. */
class RulesNotMade extends Error {
  constructor(
    readonly problem: string,
    readonly reason: string,
    readonly final = false,
  ) {
    super(reason);
  }
}

/** The try held the row past its time, and another run took it: that run makes the rules and writes how it ended. */
class LostRow extends Error {}

/** A rule with one of Madison's names that it does not know by id: two with one name, one that does more than notify, or one that no run took as Madison's. */
const unknownRule = (name: string) =>
  // A rule that is turned off still has the name: only a new name lets the next choice go on. It can be the alert of another Madison on the
  // same ad account, so the text never asks to delete it. When it is one that Madison made here
  // and that Zernio did not confirm, it then goes on under its new name next to Madison's: it only tells, and a person can turn it off.
  new RulesNotMade(
    `A rule in Zernio has the name of one of Madison's alerts: "${name}". If nobody in your team made it, another Madison may use it. Do not delete it: rename it there, then choose the ad account again.`,
    'a rule with one of its names is there, and it is not known as its own',
    true,
  );

const reasonOf = (error: unknown): string =>
  error instanceof Error && error.cause ? `${textOf(error)} (${textOf(error.cause)})` : textOf(error);

/** One step of a try: its failure, in the words of the step. */
async function step<T>(work: () => Promise<T>, problem: (error: unknown) => string): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw error instanceof RulesNotMade ? error : new RulesNotMade(problem(error), reasonOf(error));
  }
}

/** Where a try writes its one line. The web app gives its logger, the scheduler its own. */
export interface RulesLog {
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
}

/**
 * The same sync as `pnpm sync-rules --apply`, for one ad account, when the account has none of Madison's rules: the key may change
 * rules, it sees the connection, and no rule of Madison is there, by id or by name. Returns how many rules of Madison the ad account
 * has after it made them, and 0 when Madison knows its rules there already (stored, or taken by the next hourly run): then it changes
 * nothing. A rule with one of its names that it cannot take as its own (`unknownRule`) stops it too, and a person must look.
 * `finish` (the cloud, after a try of its own that did not end): with some rules of Madison known already, it makes the missing ones
 * and nothing else. A rule of Madison that differs from its definition stays as it is: in the cloud a person may have changed it on
 * the Rules page. A rule with one of its names that it does not know by id stops it, as on an account with none: a create that
 * Zernio did not confirm may have made it, and a second copy would alert twice.
 */
async function makeRules({
  db,
  config,
  log,
  finish = false,
  mark,
  hourly = false,
}: {
  db: MadisonDb;
  config: MadisonConfig;
  log: RulesLog;
  finish?: boolean;
  /** Says on the row that this try makes rules now, just before the first. False: the try holds the row no more. */
  mark: () => Promise<boolean>;
  /** The cloud's hourly try, not a choice: a person who chooses sees a key or a connection that does not work. */
  hourly?: boolean;
}): Promise<number> {
  // The cloud's hourly try on an ad account whose rules Madison knows, and that it does not finish: nothing to make, and no call
  // to Zernio, so that a busy Zernio never turns rules that are there into a problem on the page.
  if (hourly && cloudMode() && !finish) {
    const known = await step(() => findOwnRuleIds(db, config), problemOf);
    if (Object.keys(known ?? {}).length > 0) return 0;
  }
  const why = await readOnlyReason();
  if (why) throw new RulesNotMade(why, why);
  const { api, v2 } = await step(async () => ownRulesApis(), problemOf);
  // Before any write: a key that cannot see the connection stops here, so an empty list of rules is never taken for "no rules".
  await step(() => seeConnection({ config, v2 }), problemOf);
  // An empty stored row counts as none.
  const own = await step(() => ownIdsOf({ db, config, api }), problemOf);
  const sync = async (rest: { confirmRewrite?: () => Promise<boolean>; onlyNew?: boolean } = {}) => {
    // Another run took the row (this one held it past its time): that run makes the rules.
    if (!(await step(mark, problemOf))) throw new LostRow();
    return step(
      () => syncAccountRules({ config, db, api, dryRun: false, log: (line) => log.info(`[setup] ${line}`), ...rest }),
      whyNotMade,
    );
  };
  if (Object.keys(own).length > 0) {
    if (!finish) return 0;
    const unknown = await step(() => ruleWithMadisonName({ config, client: api, known: new Set(Object.keys(own)) }), problemOf);
    if (unknown !== null) throw unknownRule(unknown);
    // Every update, rename or disable of a rule it knows is declined, and one that a person deleted stays deleted.
    await sync({ confirmRewrite: async () => false, onlyNew: true });
    const known = await findOwnRuleIds(db, { workspaceId: config.workspaceId, customerId: config.customerId }).catch(() => null);
    return Object.keys(known ?? {}).length;
  }
  const unknown = await step(() => ruleWithMadisonName({ config, client: api }), problemOf);
  if (unknown !== null) throw unknownRule(unknown);
  await sync();
  const made = await findOwnRuleIds(db, { workspaceId: config.workspaceId, customerId: config.customerId }).catch(() => null);
  return Object.keys(made ?? {}).length;
}

const setupLog: RulesLog = {
  info: (message, context) => logger.info(message, context),
  warn: (message, context) => logger.warn(message, context),
};

/**
 * Whether a try finishes a set left part made: only in the cloud, which has no sync-rules, and only when a try of Madison's own began
 * to make rules there and did not end (`made` is `MAKING_RULES` on a `making` or `failed` row) while some of its rules are stored.
 * Rules that Madison adopted by name, or a set that was made (a person may have deleted a rule since), stay as they are.
 */
async function finishesSet(db: MadisonDb, config: MadisonConfig): Promise<boolean> {
  if (!cloudMode()) return false;
  const own = await findOwnRuleIds(db, config);
  if (!own || Object.keys(own).length === 0) return false;
  const row = await findRulesSetup(db, config);
  return row !== null && (row.state === 'making' || row.state === 'failed') && (row.made === MAKING_RULES || row.made === null);
}

/** How long one try holds the ad account. A sync asks Zernio once for each rule, which takes some minutes at most. */
export const HOLD_MS = 15 * 60 * 1000;
/** The waits after the 1st, 2nd and 3rd failure in a row, in minutes. The last one repeats. */
const RETRY_MINUTES = [5, 30, 120, 360];

type Env = Record<string, string | undefined>;

/** `MADISON_RULES_RETRY_MINUTES` (minutes, with commas) changes the waits, for a test. A value that is not such a list is not used. */
export function retryWaits(env: Env = process.env): number[] {
  const waits = env.MADISON_RULES_RETRY_MINUTES?.split(',').map((part) => Number(part.trim()));
  return waits?.length && waits.every((wait) => Number.isFinite(wait) && wait > 0) ? waits : RETRY_MINUTES;
}

/** When the scheduler tries again after `failures` failures in a row. */
export function nextTryAfter(failures: number, now: Date, env: Env = process.env): Date {
  const waits = retryWaits(env);
  return new Date(now.getTime() + waits[Math.min(Math.max(failures, 1), waits.length) - 1] * 60_000);
}

/** One try on an ad account that this run holds: it makes the rules when there are none, stores how it ended, and writes one line. It never throws. */
async function runTry({
  db,
  config,
  lease,
  log,
  finish,
  hourly = false,
}: {
  db: MadisonDb;
  config: MadisonConfig;
  lease: RulesLease;
  log: RulesLog;
  /** The cloud, after a try of its own that did not end: `makeRules` finishes the set. */
  finish: boolean;
  hourly?: boolean;
}): Promise<void> {
  const { platform, customerId } = config;
  const name = `Madison's rules for ${platform} account ${customerId}`;
  let outcome: { made: number } | { problem: string; nextTryAt: Date | null };
  const cloud = cloudMode();
  try {
    const made = await makeRules({ db, config, log, finish, hourly, mark: () => markMakingRules(db, lease) });
    outcome = { made };
    log.info(`${name}: made ${made === 0 ? '0 (they were there already)' : made}`, { platform, customerId });
  } catch (error) {
    if (error instanceof LostRow) {
      log.warn(`${name}: stopped before the first rule: another run holds the ad account now`, { platform, customerId });
      return;
    }
    const failed = error instanceof RulesNotMade ? error : new RulesNotMade(whyNotMade(error), reasonOf(error));
    // With a rule of Madison on the ad account, a new try would make nothing: `sync-rules --apply` does the rest, and the problem says so.
    // The cloud has no sync-rules: there the next try finishes the set.
    const stored = await findOwnRuleIds(db, { workspaceId: config.workspaceId, customerId }).catch(() => null);
    const partMade = !cloud && Object.keys(stored ?? {}).length > 0;
    const nextTryAt = failed.final || partMade ? null : nextTryAfter(lease.failures + 1, new Date());
    outcome = { problem: partMade && !failed.final ? `${failed.problem} ${REST_BY_HAND}` : failed.problem, nextTryAt };
    const next = nextTryAt
      ? `next try at ${nextTryAt.toISOString()}`
      : failed.final
        ? 'no next try: a person must look'
        : 'no next try: some of them are made, and sync-rules does the rest';
    log.warn(`${name}: failed: ${failed.reason}; ${next}`, { platform, customerId });
  }
  // Also after a failure: some can be made, from the settings of now.
  if (cloud) await noteOwnAlerts(db, config);
  // A row that is not written lets the ad account go when the hold ends: the scheduler tries again then.
  await finishRulesSetup(db, lease, outcome).catch((error: unknown) =>
    log.warn(`${name}: how the try ended is not stored`, { platform, customerId, error: textOf(error) }),
  );
}

/**
 * A person chose this ad account: Madison makes its rules on it when it has none. The ad account is taken before the answer, so that the
 * page shows at once that the rules are being made, and the rules are made after it, in this process: a closed page does not stop them.
 * The scheduler tries again when the try fails or its process stops. Never throws: the choice is saved already. `done` ends with the
 * try; null when no try started, for example because another one holds the ad account.
 */
export async function startRulesAfterChoice({
  platform,
  customerId,
}: {
  platform: MadisonPlatform;
  customerId: string;
}): Promise<{ done: Promise<void> } | null> {
  try {
    // adoptRulesAfterChoice read madison.yaml again just before.
    const config = chosenAccounts().find((account) => account.platform === platform && account.customerId === customerId);
    if (!config) throw new Error('the web app does not see the ad account in madison.yaml yet');
    const db = getDb();
    // Read before the claim, which marks the row `making`.
    const finish = await finishesSet(db, config);
    const lease = await claimRulesSetup(db, { ...config, trigger: 'choice', now: new Date(), holdMs: HOLD_MS });
    if (!lease) {
      logger.info('[setup] Madison is making the rules of this ad account already', { customerId });
      return null;
    }
    return { done: runTry({ db, config, lease, log: setupLog, finish }) };
  } catch (error) {
    logger.warn('[setup] Madison did not start to make the rules of the chosen ad account; the scheduler tries again', {
      customerId,
      error: textOf(error),
    });
    return null;
  }
}

/**
 * The rules are there, or Madison still may not change rules in Zernio: a new try would end as the last one did, until that right changes.
 * Not so when Madison knows the rules of the ad account, and has none left to make (`finish`): that try only says that they are there.
 */
async function hasNothingToTry(db: MadisonDb, config: MadisonConfig, finish: boolean): Promise<boolean> {
  const row = await findRulesSetup(db, config);
  if (row?.state === 'ready') return true;
  if (row?.state !== 'failed' || row.problem === null) return false;
  if (!finish && Object.keys((await findOwnRuleIds(db, config)) ?? {}).length > 0) return false;
  return row.problem === (await readOnlyReason());
}

/** Said once by a process: the database has no table for this yet. */
let saidNoTable = false;

/**
 * For the scheduler, on each run: each chosen ad account with no stored rule of Madison gets a try when its wait is over, one after the
 * other. An ad account with stored rules costs one read of the database and no call to Zernio, and so does one whose wait goes on.
 * `accounts`: only these (the cloud's sweep consumer passes the one ad account of its message); by default every chosen one.
 */
export async function retryMissingRules({
  db,
  log,
  clock = () => new Date(),
  accounts,
}: {
  db: MadisonDb;
  log: RulesLog;
  clock?: () => Date;
  accounts?: readonly MadisonConfig[];
}): Promise<void> {
  for (const config of accounts ?? chosenAccounts()) {
    try {
      // A self-hosted Madison leaves an ad account whose rules it knows: sync-rules does the rest there. In the cloud the claim
      // decides: it takes a try that stopped, or one that failed and waited. Such a try finishes a set left part made
      // (`finishesSet`); with no part-made set it finds the rules there, and the ad account is ready.
      const own = cloudMode() ? null : await findOwnRuleIds(db, config);
      if (own && Object.keys(own).length > 0) continue;
      const finish = await finishesSet(db, config);
      if (cloudMode() && (await hasNothingToTry(db, config, finish))) continue;
      // The time of this claim, not of the start of the run: a try before it may have taken minutes.
      const lease = await claimRulesSetup(db, {
        ...config,
        trigger: 'retry',
        now: clock(),
        holdMs: HOLD_MS,
        takesOlderTries: cloudMode(),
      });
      if (lease) await runTry({ db, config, lease, log, finish, hourly: true });
    } catch (error) {
      if (!isMissingTable(error)) throw error;
      if (!saidNoTable)
        log.warn("Madison's rules are not made: the database is older than this version. Start Madison again to update it.");
      saidNoTable = true;
      return;
    }
  }
}

/** What the page shows for each chosen ad account. An ad account with no row yet is left out. */
export async function readRulesStatus(): Promise<RulesStatus[]> {
  const db = getDb();
  const rows = await Promise.all(chosenAccounts().map(async (config) => ({ config, row: await findRulesSetup(db, config) }))).catch(
    (error: unknown) => {
      if (isMissingTable(error)) return [];
      throw error;
    },
  );
  return rows.flatMap(({ config, row }) =>
    row
      ? [
          {
            platform: config.platform,
            customerId: config.customerId,
            state: row.state,
            // A time that is over says nothing: the next try is in the next hourly check, or after a change of Madison's right.
            nextTryAt: row.state === 'failed' && row.nextTryAt && row.nextTryAt > new Date() ? row.nextTryAt.toISOString() : null,
            problem: row.state === 'failed' ? row.problem : null,
          },
        ]
      : [],
  );
}
