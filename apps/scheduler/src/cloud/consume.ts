import { isWorkspaceDeleted } from '@madison/core/db/workspace-deleted';
import type { MadisonConfig } from '@madison/core/madison/config';
import { followSpend } from '@madison/core/madison/setup/follow-spend';
import type { IsElsewhere } from '@madison/core/madison/services/lost-alerts';
import { addLeftOutRules } from '@madison/core/madison/setup/left-out-rules';
import { retryMissingRules } from '@madison/core/madison/setup/setup-rules';
import { canNumbersGrow, hasAdNumbers } from '@madison/core/madison/services/ad-numbers';
import { stuckSetup } from '@madison/core/madison/setup/stuck-setup';
import { settleLateRules } from '@madison/core/madison/setup/spike-rule';
import { type SecondCheck, secondCheckStands } from '@madison/core/madison/second-check';
import type { MadisonDb, SweepKind } from '@madison/core/madison/types';
import type { ZernioApi } from '@madison/core/zernio-api/client';
import { sweep, type JobHandOff, type RunLogger, type SchedulerRuntime } from '../run-scheduled';
import type { AccountSweepOutcome } from '../run-sweeps';
import { countEndedSweeps, findSecondCheck, nextSweepPlace } from '@madison/core/madison/repositories/ended-sweeps';
import { dropSweepOrders } from '@madison/core/madison/repositories/sweep-orders';
import { LONGEST_DELAY_MS, ROUND_MS } from './dispatch';
import type { WorkspaceLimiter } from './limits';
import { timed, withMessageClock } from './message-clock';
import { rulesMessageSchema, sweepMessageSchema, type QueueMessage, type RulesMessage, type SweepMessage } from './queue';
import { dueKinds, type WorkspaceSchedules } from './sweep-kinds';

/** The most messages one consumer runs at a time: each holds a database connection, and the database has few. */
const MAX_CONCURRENCY = 5;
/**
 * Deliveries of a message whose sweep could not start, before it is dropped: the waits between them (1, 2, 4, 8, then
 * 15 minutes) add up to an hour, which outlasts a sweep that holds the lock, and the 20 minutes (by default) after which
 * a sweep that died is closed, even when a delivery is cut short and the queue sends the next one sooner. The queue's
 * own `max_retries` must allow this many deliveries (7 retries) and the waits for a cap, which it counts too (30 in all),
 * or the queue drops the message first. A cap's waits also count here: after many, a sweep that cannot start gets fewer tries.
 */
export const MAX_ATTEMPTS = 8;
/** A message older than this is dropped: later hours have swept the account since. */
const STALE_AFTER_MS = 24 * 3_600_000;
const MAX_RETRY_DELAY_SECONDS = 900;
/** The longest delay the platform's queue takes for one retry: 12 hours. A cap that opens later is asked again then. */
const MAX_CAP_DELAY_SECONDS = 12 * 3_600;
/**
 * How long the sweeps of one delivery may read. The platform stops a consumer after 15 minutes, in the middle of what it does:
 * the 3 minutes between are for storing what was read.
 */
export const MESSAGE_MS = 12 * 60_000;
/** Of that time, what the reads that go campaign by campaign leave for the sources after them. */
const LAST_READS_MS = 2 * 60_000;
/**
 * The next sweep of a message starts only with this much time left; else it gets a delivery of its own, with all the time. A daily
 * sweep waits 5 seconds for each campaign, and a new delivery costs one second.
 */
export const NEXT_KIND_MS = 11 * 60_000;
/** From this wait on, the queue is late: the alerts of the workspaces behind it are late too. A message of the round waits as planned (dispatch.ts). */
const LATE_MS = 30 * 60_000;
/** The hourly cron has sent its messages by then; a later one is of a person. */
const ROUND_SENT_MS = 15 * 60_000;
/**
 * An early daily check that waited so long for its turn found a queue with work for all its places: it takes none of them now. A free
 * place takes a message in some seconds. With 3 minutes here, ten new people at once let the next one wait 5 minutes (round.test.ts).
 */
const EARLY_WAIT_MS = 10_000;
/** It comes again after this time, and each ad account a little later than the other: a round of the hourly checks is over by then. */
const EARLY_AGAIN_SECONDS = 20 * 60;
/** Out of the minutes around a check of an alert rule in which its limits do not move (madison/setup/follow-spend.ts). */
const FOLLOW_AGAIN_MS = 20 * 60_000;
const MAX_FOLLOW_ATTEMPTS = 2;

/** The account a message names, with what its sweep needs. */
export interface SweepTarget {
  config: MadisonConfig;
  /** The Zernio client of the account's workspace, with that workspace's key. */
  client: ZernioApi;
  /** When the checks of the workspace are planned. */
  schedules?: WorkspaceSchedules;
}

export interface CloudSweepDeps {
  /** The settings and the logger of the runs. Its `withDb` is not used: every query goes through `workspaceDb`. */
  runtime: SchedulerRuntime;
  /**
   * The database of one workspace, for the message's sweeps and its checks: with row-level security (MADISON_MODE=cloud)
   * every query in it must run with that workspace set. A sweep calls Zernio for minutes between its queries, longer than
   * a login may sit idle in one transaction (60 s), so one `withWorkspace` transaction cannot carry it: each query, or
   * each short group, needs its own.
   */
  workspaceDb(workspaceId: string): SchedulerRuntime['withDb'];
  /**
   * The settings of the account and the Zernio client of its workspace; null when the workspace or the account is gone.
   * The cloud entry builds them from the workspace's row (the per-workspace settings and Zernio client).
   */
  resolve(target: { workspaceId: string; customerId: string }): Promise<SweepTarget | null>;
  limiter: WorkspaceLimiter;
  /**
   * Runs one message's work for its workspace: with its company settings and its Zernio key in core's workspace context
   * (`withMadisonWorkspace`), which the code under a sweep reads. Unset: the work runs as it is.
   */
  inWorkspace?: <T>(workspaceId: string, run: () => Promise<T>) => Promise<T>;
  /** Where a sweep sends the agent jobs it asks for: a Workflow per job in the cloud (jobs.ts). */
  handOff?: JobHandOff;
  /** Whether this alert at Zernio can be of another workspace. Unset: nobody can say, and no alert that lost its id is taken. */
  isElsewhere?: IsElsewhere;
  /** What to do with Madison's late rules (`lateRulesMode`), and whether another workspace has such a rule on the ad account. Unset: nothing. */
  lateRules?: {
    setting: string;
    anotherWorkspaceHas: (rule: { workspaceId: string; customerId: string; checks: readonly string[] }) => Promise<boolean>;
  };
  /**
   * Makes Madison's alerts on the ad account of an order. `held`: another try or a save of the settings has it now. `gone`: the
   * ad account is not in the workspace any more, or its login is. `stopped`: staff stopped the workspace, or all of Madison.
   */
  makeRules?: (order: RulesMessage, logger: RunLogger) => Promise<'done' | 'held' | 'gone' | 'stopped'>;
  /** After an hourly check that ended well: starts the first daily check of a new ad account, once, when it may start now. */
  startFirstDaily?: (
    db: MadisonDb,
    account: { workspaceId: string; customerId: string; now: Date; hasNumbers: () => Promise<boolean> },
  ) => Promise<boolean>;
  now?: () => Date;
}

/** What became of one message: run (or nothing to run), sent back for a later try, or dropped for good. */
export type MessageOutcome = 'done' | 'retry' | 'dropped';

/**
 * The queue's consumer: runs each message of a batch, `concurrency` at a time (1 unless the caller says more, 5 at most),
 * and acks or retries each one itself, so one message that fails never sends the others back.
 *
 * Several calls of the consumer run at the same time (the queue's `max_concurrency`, in the Worker's config), and one process can serve more
 * than one of them. So the work of a message keeps nothing in the process that is of its workspace: its settings and its Zernio key are in
 * core's workspace context, and its database is `workspaceDb` (messages-at-once.test.ts).
 */
export async function consumeSweeps(
  messages: readonly QueueMessage[],
  deps: CloudSweepDeps,
  { concurrency = 1 }: { concurrency?: number } = {},
): Promise<MessageOutcome[]> {
  const limit = Math.min(MAX_CONCURRENCY, Math.max(1, Math.floor(concurrency)));
  const outcomes: MessageOutcome[] = Array.from({ length: messages.length }, (): MessageOutcome => 'dropped');
  let next = 0;
  const worker = async () => {
    while (next < messages.length) {
      const index = next++;
      outcomes[index] = await consumeOne(messages[index], deps);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, messages.length) }, worker));
  return outcomes;
}

/** The page says that an ordered check runs until it ended: a message that is dropped must not leave it so (repositories/sweep-orders.ts). */
const forgetOrders = (body: SweepMessage, deps: CloudSweepDeps, logger: RunLogger): Promise<void> =>
  deps
    .workspaceDb(body.workspaceId)((db) => dropSweepOrders(db, body))
    .catch((error: unknown) =>
      logger.warn('The order of a dropped sweep message was not removed', { workspaceId: body.workspaceId, error: errorText(error) }),
    );

const retryDelaySeconds = (attempts: number): number => Math.min(MAX_RETRY_DELAY_SECONDS, 60 * 2 ** Math.max(0, attempts - 1));

/** From 20 to 40 minutes, always the same for an ad account. */
const earlyAgainSeconds = (customerId: string): number =>
  EARLY_AGAIN_SECONDS + ([...customerId].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 100_003, 7) % EARLY_AGAIN_SECONDS);

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * An order of a person's press. A lost or dropped one costs an hour at most: its row says `making` and nobody holds it, so the next
 * hourly check makes the alerts (`retryMissingRules`).
 */
async function consumeRules(message: QueueMessage, order: RulesMessage, deps: CloudSweepDeps, logger: RunLogger): Promise<MessageOutcome> {
  const { workspaceId, customerId } = order;
  const context = { messageId: message.id, workspaceId, customerId };
  const now = (deps.now?.() ?? new Date()).getTime();
  const drop = (why: string): MessageOutcome => {
    logger.warn(`Order for alerts dropped: ${why}`, { ...context, attempts: message.attempts });
    message.ack();
    return 'dropped';
  };
  if (now - Date.parse(order.at) > STALE_AFTER_MS) return drop('it is too old');
  try {
    if (!deps.makeRules) throw new Error('this consumer makes no alerts');
    const { makeRules } = deps;
    const outcome = await withMessageClock(
      () => timed('rules', () => makeRules(order, logger)),
      (times) => logger.info('Times of an order for alerts, in ms', { ...context, waited: now - Date.parse(order.at), ...times }),
    );
    if (outcome === 'gone') return drop('the ad account or its login is gone');
    if (outcome === 'stopped') return drop('its workspace is stopped');
    if (outcome === 'done') {
      message.ack();
      return 'done';
    }
    logger.info('Order for alerts waits: another try or a save has the ad account', context);
  } catch (error) {
    if (isWorkspaceDeleted(error)) return drop('its workspace is being deleted');
    logger.warn('Order for alerts failed', { ...context, attempts: message.attempts, error: errorText(error) });
  }
  if (message.attempts >= MAX_ATTEMPTS) return drop('it could not start');
  // The waits add up to an hour: a try that stopped with its process lets the ad account go after some minutes.
  message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
  return 'retry';
}

async function consumeOne(message: QueueMessage, deps: CloudSweepDeps): Promise<MessageOutcome> {
  const logger = deps.runtime.createLogger();
  try {
    const order = rulesMessageSchema.safeParse(message.body);
    if (order.success) return await consumeRules(message, order.data, deps, logger);
    const parsed = sweepMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      logger.error('Sweep message dropped: its body is wrong', { messageId: message.id, error: parsed.error.message });
      message.ack();
      return 'dropped';
    }
    const body: SweepMessage = parsed.data;
    const context = { messageId: message.id, workspaceId: body.workspaceId, customerId: body.customerId, hour: body.hour };
    // The first delivery only: a later one waited because it was told to.
    const sentAt = message.attempts === 1 && message.timestamp ? message.timestamp.getTime() : null;
    const longest = body.kinds.includes('hourly') ? ROUND_MS : LONGEST_DELAY_MS;
    const planned = sentAt !== null && sentAt - Date.parse(body.hour) < ROUND_SENT_MS ? longest : 0;
    const waited = sentAt === null ? 0 : (deps.now?.() ?? new Date()).getTime() - sentAt;
    if (waited - planned >= LATE_MS)
      logger.warn('The sweep queue is late: this message waited for its turn', { ...context, waitedMinutes: Math.floor(waited / 60_000) });
    // The delivery that let the others go first was no try: each early message has one delivery more.
    const tries = body.early ? message.attempts - 1 : message.attempts;
    if (body.early && message.attempts === 1 && waited > EARLY_WAIT_MS) {
      const delaySeconds = earlyAgainSeconds(body.customerId);
      logger.info('Early daily check waits: the queue is busy', { ...context, waitedSeconds: Math.floor(waited / 1000), delaySeconds });
      message.retry({ delaySeconds });
      return 'retry';
    }
    try {
      const run = () => runMessage(body, deps, logger, { id: message.id, attempts: message.attempts, tries });
      const started = await withMessageClock(
        () => (deps.inWorkspace ? deps.inWorkspace(body.workspaceId, run) : run()),
        (times) => logger.info('Times of a sweep message, in ms', { kinds: body.kinds.join(' '), ...times }),
      );
      if (typeof started === 'object') {
        // A cap that opens at a known time, or alerts that can move later: the message waits in the queue until then. Not a failure to start.
        const seconds = Math.ceil((started.retryAt.getTime() - (deps.now ?? (() => new Date()))().getTime()) / 1000);
        message.retry({ delaySeconds: Math.min(MAX_CAP_DELAY_SECONDS, Math.max(60, seconds)) });
        return 'retry';
      }
      // Not counted against MAX_ATTEMPTS: each such delivery ended at least one of the message's kinds.
      if (started === 'kinds-left') {
        message.retry({ delaySeconds: 1 });
        return 'retry';
      }
      if (started !== 'not-started') {
        if (started === 'dropped') await forgetOrders(body, deps, logger);
        message.ack();
        return started === 'dropped' ? 'dropped' : 'done';
      }
    } catch (error) {
      if (isWorkspaceDeleted(error)) {
        logger.info('Sweep message dropped: its workspace is being deleted', context);
        message.ack();
        return 'dropped';
      }
      logger.warn('Sweep message failed', { ...context, attempts: message.attempts, error: errorText(error) });
    }
    if (tries >= MAX_ATTEMPTS) {
      logger.error('Sweep message dropped: its sweep could not start', { ...context, attempts: message.attempts });
      await forgetOrders(body, deps, logger);
      message.ack();
      return 'dropped';
    }
    message.retry({ delaySeconds: retryDelaySeconds(tries) });
    return 'retry';
  } finally {
    deps.runtime.waitUntil(logger.flush());
  }
}

/**
 * Runs the message's sweeps. `not-started`: a sweep could not start (its database, say), or another sweep of the kind
 * holds the lock (it may have died: it is closed after 20 minutes by default), so the message comes again. `{ retryAt }`:
 * a cap of the workspace holds it until then, or a kind has no place yet, or some alerts can follow the usual spend a little later; its
 * sweeps that ran do not run again.
 * `kinds-left`: a sweep took most of the time, and the kinds after it get the next delivery. Each delivery ends at least one kind.
 */
async function runMessage(
  body: SweepMessage,
  deps: CloudSweepDeps,
  logger: RunLogger,
  { id: messageId, attempts, tries }: Pick<QueueMessage, 'id' | 'attempts'> & { tries: number },
): Promise<'done' | 'dropped' | 'not-started' | 'kinds-left' | { retryAt: Date }> {
  const now = deps.now ?? (() => new Date());
  const { workspaceId, customerId } = body;
  const hour = new Date(body.hour);
  const since = body.after ? new Date(body.after) : hour;
  const context = { workspaceId, customerId, hour: body.hour };
  if (now().getTime() - hour.getTime() > STALE_AFTER_MS) {
    logger.warn('Sweep message dropped: it is too old', context);
    return 'dropped';
  }
  const target = await timed('start', () => deps.resolve({ workspaceId, customerId }));
  if (!target || !target.config.enabled) {
    logger.info('Sweep message dropped: the workspace or the ad account is gone or off', context);
    return 'dropped';
  }
  if (target.config.workspaceId !== workspaceId || target.config.customerId !== customerId)
    throw new Error(`resolve gave the account ${target.config.workspaceId}/${target.config.customerId} for ${workspaceId}/${customerId}`);
  // The message's runtime: its sweeps and its own checks read and write only its workspace.
  const runtime: SchedulerRuntime = { ...deps.runtime, withDb: deps.workspaceDb(workspaceId) };
  let counted = false;
  // The first kind that waits for the next delivery.
  let left: SweepKind | undefined;
  // The kinds with no place yet (ended-sweeps.ts), and when they get one.
  const waiting = new Map<SweepKind, Date>();
  let daily: AccountSweepOutcome | undefined;
  let hourlyNumbers = false;
  let goodHourly = false;
  /** The connection of the ad account was removed in Zernio: no alert of it can be looked at or changed. */
  let stopped = false;
  /** The message is the second try of the daily check of the hour `after`, and its day is not over. */
  const secondTry = async (after: string): Promise<SecondCheck | null> => {
    const note = await timed('start', () => runtime.withDb((db) => findSecondCheck(db, { workspaceId, customerId, kind: 'daily', since })));
    if (note?.of !== after) return null;
    return secondCheckStands(note, { now: now(), timeZone: target.config.timeZone }) ? note : null;
  };
  /** The daily check that the schedule has in this hour. One that a person starts in another hour has the same message. An early one has no second try. */
  const planned = !body.after && !body.early && target.schedules !== undefined && dueKinds(target.schedules, hour).includes('daily');
  const startedAt = now().getTime();
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), MESSAGE_MS);
  try {
    for (const kind of body.kinds) {
      // A second delivery of the message, or a retry after some of its kinds ran: a sweep of the kind ended this hour.
      const ran = await timed('start', () => runtime.withDb((db) => countEndedSweeps(db, { workspaceId, customerId, kind, since })));
      const second = ran === 1 && kind === 'daily' && body.after ? await secondTry(body.after) : null;
      if (ran > 0 && !second) {
        logger.info('Sweep already ran this hour', { ...context, kind });
        continue;
      }
      const opens = await timed('start', () => runtime.withDb((db) => nextSweepPlace(db, { workspaceId, customerId, kind, now: now() })));
      if (opens) {
        logger.warn('Sweep waits: this kind ran often on the ad account in the last hours', {
          ...context,
          kind,
          retryAt: opens.toISOString(),
        });
        waiting.set(kind, opens);
        continue;
      }
      if (counted && now().getTime() - startedAt > MESSAGE_MS - NEXT_KIND_MS) {
        logger.info('Sweep waits for the next delivery: the one before it took most of the time', { ...context, kind });
        left = kind;
        break;
      }
      // The caps, once, just before the first sweep that runs: the workspace's run of this hour (limits.ts).
      if (!counted) {
        const answer = await timed('start', () => deps.limiter.startSweep({ workspaceId, hour }));
        if (!answer.allowed) {
          logger.info('Sweep held back by a cap of the workspace', {
            ...context,
            reason: answer.reason,
            retryAt: answer.retryAt?.toISOString(),
          });
          return answer.retryAt ? { retryAt: answer.retryAt } : 'dropped';
        }
        counted = true;
      }
      const [outcome] = await sweep({
        runtime,
        client: target.client,
        kind,
        trigger: 'cron',
        now: now(),
        accounts: [target.config],
        handOff: deps.handOff,
        stop: stop.signal,
        slowReadsEnd: new Date(startedAt + MESSAGE_MS - LAST_READS_MS),
        turn: { messageId, again: attempts > 1, since, ...(second ? { second } : { planned }) },
      });
      // A failed sweep with no row never started: its lock or its database failed. A sweep that ran and failed is on record.
      if (outcome?.status === 'failed' && outcome.sweepId === null) return 'not-started';
      if (outcome?.gaveUp) {
        logger.error('Sweep message dropped: its process ended in each run', { ...context, kind, attempts });
        return 'dropped';
      }
      // Another message ran the kind since the look above.
      if (outcome?.ended) {
        logger.info('Sweep already ran this hour', { ...context, kind });
        continue;
      }
      // Another sweep runs on the account, or a later delivery of this message has the row now: the message comes again, and the kind
      // runs then unless it ended this hour.
      if (outcome?.status === 'skipped') {
        logger.info('Sweep waits: another one runs on its ad account', { ...context, kind });
        return 'not-started';
      }
      if (second) logger.info('Second try of a daily check', { ...context, reason: second.why, result: outcome?.status });
      if (kind === 'daily' && outcome?.sweepId) daily = outcome;
      if (outcome?.hourlyNumbers) hourlyNumbers = true;
      if (kind === 'hourly') goodHourly = outcome?.status === 'ok' || outcome?.status === 'checks-not-set-up';
      stopped = outcome?.status === 'stopped';
    }
  } finally {
    clearTimeout(timer);
  }
  // Madison's own rules on the account, when the try after its choice failed or was cut short: the hourly try that a self-hosted
  // scheduler runs as its own job (node.ts `rules`). Without them the account gets no rule suggestions. After the
  // sweeps of a message, so that a slow try never holds up the alerts; a failure is one line. Out of time, the next message tries.
  if (counted && !stopped && !stop.signal.aborted)
    await timed('rules', () =>
      runtime.withDb(async (db) => {
        const { config } = target;
        // It only tells: a look that fails never holds up the try.
        const look = () => stuckSetup(db, { config, now: now() }).catch(() => null);
        // Before the try, which takes the ad account again. Both lines only count: they name no workspace and no ad account.
        const before = await look();
        if (before?.how === 'stopped') logger.warn('A set-up of the rules stopped before its end', { failures: before.failures });
        await retryMissingRules({ db, log: logger, clock: now, accounts: [config], isElsewhere: deps.isElsewhere });
        // Once a day, with the daily check: its second try the same day says nothing more.
        const after = body.kinds.includes('daily') && !body.after ? await look() : null;
        if (after?.how === 'waits') logger.warn('A set-up of the rules failed and waits for a person', { failures: after.failures });
      }),
    ).catch((error: unknown) => logger.warn("Madison's own rules were not tried again", { ...context, error: errorText(error) }));
  const { lateRules } = deps;
  // The daily check has a message of its own: the late rules go with the hourly one, once an hour.
  if (counted && !stopped && lateRules && body.kinds.includes('hourly') && !stop.signal.aborted)
    await timed('rules', () =>
      runtime.withDb((db) =>
        settleLateRules({
          db,
          config: target.config,
          log: logger,
          clock: now,
          setting: lateRules.setting,
          isElsewhere: deps.isElsewhere,
          hasOther: (checks) => lateRules.anotherWorkspaceHas({ workspaceId, customerId, checks }),
        }),
      ),
    ).catch((error: unknown) => logger.warn('The late rules of Madison were not settled', { ...context, error: errorText(error) }));
  if (hourlyNumbers && !stop.signal.aborted)
    await timed('rules', () =>
      runtime.withDb((db) => addLeftOutRules({ db, config: target.config, log: logger, clock: now, isElsewhere: deps.isElsewhere })),
    ).catch((error: unknown) => logger.warn("Madison's hourly rules were not added", { ...context, error: errorText(error) }));
  const { startFirstDaily } = deps;
  const hasNumbers = () => hasAdNumbers({ client: target.client, config: target.config, now: now() });
  // The first good check of a new ad account: its first daily one, and so its first report, does not wait for the next day.
  if (goodHourly && startFirstDaily)
    await timed('start', () => runtime.withDb((db) => startFirstDaily(db, { workspaceId, customerId, now: now(), hasNumbers }))).then(
      (started) => started && logger.info('The first daily check of the ad account starts now', context),
      (error: unknown) =>
        logger.warn('The first daily check did not start: the next hourly check asks again', { ...context, error: errorText(error) }),
    );
  // After the daily sweep, which read the spend: the usual daily spend, and the money limits of Madison's alerts that follow it.
  // Not before that sweep. With another kind left, the next delivery asks again for the alerts that could not move now.
  if (body.kinds.includes('daily') && !stopped && left !== 'daily' && !waiting.has('daily')) {
    const { platform } = target.config;
    // From a part of the ad account it would be too small, and Madison changes it once a week at most.
    const measuredIn = async (db: MadisonDb) =>
      daily?.usualSpend === undefined || (await canNumbersGrow(db, { workspaceId, customerId, platform, now: now() }))
        ? null
        : daily.usualSpend;
    const waitUntil = new Date(startedAt + MESSAGE_MS);
    const followed = await timed('rules', () =>
      runtime.withDb(async (db) => followSpend({ db, customerId, measured: await measuredIn(db), now: now(), waitUntil })),
    ).catch((error: unknown) => logger.warn('The usual daily spend was not followed', { ...context, error: errorText(error) }));
    // An alert rule keeps its minute of the hour, so the same time tomorrow would not be better.
    // Each kind after the first can have taken a delivery of its own before.
    if (followed?.again && !left && waiting.size === 0 && tries <= MAX_FOLLOW_ATTEMPTS + body.kinds.length - 1)
      return { retryAt: new Date(now().getTime() + FOLLOW_AGAIN_MS) };
  }
  if (left) return 'kinds-left';
  const [opens] = [...waiting.values()].sort((a, b) => a.getTime() - b.getTime());
  return opens ? { retryAt: opens } : 'done';
}
