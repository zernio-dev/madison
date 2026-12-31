import { getDb } from '../../db';
import { logger } from '../../logger';
import { type ZernioApi, ZernioApiError } from '../../zernio-api/client';
import { type MadisonConfig, type MadisonPlatform, refreshAccounts } from '../config';
import { cloudMode } from '../install-mode';
import { isCheckSaveHeld, noteRepairTries, readAskedRules, readRepairTries } from '../repositories/check-save.repository';
import { findStop } from '../repositories/sweeps.repository';
import { type LoginEnd, type LoginNote, readLoginNote, replaceLoginNote } from '../repositories/login-rules.repository';
import {
  addOwnRuleId,
  deletedId,
  findOwnRuleIds,
  findOwnRules,
  insertOwnRuleIds,
  isMissingTable,
  type RuleIds,
} from '../repositories/own-rules.repository';
import { checkOfRuleName } from '../rules/definitions';
import {
  claimRulesSetup,
  findRulesSetup,
  finishRulesSetup,
  letRulesSetupGo,
  holdRulesLonger,
  MAKING_RULES,
  markMakingRules,
  type RulesLease,
} from '../repositories/rules-setup.repository';
import { UnconfirmedRuleError } from '../services/create-own-rule';
import { type IsElsewhere, takeAlertOfCutSet, takeAskedAlerts } from '../services/lost-alerts';
import { findRulesToAdopt, ruleWithMadisonName } from '../services/read-own-rules';
import { syncAccountRules } from '../services/sync-rules';
import { noteOwnAlerts } from '../services/update-own-alerts';
import type { MadisonDb } from '../types';
import { ownRulesApis } from '../user-rules/zernio-rules-api';
import { readWorkspaceSettingsAgain } from '../workspace-settings-write';
import { isOfAnother, isOpen, lookAtLogin, lookEnded, makeOnLogin, neverMade, startLook } from './login-rules';
import { type RulesStatus, TRIES_AGAIN } from './rules-contract';
import { hasRulesQueue, orderRules, type RulesFollowUp } from './rules-queue';
import { chosenAccounts, isChosenNow, NO_CONNECTION, problemOf, readOnlyReason, seeConnection, textOf } from './setup-access';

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

/** A slow read of Zernio does not hold back the rules that Madison makes after it. */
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
  if (error instanceof UnconfirmedRuleError) return `${error.message}.`;
  if (isBusy(error)) return BUSY;
  if (error instanceof ZernioApiError && error.details.status === 401) return `${NOT_FINISHED} ${problemOf(error)}`;
  if (error instanceof ZernioApiError && error.details.status === 403)
    return `${NOT_FINISHED} Zernio does not let Madison make alerts on this ad account.`;
  return NOT_FINISHED;
}

/** The same for a stop before the first write. */
const whyNotRead = (error: unknown): string => (isBusy(error) ? BUSY : problemOf(error, NOT_READ));

const isBusy = (error: unknown) => error instanceof ZernioApiError && error.reason === 'rate-limited';

const BUSY = 'Zernio was busy, so Madison could not finish the alerts.';
const NOT_FINISHED = 'Madison could not finish the alerts.';
const NOT_READ = 'Madison could not read the rules of this ad account in Zernio.';
/** A later try can end well with nothing done by a person. The others need a person first. */
const CAN_PASS = [BUSY, NOT_FINISHED, NOT_READ];

/** Self-hosted, a person makes the rest of a set that a try left part made: no next try does. */
const REST_BY_HAND = "The self-hosting guide has the command that makes the rest: see Madison's rules.";
/** The same after a first set that a try of Madison's own began: the choice of the ad account ends it (`finishesSet`). */
const REST_BY_CHOICE = 'Choose the ad account again to make the rest.';

/** A try that failed: `problem` is for a person, `reason` (Zernio's own message) for the log. `final`: a new try would do the same, so a person must act. */
class RulesNotMade extends Error {
  constructor(
    readonly problem: string,
    readonly reason: string,
    readonly final = false,
    cause?: unknown,
  ) {
    super(reason, { cause });
  }
}

/** The try held the row past its time: another run can have taken it, and then that run makes the rules and writes how it ended. */
class LostRow extends Error {}

/** A rule with one of Madison's names that it does not know by id: two with one name, one that does more than notify, or one that no run took as Madison's. */
const unknownRule = (name: string) =>
  // Madison looked, and nothing proves that it is its own (lost-alerts.ts). A rule that is turned off still has the name: only a new name lets
  // the next choice go on. It can be the alert of another Madison on the same ad account, so the text never asks to delete it.
  new RulesNotMade(
    `An alert in Zernio has the name of one of Madison's: "${name}". If nobody in your team made it, another Madison may use it. Do not delete it: rename it there, then choose the ad account again.`,
    'a rule with one of its names is there, and it is not known as its own',
    true,
  );

/**
 * The words of up to 0.1.9 for the same. That version did not look whose the alert is, so it can be one that a try of its own made just
 * before its process ended: the hourly check looks once more (`isLeftBehind`).
 */
const SAID_BEFORE = 'A rule in Zernio has the name of one of Madison\'s alerts: "';
const nameSaidBefore = (problem: string | null | undefined) =>
  problem?.startsWith(SAID_BEFORE) ? (problem.slice(SAID_BEFORE.length).split('". If nobody')[0] ?? null) : null;
/** The hourly check tries this many times to end such a set. */
const REPAIR_TRIES = 5;
/** A set that an older version began and left. A try that takes it keeps the words until its end, and can be cut too. */
const isLeftBehind = (row: Awaited<ReturnType<typeof findRulesSetup>>): boolean =>
  cloudMode() && row !== null && row.state !== 'ready' && row.nextTryAt === null && row.made !== 0 && nameSaidBefore(row.problem) !== null;

/** The person chose another login while a try worked on the one before, and nobody has looked at the new one yet. */
const NOT_LOOKED = 'Madison looks for them on this login within the hour.';
const choseAgain = () => new RulesNotMade(NOT_LOOKED, 'the person chose another login meanwhile');

const reasonOf = (error: unknown): string =>
  error instanceof Error && error.cause ? `${textOf(error)} (${textOf(error.cause)})` : textOf(error);

/** One step of a try: its failure, in the words of the step. */
async function step<T>(work: () => Promise<T>, problem: (error: unknown) => string): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw error instanceof RulesNotMade || error instanceof LostRow
      ? error
      : new RulesNotMade(problem(error), reasonOf(error), false, error);
  }
}

/** What a person ordered with the choice of the ad account. */
interface Order {
  /** They chose it now, so Madison looks where its alerts are. */
  picked?: boolean;
  /** They pressed the button for the usual alerts. */
  usual?: boolean;
}

/** What a try needs to say whose an alert is. */
interface Looks {
  /** Only a process that sees all workspaces has it. Without it a hosted try takes no alert as its own, and a later one does. */
  isElsewhere?: IsElsewhere;
  clock?: () => Date;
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
 * `finish` (after a try of its own that did not end): with some rules of Madison known already, it makes the missing ones
 * and nothing else. A rule of Madison that differs from its definition stays as it is: in the cloud a person may have changed it on
 * the Rules page. A rule with one of its names that it does not know by id stops it, as on an account with none: a create that
 * Zernio did not confirm may have made it, and a second copy would alert twice.
 * After a person chose the login of the ad account, it first looks where the rules that it knows are (login-rules.ts).
 */
async function makeRules({
  db,
  config,
  log,
  finish = false,
  mark,
  holds,
  holdsToRead,
  hourly = false,
  picked = false,
  usual = false,
  isElsewhere,
  clock,
}: Looks & {
  db: MadisonDb;
  config: MadisonConfig;
  log: RulesLog;
  finish?: boolean;
  /** Says on the row that this try makes rules now, just before the first. False: the try holds the row no more. */
  mark: () => Promise<boolean>;
  /** Asked before each write: false when another run has the row. The try holds it longer from then on, and nothing else is said on it. */
  holds: () => Promise<boolean>;
  /** Asked before each read at Zernio: many slow reads together can take longer than one hold. */
  holdsToRead: () => Promise<boolean>;
  /** The cloud's hourly try, not a choice: a person who chooses sees a key or a connection that does not work. */
  hourly?: boolean;
} & Order): Promise<number> {
  let seen = await step(() => readLoginNote(db, config), whyNotRead);
  const store = async (next: LoginNote) => {
    if (!(await step(() => replaceLoginNote(db, config, { seen, next }), whyNotRead))) throw choseAgain();
    seen = next;
  };
  // First of all: from here on, the row of this try and the note are about the same login.
  if (isOfAnother(seen, config) || (picked && !isOpen(seen))) await store(startLook(seen, config, usual));
  const note = seen;
  // The cloud's hourly try on an ad account whose rules Madison knows, and that it does not finish: nothing to make, and no call
  // to Zernio, so that a busy Zernio never turns rules that are there into a problem on the page.
  if (hourly && cloudMode() && !finish && !isOpen(note) && note?.state !== 'asks') {
    const known = await step(() => findOwnRuleIds(db, config), whyNotRead);
    if (Object.keys(known ?? {}).length > 0) return 0;
  }
  const why = await readOnlyReason();
  if (why) throw new RulesNotMade(why, why);
  const clients = await step(async () => ownRulesApis(), whyNotRead);
  const held = (client: ZernioApi): ZernioApi => ({
    ...client,
    get: async (...read) => {
      if (!(await step(holdsToRead, whyNotRead))) throw new LostRow();
      return client.get(...read);
    },
  });
  const [api, v2] = [held(clients.api), held(clients.v2)];
  // Before any write: a key that cannot see the connection stops here, so an empty list of rules is never taken for "no rules".
  config = await step(() => seeConnection({ config, v2 }), whyNotRead);
  // An empty stored row counts as none.
  let own = await step(() => ownIdsOf({ db, config, api }), whyNotRead);
  const lost = await step(() => takeLostAlerts({ db, config, api, isElsewhere, own, note, hourly }), whyNotRead);
  if (Object.keys(lost).length > 0) {
    const again = Object.keys(lost).filter((id) => id !== deletedId(lost[id]!));
    if (again.length > 0) log.info(`[setup] alerts that Madison made in a try that was cut are its own again: ${again.join(', ')}`);
    own = { ...own, ...lost };
    // Not after an alert that was added to a set that was made: a person can have deleted others of it.
    finish ||= isPartMade(await step(() => findRulesSetup(db, config), whyNotRead));
  }
  const sync = async (rest: { confirmRewrite?: () => Promise<boolean>; onlyNew?: boolean } = {}) => {
    // Another run took the row (this one held it past its time): that run makes the rules.
    if (!(await step(mark, whyNotRead))) throw new LostRow();
    const mayGoOn = async () => {
      if (!(await step(holds, whyNotRead))) throw new LostRow();
    };
    return step(
      () =>
        syncAccountRules({
          config,
          db,
          api,
          dryRun: false,
          log: (line) => log.info(`[setup] ${line}`),
          isElsewhere,
          clock,
          mayGoOn,
          ...rest,
        }),
      whyNotMade,
    );
  };
  if (Object.keys(own).length > 0) {
    const look =
      note && note.state !== 'done' ? await step(() => lookAtLogin({ db, config, api, v2, own, note, finish }), whyNotRead) : null;
    if (look?.do === 'ask') {
      await store({ state: 'asks', login: config.socialAccountId, before: beforeOf(note), at: new Date(), usual: look.usual });
      throw new RulesNotMade(look.problem, 'a person must say which alerts this login gets', true);
    }
    if (look?.do === 'nothing') await store(lookEnded(config, look.told));
    if (look?.do !== 'make' && !finish) return 0;
    const strange = look?.do === 'make' ? look.make.find(({ name }) => look.strangers.has(name))?.name : undefined;
    const unknown =
      strange ?? (await step(() => ruleWithMadisonName({ config, client: api, known: new Set(Object.keys(own)) }), whyNotRead));
    if (unknown !== null) throw unknownRule(unknown);
    if (look?.do === 'make') {
      // Before the first one: a try that stops goes on from here.
      if (look.from !== null && note?.state !== 'copies')
        await store({ state: 'copies', login: config.socialAccountId, before: beforeOf(note), at: new Date(), from: look.from });
      const mayGoOn = async () => {
        if (!(await step(holds, whyNotRead))) throw new LostRow();
        if (!(await step(() => isChosenNow(db, config), whyNotRead))) throw choseAgain();
      };
      const told = await step(
        () => makeOnLogin({ db, config, api, look, own, mayGoOn, log: (line) => log.info(`[setup] ${line}`), isElsewhere, clock }),
        whyNotMade,
      );
      await store(lookEnded(config, told));
      return Object.keys((await findOwnRuleIds(db, config).catch(() => null)) ?? {}).length;
    }
    // Every update, rename or disable of a rule it knows is declined, and one that a person deleted stays deleted.
    await sync({ confirmRewrite: async () => false, onlyNew: true });
    const known = await findOwnRuleIds(db, { workspaceId: config.workspaceId, customerId: config.customerId }).catch(() => null);
    // An own server has no check that adds a rule later: the page names each one that Zernio had no place for.
    if (!cloudMode() && known && look?.do === 'nothing')
      await store(lookEnded(config, { ...look.told, absent: [...look.told.absent, ...neverMade(config, known)] }));
    return Object.keys(known ?? {}).length;
  }
  const unknown = await step(() => ruleWithMadisonName({ config, client: api }), whyNotRead);
  if (unknown !== null) throw unknownRule(unknown);
  // Madison knows no rule on any login. Before the first one: after a stop, a look would take a part of the set for all of it.
  if (note?.state !== 'done') await store(lookEnded(config));
  await sync();
  const made = await findOwnRuleIds(db, { workspaceId: config.workspaceId, customerId: config.customerId }).catch(() => null);
  return Object.keys(made ?? {}).length;
}

/**
 * The alerts that Zernio has from a try of Madison's own that did not end, stored as its own now. From the notes of before each call; without
 * one, from the set that an older version left (`takeAlertOfCutSet`). Only a person who chooses gets one again that somebody deleted since
 * the page named it: the hourly try counts it as made. One that got another name is not deleted, so the try makes Madison's own.
 */
async function takeLostAlerts({
  own,
  note,
  hourly,
  ...context
}: {
  db: MadisonDb;
  config: MadisonConfig;
  api: ReturnType<typeof ownRulesApis>['api'];
  isElsewhere?: IsElsewhere;
  own: RuleIds;
  note: LoginNote | null;
  hourly: boolean;
}): Promise<RuleIds> {
  const { db, config } = context;
  const { workspaceId, customerId, socialAccountId: login } = config;
  const stored = await findOwnRules(db, config);
  if (!stored) return {};
  const asked = await readAskedRules(db, config);
  if (asked.size > 0) return (await takeAskedAlerts(context, { own, asked })).taken;
  const row = await findRulesSetup(db, config);
  if (!row || !isPartMade(row)) return {};
  // A try that failed since wrote its own problem on the row.
  const saidName = nameSaidBefore(row.problem) ?? (hourly ? ((await readRepairTries(db, config))?.name ?? null) : null);
  const found = await takeAlertOfCutSet(context, { own, storedAt: stored.updatedAt, saidName });
  if (typeof found === 'object') return found.taken;
  const check = saidName && checkOfRuleName({ name: saidName, config });
  const isHere = note !== null && note.login === login && (note.state === 'done' || note.before === null || note.before === login);
  if (found !== 'none' || !hourly || !check || !isHere || Object.values(own).includes(check)) return {};
  await addOwnRuleId(db, { workspaceId, customerId, ruleId: deletedId(check), check });
  return { [deletedId(check)]: check };
}

const beforeOf = (note: LoginNote | null) => (note && note.state !== 'done' ? note.before : null);

const setupLog: RulesLog = {
  info: (message, context) => logger.info(message, context),
  warn: (message, context) => logger.warn(message, context),
};

/** A try of Madison's own began to make rules there, and did not end. Null: a version before that mark. */
const isPartMade = (row: { made: number | null } | null) => row !== null && (row.made === MAKING_RULES || row.made === null);

/**
 * Whether a try finishes a set left part made: in the cloud, and self-hosted only when a person chose the ad account now, or the process of
 * a try ended in the middle (`picked`), because they may use sync-rules there. Only when a try of Madison's own began to make rules there and did not end (`made` is
 * `MAKING_RULES` on a `making` or `failed` row) while some of its rules are stored.
 * Rules that Madison adopted by name, or a set that was made (a person may have deleted a rule since), stay as they are.
 */
const finishesSet = async (db: MadisonDb, config: MadisonConfig, picked = false): Promise<boolean> =>
  (await knowsRules(db, config)) && (await stoppedInSet(db, config, picked));

const knowsRules = async (db: MadisonDb, config: MadisonConfig): Promise<boolean> =>
  Object.keys((await findOwnRuleIds(db, config)) ?? {}).length > 0;

async function stoppedInSet(db: MadisonDb, config: MadisonConfig, picked = false): Promise<boolean> {
  if (!cloudMode() && !picked) return false;
  const row = await findRulesSetup(db, config);
  return row !== null && (row.state === 'making' || row.state === 'failed') && isPartMade(row);
}

/**
 * How long one try holds the ad account. Each write, and the reads between them, hold it this long once more. A try whose process ended
 * lets it go after this time. It is longer than a create call can be on its way: a call to Zernio waits 30 s for its answer, and nobody asks
 * for the same alert again in the 2 minutes after (create-own-rule.ts). A try that is slower than this in one step can lose the ad account:
 * then it stops before the next one.
 */
export const HOLD_MS = 4 * 60 * 1000;
/** A read at Zernio holds the ad account longer when the last time is this long ago: not each read needs a write in the database. */
const HOLD_AGAIN_MS = 60 * 1000;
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

/**
 * One try on an ad account that this run holds: it makes the rules when there are none, stores how it ended, and writes one line. It never
 * throws. `lost`: it stopped before its end, because it holds the ad account no more.
 */
async function runTry({
  db,
  config,
  lease,
  log,
  finish,
  hourly = false,
  repair = 0,
  ...order
}: {
  db: MadisonDb;
  config: MadisonConfig;
  lease: RulesLease;
  log: RulesLog;
  /** After a try of its own that did not end (`finishesSet`): `makeRules` finishes the set. */
  finish: boolean;
  hourly?: boolean;
  /** Which try this is to end a set that an older version left; 0 for any other try. */
  repair?: number;
} & Order &
  Looks): Promise<'ended' | 'lost'> {
  const { platform, customerId } = config;
  const name = `Madison's rules for ${platform} account ${customerId}`;
  let outcome: { made: number } | { problem: string; nextTryAt: Date | null };
  const cloud = cloudMode();
  const nowOf = () => order.clock?.() ?? new Date();
  // One after the other: a try reads two lists of Zernio at once.
  let last: Promise<unknown> = Promise.resolve();
  const holds = () => {
    const next = last.then(() => holdRulesLonger(db, lease, { now: nowOf(), holdMs: HOLD_MS }));
    last = next.catch(() => undefined);
    return next;
  };
  const holdsToRead = async () => lease.until.getTime() - nowOf().getTime() > HOLD_MS - HOLD_AGAIN_MS || holds();
  try {
    const made = await makeRules({
      db,
      config,
      log,
      finish,
      hourly,
      ...order,
      mark: async () => (await holds()) && (await markMakingRules(db, lease)),
      holds,
      holdsToRead,
    });
    outcome = { made };
    log.info(`${name}: made ${made === 0 ? '0 (they were there already)' : made}`, { platform, customerId });
  } catch (error) {
    if (error instanceof LostRow) {
      log.warn(`${name}: stopped: it holds the ad account no more`, { platform, customerId });
      return 'lost';
    }
    const failed = error instanceof RulesNotMade ? error : new RulesNotMade(whyNotMade(error), reasonOf(error), false, error);
    // With a rule of Madison on the ad account, no try does the rest by itself: a new choice does, or `sync-rules --apply`, and the problem says so.
    // The cloud has no sync-rules: there the next try finishes the set.
    const stored = await findOwnRuleIds(db, { workspaceId: config.workspaceId, customerId }).catch(() => null);
    const note = await readLoginNote(db, config).catch(() => null);
    // What a look began, the next try ends, self-hosted too.
    const partMade = !cloud && !isOpen(note) && Object.keys(stored ?? {}).length > 0;
    const isLast = repair >= REPAIR_TRIES;
    const nextTryAt = failed.final || partMade || isLast ? null : nextTryAfter(lease.failures + 1, new Date());
    const byChoice = partMade && (await finishesSet(db, config, true).catch(() => false));
    // The next try, a new choice and the command all look first for a rule that Zernio did not confirm.
    const unconfirmed = failed.cause instanceof UnconfirmedRuleError;
    const rest = byChoice ? [REST_BY_CHOICE] : [REST_BY_HAND];
    const next = [unconfirmed && 'Madison checks this by itself.', nextTryAt && CAN_PASS.includes(failed.problem) && TRIES_AGAIN];
    const words = failed.final ? next : partMade ? rest : isLast ? [REST_BY_CHOICE] : next;
    outcome = { problem: [failed.problem, ...words].filter(Boolean).join(' '), nextTryAt };
    const after = nextTryAt
      ? `next try at ${nextTryAt.toISOString()}`
      : failed.final || isLast
        ? 'no next try: a person must look'
        : 'no next try: some of them are made, and sync-rules does the rest';
    log.warn(`${name}: failed: ${failed.reason}; ${after}`, { platform, customerId });
  }
  // Also after a failure: some can be made, from the settings of now.
  if (cloud) await noteOwnAlerts(db, config);
  if (repair && !('nextTryAt' in outcome && outcome.nextTryAt)) await noteRepairTries(db, config, null).catch(() => undefined);
  // A row that is not written lets the ad account go when the hold ends: the scheduler tries again then.
  await finishRulesSetup(db, lease, outcome).catch((error: unknown) =>
    log.warn(`${name}: how the try ended is not stored`, { platform, customerId, error: textOf(error) }),
  );
  return 'ended';
}

/** The row says `making` and nobody holds it: over already, also by a clock that is a little behind. */
const HELD_BY_NOBODY_MS = -60_000;

/**
 * The cloud: the ad account as the settings are now, for a try that holds it. Null while a save of the settings runs, or when the ad
 * account is gone: then the try lets it go. A save holds the workspace before it looks if a try holds the ad account
 * (check-settings.ts), and a try looks for a save after it took its hold: so one of the two always sees the other, and no alert is made
 * from settings that a save just replaced.
 */
async function settingsOfTry(db: MadisonDb, config: MadisonConfig, lease: RulesLease): Promise<MadisonConfig | null> {
  if (!cloudMode()) return config;
  const { workspaceId, platform, customerId } = config;
  let current: MadisonConfig | undefined;
  try {
    if (!(await isCheckSaveHeld(db, workspaceId))) {
      await readWorkspaceSettingsAgain();
      current = chosenAccounts().find((account) => account.platform === platform && account.customerId === customerId);
    }
  } finally {
    if (!current) await letRulesSetupGo(db, lease, new Date(Date.now() + HELD_BY_NOBODY_MS));
  }
  return current ?? null;
}

/**
 * Takes the ad account for one try of a person's press, and gives the try; null while another one, or a save of the settings, holds it.
 * The try never throws. `picked`: it first takes the rules that are there as Madison's own, which reads all rules of the ad account at Zernio.
 * `usualOn`: the login where the person pressed the button for the usual alerts. A save since then can have brought another one.
 */
export async function takeRulesTry({
  db,
  config,
  picked,
  usualOn,
  log,
  isElsewhere,
}: Pick<Looks, 'isElsewhere'> & {
  db: MadisonDb;
  config: MadisonConfig;
  picked: boolean;
  usualOn: string | null;
  log: RulesLog;
}): Promise<(() => Promise<'ended' | 'lost'>) | null> {
  const { platform, customerId } = config;
  // Read before the claim, which marks the row `making`.
  const stopped = await stoppedInSet(db, config, picked);
  const lease = await claimRulesSetup(db, { ...config, trigger: 'choice', now: new Date(), holdMs: HOLD_MS });
  if (!lease) return null;
  const current = await settingsOfTry(db, config, lease);
  if (!current) return null;
  return async () => {
    if (picked) await adoptRulesAfterChoice({ platform, customerId });
    // The tries count again after a choice.
    if (stopped) await noteRepairTries(db, config, null).catch(() => undefined);
    // Not known counts as yes: with no rule there, the try makes the whole set all the same.
    const finish = stopped && (await knowsRules(db, config).catch(() => true));
    return runTry({ db, config: current, lease, log, finish, picked, usual: usualOn === current.socialAccountId, isElsewhere });
  };
}

/**
 * A person chose this ad account, or gave Madison the right to make rules: Madison makes its rules on it when it has none. The row says so
 * before the answer, so that the page shows at once that the rules are being made. A closed page does not stop them. In the cloud an order
 * on the queue makes them (rules-order.ts); elsewhere, or when the order does not get there, this process does, after the answer. The
 * scheduler tries again when the try fails or its process stops, and takes the row of an order that is lost. Never throws: the choice is
 * saved already. `done` ends with the try of this process, and never fails; null when nothing goes on after the answer, for example
 * because another try holds the ad account. `ordered`: the order also does what follows.
 */
export async function startRulesAfterChoice({
  platform,
  customerId,
  picked = false,
  usual = false,
  isNew = false,
  check = false,
}: {
  platform: MadisonPlatform;
  customerId: string;
} & Order &
  RulesFollowUp): Promise<{ done: Promise<void>; ordered?: true } | null> {
  const adoptOnly = () => (picked ? { done: adoptRulesAfterChoice({ platform, customerId }) } : null);
  try {
    // madison-agentd wrote madison.yaml: this process reads it again to see the account.
    if (picked) refreshAccounts();
    const config = chosenAccounts().find((account) => account.platform === platform && account.customerId === customerId);
    if (!config) throw new Error('the web app does not see the ad account in madison.yaml yet');
    const db = getDb();
    const { workspaceId, socialAccountId } = config;
    const usualOn = usual ? socialAccountId : null;
    if (hasRulesQueue()) {
      const now = new Date();
      // Null while another try holds the ad account: the order waits for its end.
      await claimRulesSetup(db, { ...config, trigger: 'choice', now, holdMs: HELD_BY_NOBODY_MS });
      if (await orderRules({ v: 1, make: 'rules', workspaceId, customerId, at: now.toISOString(), picked, usualOn, isNew, check }))
        return { done: Promise.resolve(), ordered: true };
    }
    const run = await takeRulesTry({ db, config, picked, usualOn, log: setupLog });
    if (run) return { done: run().then(() => undefined) };
    logger.info('[setup] Madison is making the rules of this ad account already', { customerId });
  } catch (error) {
    logger.warn('[setup] Madison did not start to make the rules of the chosen ad account; the scheduler tries again', {
      customerId,
      error: textOf(error),
    });
  }
  return adoptOnly();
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
  isElsewhere,
}: Pick<Looks, 'isElsewhere'> & {
  db: MadisonDb;
  log: RulesLog;
  clock?: () => Date;
  accounts?: readonly MadisonConfig[];
}): Promise<void> {
  for (const config of accounts ?? chosenAccounts()) {
    try {
      // A self-hosted Madison leaves an ad account whose rules it knows, but for a try that was cut: sync-rules does the rest there. In the cloud the claim
      // decides: it takes a try that stopped, or one that failed and waited. Such a try finishes a set left part made
      // (`finishesSet`); with no part-made set it finds the rules there, and the ad account is ready.
      // A look at a login that did not end is ended in both.
      // With its connection removed, no rule can be read or made: the next check that finds the connection ends the stop.
      if (await findStop(db, config)) continue;
      const note = await readLoginNote(db, config);
      // No try began on this login: the one after the choice stopped before it, or another run held the ad account.
      const isUnseen = isOfAnother(note, config);
      if (isUnseen && !(await isChosenNow(db, config))) continue;
      // A question at rest has no next try. One whose try was busy, or stopped, is asked again.
      const looks = isUnseen || isOpen(note) || note?.state === 'asks';
      const own = cloudMode() || looks ? null : await findOwnRuleIds(db, config);
      if (own && Object.keys(own).length > 0) {
        // Only a try whose process ended in the middle goes on. One that failed waits for a person, who may use sync-rules.
        const row = await findRulesSetup(db, config);
        if (row?.state !== 'making' || row.made === null) continue;
      }
      // A look that is open comes from a person's choice, so an own server ends the set too, and so it does after a cut.
      const finish = await finishesSet(db, config, looks || own !== null);
      if (cloudMode() && !isUnseen && (await hasNothingToTry(db, config, finish || looks))) continue;
      const before = await findRulesSetup(db, config);
      // It knew from the start that the alert is not its own.
      if (
        !isUnseen &&
        before?.made === 0 &&
        nameSaidBefore(before.problem) !== null &&
        before.nextTryAt === null &&
        before.state === 'failed'
      )
        continue;
      // The time of this claim, not of the start of the run: a try before it may have taken minutes.
      const lease = await claimRulesSetup(db, {
        ...config,
        trigger: isUnseen ? 'choice' : 'retry',
        now: clock(),
        holdMs: HOLD_MS,
        takesOlderTries: cloudMode(),
        takesProblem: cloudMode() ? SAID_BEFORE : undefined,
      });
      if (!lease) continue;
      const current = await settingsOfTry(db, config, lease);
      if (!current) continue;
      const tried = cloudMode() ? await readRepairTries(db, config) : null;
      // The process of the last one ended before it said so.
      if (tried && tried.tries >= REPAIR_TRIES) {
        await finishRulesSetup(db, lease, { problem: `${NOT_FINISHED} ${REST_BY_CHOICE}`, nextTryAt: null });
        await noteRepairTries(db, config, null);
        continue;
      }
      const repair = tried || isLeftBehind(before) ? (tried?.tries ?? 0) + 1 : 0;
      if (repair) await noteRepairTries(db, config, { tries: repair, name: tried?.name ?? nameSaidBefore(before?.problem) });
      await runTry({ db, config: current, lease, log, finish, hourly: true, repair, isElsewhere, clock });
    } catch (error) {
      if (!isMissingTable(error)) throw error;
      if (!saidNoTable)
        log.warn("Madison's rules are not made: the database is older than this version. Start Madison again to update it.");
      saidNoTable = true;
      return;
    }
  }
}

/** What two checks found. Without a login that was seen before, nobody knows whether it changed or a person deleted them: true for both. */
const NONE_HERE = {
  changed: 'Madison has no alerts on this login yet.',
  unknown: 'This login has no alerts from Madison.',
};

/** The page tells for some days what is not on: the person acts on it at Zernio, and Madison does not hear when. */
const TELLS_MS = 7 * 24 * 3_600_000;

function toldOf({ state: _state, login: _login, at, ...told }: LoginEnd): Pick<RulesStatus, 'told'> {
  const tells = told.elsewhere || Object.values(told).some((names) => Array.isArray(names) && names.length > 0);
  return tells && Date.now() - at.getTime() < TELLS_MS ? { told } : {};
}

/** What the page shows for each chosen ad account. An ad account with no row yet is left out. */
export async function readRulesStatus(): Promise<RulesStatus[]> {
  const db = getDb();
  const rows = await Promise.all(
    chosenAccounts().map(async (config) => {
      const row = await findRulesSetup(db, config);
      const stop = row?.state === 'failed' ? await findStop(db, config) : null;
      // A try after the stop is of a person who connected again.
      const isGone = row !== null && stop !== null && row.updatedAt <= new Date(stop.since);
      return { config, row, isGone, note: await readLoginNote(db, config) };
    }),
  ).catch((error: unknown) => {
    if (isMissingTable(error)) return [];
    throw error;
  });
  return rows.flatMap(({ config, row, isGone, note }): RulesStatus[] => {
    if (!row) return [];
    const account = { platform: config.platform, customerId: config.customerId };
    const problem = isLeftBehind(row) ? `${NOT_FINISHED} ${TRIES_AGAIN}` : row.problem;
    // The hourly check passes it over until the connection is back (`retryMissingRules`).
    if (isGone && (row.nextTryAt || problem?.endsWith(TRIES_AGAIN)))
      return [{ ...account, state: 'failed', nextTryAt: null, problem: NO_CONNECTION }];
    if (isOfAnother(note, config) && row.state !== 'making') return [{ ...account, state: 'failed', nextTryAt: null, problem: NOT_LOOKED }];
    // Not `failed`: no try is asked for, so nothing makes them before the person says so.
    if (row.state === 'ready' && note?.state === 'asks' && note.byCheck)
      return [{ ...account, state: 'ready', nextTryAt: null, problem: NONE_HERE[note.byCheck], asks: { usual: note.login } }];
    return [
      {
        ...account,
        state: row.state,
        // A time that is over says nothing: the next try is in the next hourly check, or after a change of Madison's right.
        nextTryAt: row.state === 'failed' && row.nextTryAt && row.nextTryAt > new Date() ? row.nextTryAt.toISOString() : null,
        problem: row.state === 'failed' ? problem : null,
        ...(row.state === 'failed' && note?.state === 'asks' ? { asks: { usual: note.usual ? note.login : null } } : {}),
        ...(row.state === 'ready' && note?.state === 'done' ? toldOf(note) : {}),
      },
    ];
  });
}
