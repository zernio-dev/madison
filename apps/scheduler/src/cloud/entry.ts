import { redactLogFields } from '@madison/core/api/redact-log-fields';
import { redactUrlSecrets } from '@madison/errors/redact';
import { logger as jsonLogger } from '@madison/core/logger';
import { cloudMode } from '@madison/core/madison/install-mode';
import { isWorkspaceDeleted } from '@madison/core/db/workspace-deleted';
import { ApiError } from '@madison/core/api/errors';
import { withRequestWorkspace, withWorkspace } from '@madison/core/db/client';
import { withRequestDatabase } from '@madison/core/db/request-database';
import { getStaffDb, PgAuditLog, PgSpendLedger } from '@madison/core/limits/pg';
import { readCaps } from '@madison/core/limits/policy';
import type { WorkspaceLimitRpc } from '@madison/core/limits/workspace-rpc';
import { MAX_WORDS_FILE_BYTES } from '@madison/core/madison/brain/search-words';
import { BrainPathError } from '@madison/core/madison/brain/store/paths';
import { R2BrainStore, type R2BucketLike } from '@madison/core/madison/brain/store/r2';
import { anotherWorkspaceHasRule } from '@madison/core/madison/repositories/own-rules.repository';
import { applyAgentJobOutcome } from '@madison/core/madison/services/apply-agent-job-result';
import { isAlertElsewhere } from '@madison/core/madison/services/lost-alerts';
import type { MadisonDb } from '@madison/core/madison/types';
import type { WorkspaceChatRpc } from '@madison/core/madison/workspace-chat-rpc';
import type { WorkspaceJobRpc } from '@madison/core/madison/workspace-job-rpc';
import { sealKeys } from '@madison/core/madison/secrets/seal';
import { queueFirstDaily, setCloudSweepQueue } from '@madison/core/madison/services/sweep-queue';
import { readModelState } from '@madison/core/madison/setup/model-state';
import { runRulesOrder } from '@madison/core/madison/setup/rules-order';
import { requireActiveWorkspace } from '@madison/core/madison/workspace-active';
import { workspaceContext } from '@madison/core/madison/workspace-context';
import { runInWorkspaceContext } from '@madison/core/madison/workspace-context-store';
import { madisonWorkspace, withMadisonWorkspace } from '@madison/core/madison/workspaces';
import type { ZernioApi } from '@madison/core/zernio-api/client';
import { type RunLogger, type SchedulerRuntime, sourcesClient } from '../run-scheduled';
import type { ReadBrainFile } from '../run-sweep';
import { readAdChangeEnds } from './ad-change-ends';
import { startAskedJobs, type AskedJobStarter } from './asked-jobs';
import type { QueueBinding } from './bindings';
import type { CloudSweepDeps, SweepTarget } from './consume';
import { logDatabaseTrip, type TripRun } from './database-trip';
import { dispatchSweeps } from './dispatch';
import { prepareJobPrompt, readJobInput } from './job-prompt';
import { mayRunAgain } from './second-run';
import { hourlyKillSwitch } from './kill-switch';
import { closeJobRow, workflowJobHandOff, type JobPorts } from './jobs';
import type { LimitAnswer, WorkspaceLimiter } from './limits';
import { timed } from './message-clock';
import { allWorkspaceIds, removeOldUploads } from './old-uploads';
import { poolPurge, PURGE_HOUR, purgeDeleted, purgesDeletedChats, purgesPastFailedChats } from './purge-deleted';
import { poolQuietLogins, QUIET_LOGINS_HOUR, renewQuietLogins } from './quiet-logins';
import { bindingSweepQueue } from './bindings';
import { runCloudRoutines } from './routines';
import { poolWorkspaceReads, readCloudWorkspaces } from './workspaces';
import { workspaceStatementDb, workspaceTransactions } from './workspace-db';

/** The bindings, vars and secret of the scheduler's Worker (wrangler.jsonc). */
export interface SchedulerBindings {
  /** Hyperdrive in front of the Postgres database, for the login madison_scheduler. */
  HYPERDRIVE: { connectionString: string };
  /** Hyperdrive for the staff login madison_staff (as the app's): the hourly kill switch reads the spend of all workspaces, and `lateRules` and `isElsewhere` one yes or no across them. */
  HYPERDRIVE_STAFF?: { connectionString: string };
  /** The queue of the sweeps (producer and consumer). */
  SWEEPS: QueueBinding;
  /**
   * The Workspace Durable Object of each workspace (the Worker madison-workspace), with the RPCs that its class
   * implements. Their answers come from another Worker, so `limitAnswerOf` checks them.
   */
  WORKSPACE: {
    getByName(
      name: string,
    ): WorkspaceLimitRpc &
      WorkspaceJobRpc &
      Pick<
        WorkspaceChatRpc,
        'brainRun' | 'chatRuntime' | 'sendMessage' | 'purgeChat' | 'savedHomes' | 'deleteOldHomes' | 'adChangeResults'
      >;
  };
  /** The Workflow of the agent jobs (AgentJobWorkflow, worker/index.ts): one instance per job. */
  JOBS: AskedJobStarter;
  /** The brain bucket (prefix ws/<id>/brain/): the job's prompt names the brain's files it finds there. */
  BRAIN: R2BucketLike;
  MADISON_MODE?: string;
  /** Only `on` lets the daily run purge what people deleted more than 30 days ago; else it only counts (purge-deleted.ts). */
  PURGE_DELETED_CHATS?: string;
  /** Only `on` lets that run go on to the chats after the ones that failed; else it only counts them. */
  PURGE_PAST_FAILED_CHATS?: string;
  /** What to do with Madison's late rules, and on which ad accounts (setup/spike-rule.ts). A Worker secret, as it names ad accounts. Not set: nothing. */
  LATE_RULES?: string;
  ZERNIO_URL?: string;
  /** A Worker secret of the workflow cloud-stop: no rule is made while it says so (core's limits/service-stop.ts). A check asks the workspace's object, an order for alerts does not. */
  MADISON_SERVICE_STOPPED?: string;
  /**
   * A Worker secret: opens each workspace's sealed Zernio key (madison/secrets/seal.ts). The scheduler passes it only to
   * `inWorkspaceContext`, and to the read of the workspace's choice of a model (setup/model-state.ts); the platform may also put it in `process.env` (nodejs_compat), as for the web app.
   */
  MADISON_SECRET_KEY?: string;
  /** Worker secrets: Madison's client at Zernio, which renews the token of a workspace's Zernio login. Not set: none has one. */
  ZERNIO_LOGIN_CLIENT_ID?: string;
  ZERNIO_LOGIN_CLIENT_SECRET?: string;
  /** Worker secrets during a key rotation: older keys, which open what they sealed (docs/user/backup.md). */
  [older: `MADISON_SECRET_KEY_V${number}`]: string | undefined;
}

/**
 * The secrets that open the workspaces' Zernio keys: `MADISON_SECRET_KEY`, and the older keys of a rotation
 * (`MADISON_SECRET_KEY_V<n>`) when they are set, read by core's `sealKeys`. The current key is checked: missing or not 64
 * hex characters, it throws (naming the setting, never its value), so the cron's run and the queue's call fail where they
 * show. An older key of the wrong form is set aside by name (`malformed`), as core does. A key of the right form that did
 * not seal a workspace's key opens nothing there: that sweep is skipped with a warning (`resolveInContext`). With them goes the
 * client that renews a Zernio login's token.
 */
function secretKeysOf(bindings: SchedulerBindings): {
  keys: Record<string, string | undefined>;
  /** Only what opens a sealed row: for the choice of a model. */
  sealing: Record<string, string>;
  malformed: readonly string[];
} {
  const named: Record<string, string> = {};
  for (const [name, value] of Object.entries(bindings))
    if (name.startsWith('MADISON_SECRET_KEY') && typeof value === 'string') named[name] = value;
  const checked = sealKeys(named);
  if (!checked) throw new Error('The scheduler Worker needs the secret MADISON_SECRET_KEY');
  const names = [checked.current.name, ...checked.older.map((key) => key.name)];
  const { ZERNIO_LOGIN_CLIENT_ID, ZERNIO_LOGIN_CLIENT_SECRET } = bindings;
  const opening = Object.fromEntries(names.map((name) => [name, named[name] ?? '']));
  return { keys: { ...opening, ZERNIO_LOGIN_CLIENT_ID, ZERNIO_LOGIN_CLIENT_SECRET }, sealing: opening, malformed: checked.malformed };
}

/** The settings the core code reads: the Worker's vars, never its bindings or its secret. */
export function settingsOf(bindings: SchedulerBindings): Record<string, string | undefined> {
  const settings = { MADISON_MODE: bindings.MADISON_MODE, ZERNIO_URL: bindings.ZERNIO_URL };
  if (!cloudMode(settings)) throw new Error('The scheduler Worker needs MADISON_MODE=cloud in its vars');
  return settings;
}

/** JSON lines on the console, with credentials masked: the Worker's logs. */
function workerLogger(): RunLogger {
  const write =
    (level: 'info' | 'warn' | 'error') =>
    (message: string, context: Record<string, unknown> = {}) => {
      const fields = Object.entries(context)
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => [key, value instanceof Error ? (value.stack ?? value.message) : value]);
      jsonLogger[level](redactUrlSecrets(message), redactLogFields(Object.fromEntries(fields)) as Record<string, unknown>);
    };
  return { info: write('info'), warn: write('warn'), error: write('error'), flush: async () => undefined };
}

/**
 * The Durable Object's answer, checked, as the consumer reads it: allowed, or refused with a time to wait for or none
 * (the message is dropped). An answer of another shape throws, so the consumer retries the message and runs no sweep.
 */
export function limitAnswerOf(answer: unknown): LimitAnswer {
  const value = answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
  if (value.allowed === true) return { allowed: true };
  if (value.allowed !== false || typeof value.reason !== 'string')
    throw new Error('The workspace object answered the limiter in another shape');
  const retryAt = value.retryAt instanceof Date || typeof value.retryAt === 'string' ? new Date(value.retryAt) : undefined;
  return { allowed: false, reason: value.reason, ...(retryAt && !Number.isNaN(retryAt.getTime()) ? { retryAt } : {}) };
}

/** The caps of each workspace, asked of its own Durable Object, which counts them. */
export function durableObjectLimiter(bindings: Pick<SchedulerBindings, 'WORKSPACE'>): WorkspaceLimiter {
  return {
    check: async ({ workspaceId, action, now }) =>
      limitAnswerOf(await bindings.WORKSPACE.getByName(workspaceId).check({ workspaceId, action, now })),
    startSweep: async ({ workspaceId, hour }) =>
      limitAnswerOf(await bindings.WORKSPACE.getByName(workspaceId).startSweep({ workspaceId, hour })),
  };
}

/**
 * Runs `run` in the workspace's context: its company settings and its Zernio token or key, read in one short transaction of that
 * workspace (`withMadisonWorkspace`), stay in core's workspace context for the whole of `run`, which may take minutes.
 * `secretKeys` open the stored login or key, and renew the login's token; the scheduler gives them to that read only, never to
 * the runtime's settings or a log.
 */
export function inWorkspaceContext(settings: Record<string, string | undefined>, secretKeys: Record<string, string | undefined>) {
  const readSettings = { ...settings, ...secretKeys };
  return async <T>(workspaceId: string, run: () => Promise<T>): Promise<T> => {
    const context = await timed('settings', () =>
      withMadisonWorkspace(
        workspaceId,
        async () => {
          const current = workspaceContext();
          if (!current) throw new Error(`No workspace context for ${workspaceId}`);
          return current;
        },
        readSettings,
        { renewal: (renew) => timed('login', renew) },
      ),
    );
    return runInWorkspaceContext(context, run);
  };
}

/**
 * The account a message names, with the Zernio client of its workspace; null when the workspace has no such account
 * or no Zernio login or key that works. An error while the login gives no token for now. Runs in the workspace's context (`inWorkspaceContext`).
 * Several messages run at the same time, also of other workspaces, so it changes nothing that the process shares.
 */
export function resolveInContext(settings: Record<string, string | undefined>, logger: Pick<RunLogger, 'warn'> = workerLogger()) {
  return async ({ workspaceId, customerId }: { workspaceId: string; customerId: string }): Promise<SweepTarget | null> => {
    const context = workspaceContext();
    if (!context || context.workspaceId !== workspaceId) throw new Error(`resolve runs outside the context of ${workspaceId}`);
    const config = madisonWorkspace(workspaceId).accounts.find((account) => account.customerId === customerId);
    if (!config) return null;
    // The login is there, and Zernio gave no token now: the message comes again, as after any other failure to start.
    if (!context.zernioKey && context.zernioLogin === 'unavailable')
      throw new Error('The Zernio login of the workspace gives no token now');
    if (!context.zernioKey) {
      logger.warn('Sweep skipped: the workspace has no Zernio login or key that works', {
        workspaceId,
        customerId,
        zernioLogin: context.zernioLogin ?? 'none',
      });
      return null;
    }
    const client = sourcesClient({ ZERNIO_STAFF_API_KEY: context.zernioKey, ZERNIO_URL: settings.ZERNIO_URL });
    return { config, client: timedClient(client), schedules: context.company.schedules };
  };
}

/** The client, with its calls in the times of the message (message-clock.ts). */
const timedClient = (client: ZernioApi): ZernioApi => ({
  request: (request) => timed('zernio', () => client.request(request)),
  get: (path, query, schema) => timed('zernio', () => client.get(path, query, schema)),
  post: (path, body, schema) => timed('zernio', () => client.post(path, body, schema)),
});

/** The database of the workspace, with its transactions in the times of the message. */
function messageDb(workspaceId: string, settings: Record<string, string | undefined>) {
  const inWorkspace = workspaceTransactions(workspaceId, settings);
  return workspaceStatementDb((run) => timed('database', () => inWorkspace(run)));
}

/**
 * Makes the alerts of an order, in its workspace: with its settings of now, its Zernio login, and a `getDb()` that reads and writes only
 * its rows (`withRequestWorkspace`), as in the request of the press.
 */
function makeRulesOf(
  settings: Record<string, string | undefined>,
  inWorkspace: ReturnType<typeof inWorkspaceContext>,
  isElsewhere: CloudSweepDeps['isElsewhere'],
): NonNullable<CloudSweepDeps['makeRules']> {
  return (order, logger) =>
    inWorkspace(order.workspaceId, () =>
      withRequestWorkspace(
        order.workspaceId,
        async () => {
          try {
            await requireActiveWorkspace(settings);
          } catch (error) {
            // A status that could not be read is another error: the order comes again.
            if (error instanceof ApiError && error.status === 403) return 'stopped';
            throw error;
          }
          const target = await resolveInContext(settings, logger)(order);
          return target?.config.enabled ? runRulesOrder({ order, config: target.config, log: logger, isElsewhere }) : 'gone';
        },
        settings,
      ),
    );
}

/** The consumer's dependencies in the Worker. Each message runs in its workspace, with a database of that workspace. */
export function cloudSweepDeps(bindings: SchedulerBindings, waitUntil: (work: Promise<unknown>) => void): CloudSweepDeps {
  const settings = settingsOf(bindings);
  // Without it no workspace's Zernio key opens, and every message would be dropped without a word.
  const { keys: secretKeys, sealing } = secretKeysOf(bindings);
  const runtime: SchedulerRuntime = {
    // Shadow mode off: a sweep's job request goes to the jobs' Workflow (`handOff`), never to madison-agentd, which the
    // cloud has none of (no MADISON_AGENT_URL). Routines have a cron of their own (runRoutineCron).
    env: { ZERNIO_STAFF_API_KEY: '', ZERNIO_URL: settings.ZERNIO_URL, MADISON_SHADOW: 'off' },
    withDb: () => Promise.reject(new Error('The cloud sweeps use the database of their workspace (workspaceDb)')),
    readBrainFile: wordsFileReader(bindings.BRAIN),
    createLogger: workerLogger,
    waitUntil,
  };
  const inWorkspace = inWorkspaceContext(settings, secretKeys);
  // For the one check that reads new alerts (setup/rules-order.ts), and the first daily check of a new ad account.
  setCloudSweepQueue(async (orders) => {
    await bindings.SWEEPS.sendBatch(orders.map((body) => ({ body, contentType: 'json' as const })));
  });
  const stoppable = { ...settings, MADISON_SERVICE_STOPPED: bindings.MADISON_SERVICE_STOPPED };
  // A workspace's own login sees no row of another one, and would always say no.
  const asStaff = <T>(ask: (staff: MadisonDb) => Promise<T>) =>
    withRequestDatabase(
      bindings.HYPERDRIVE.connectionString,
      async () => ask(await getStaffDb()),
      bindings.HYPERDRIVE_STAFF?.connectionString,
    );
  const isElsewhere: CloudSweepDeps['isElsewhere'] =
    bindings.HYPERDRIVE_STAFF && ((alert) => asStaff((staff) => isAlertElsewhere(staff, alert)));
  return {
    runtime,
    workspaceDb: (workspaceId) => messageDb(workspaceId, settings),
    // The read of the settings opened the message's connection.
    inWorkspace: (workspaceId, run) =>
      inWorkspace(workspaceId, async () => {
        await logDatabaseTrip('check', workerLogger());
        return run();
      }),
    makeRules: makeRulesOf(stoppable, inWorkspace, isElsewhere),
    isElsewhere,
    startFirstDaily: (db, account) => queueFirstDaily(db, { ...account, settings: { ...stoppable, ...sealing } }),
    resolve: resolveInContext(settings),
    limiter: durableObjectLimiter(bindings),
    handOff: workflowJobHandOff({ workflow: bindings.JOBS, settings: { ...settings, ...sealing } }),
    ...(bindings.LATE_RULES && {
      lateRules: {
        setting: bindings.LATE_RULES,
        // Asked only for an ad account that has such a rule.
        anotherWorkspaceHas: (rule) => asStaff((staff) => anotherWorkspaceHasRule(staff, rule)),
      },
    }),
  };
}

const MAX_PROMPT_FILE_BYTES = 256 * 1024;

/**
 * The start of a brain file of the workspace as text, by its path from the brain's root; null when it is not there or is no path. A
 * prompt names the files that are there, so a very large one is not read whole.
 */
export function brainFileReader(bucket: R2BucketLike, workspaceId: string): (path: string) => Promise<string | null> {
  const store = new R2BrainStore({ bucket, workspaceId });
  return async (path) => {
    let data: Uint8Array | null;
    try {
      data = await store.getStart(path, MAX_PROMPT_FILE_BYTES);
    } catch (error) {
      // A path the store refuses is a file the brain cannot hold: the prompt goes on without it, as with a missing one.
      if (error instanceof BrainPathError) return null;
      throw error;
    }
    return data ? new TextDecoder().decode(data) : null;
  };
}

/** The brain files with the search words. One that is too big for a list of a person is an error, and then the check runs without words. */
const wordsFileReader =
  (bucket: R2BucketLike): ReadBrainFile =>
  async (workspaceId, path) => {
    const data = await new R2BrainStore({ bucket, workspaceId }).getAtMost(path, MAX_WORDS_FILE_BYTES);
    if (data === 'too-big') throw new Error(`${path} is too big`);
    return data ? new TextDecoder().decode(data) : null;
  };

/**
 * The jobs' Workflow's dependencies in the Worker. Every database read and write runs in the job's workspace
 * (`withMadisonWorkspace`, without the secret keys: a job's input and result need no Zernio key), each in a database of
 * its own call (`withDatabase`, as each step may run in another call of the Worker).
 */
export function cloudJobPorts(bindings: SchedulerBindings, withDatabase: <T>(run: () => Promise<T>) => Promise<T>): JobPorts {
  const settings = settingsOf(bindings);
  const logger = workerLogger();
  const inWorkspace = <T>(workspaceId: string, run: (db: MadisonDb) => Promise<T>): Promise<T> =>
    withDatabase(() => withMadisonWorkspace(workspaceId, (db) => run(db), settings));
  /**
   * A job whose workspace is deleted meanwhile ends: `gone` stands for its step, which the platform would else run again and
   * then report as failed. Its row goes with the workspace.
   */
  const orGone = <T>(work: Promise<T>, gone: T): Promise<T> =>
    work.catch((error: unknown) => {
      if (!isWorkspaceDeleted(error)) throw error;
      return gone;
    });
  const close = closeJobRow(inWorkspace, (line) => logger.error(line));
  return {
    limiter: durableObjectLimiter(bindings),
    runner: {
      runJob: (workspaceId, ...call) => bindings.WORKSPACE.getByName(workspaceId).runJob(workspaceId, ...call),
    },
    // The input is read in the workspace; the brain's files after its transaction has ended.
    prepare: (job) =>
      orGone(
        prepareJobPrompt({
          job,
          readInput: () => inWorkspace(job.workspaceId, () => readJobInput(job)),
          readFile: brainFileReader(bindings.BRAIN, job.workspaceId),
          logger,
        }),
        null,
      ),
    mayRunAgain: (job, model, cut) =>
      orGone(
        inWorkspace(job.workspaceId, (db) => mayRunAgain(db, { job, model, cut, accounts: madisonWorkspace(job.workspaceId).accounts })),
        false,
      ),
    store: (job, agentJob) =>
      orGone(
        inWorkspace(job.workspaceId, () => applyAgentJobOutcome({ jobId: job.jobId, agentJob, workspaceId: job.workspaceId })),
        { applied: false, reason: 'unknown-job' },
      ),
    close: (job, how) => orGone(close(job, how), undefined),
    logger,
  };
}

/** The read of the workspaces that a cron begins with, and then the one measured question on its connection. */
const listIdsOf = (settings: Record<string, string | undefined>, run: TripRun) => async (): Promise<string[]> => {
  const ids = await poolWorkspaceReads(settings).listIds();
  await logDatabaseTrip(run, workerLogger());
  return ids;
};

/** The hourly cron: the messages of the sweeps that are due in the hour of `now` (`sweepMessages`, dispatch.ts). */
export function runCron(bindings: SchedulerBindings, now: Date): Promise<{ sent: number; failed: number }> {
  const settings = settingsOf(bindings);
  // No message for a consumer that cannot open a key: the cron's run fails where it shows.
  const { malformed } = secretKeysOf(bindings);
  const logger = workerLogger();
  // Once an hour, by name: the keys that one of them sealed do not open, and those sweeps are skipped.
  if (malformed.length > 0)
    logger.warn('Older keys of a rotation that are not 64 characters, 0-9 and a-f: they open nothing', { names: malformed.join(', ') });
  const reads = poolWorkspaceReads(settings);
  return dispatchSweeps({
    listIds: listIdsOf(settings, 'hour'),
    readPage: (ids) => readCloudWorkspaces(ids, logger, reads),
    queue: bindingSweepQueue(bindings.SWEEPS),
    now,
    logger,
  });
}

/** The cron of the routines (wrangler.jsonc): each minute, because a person picks the minute of a run. */
export const ROUTINES_CRON = '* * * * *';

/** The cron of the routines: each due routine of an active workspace becomes a chat, or a message in its chat. */
export function runRoutineCron(bindings: SchedulerBindings, now: Date): Promise<void> {
  const settings = settingsOf(bindings);
  return runCloudRoutines({
    workspaceIds: listIdsOf(settings, 'minute'),
    withDb: (workspaceId, run) => workspaceStatementDb(workspaceTransactions(workspaceId, settings))(run),
    // Without the secret keys: a run's message needs no Zernio key.
    inWorkspace: inWorkspaceContext(settings, {}),
    objectOf: (workspaceId) => bindings.WORKSPACE.getByName(workspaceId),
    modelOf: (db, workspaceId, provider) =>
      readModelState(db, workspaceId, { settings: { ...settings, ...secretKeysOf(bindings).sealing }, provider }),
    startJobs: (db, workspaceId) => startAskedJobs({ db, workflow: bindings.JOBS, workspaceId, now, logger: workerLogger() }),
    now,
    logger: workerLogger(),
  });
}

/**
 * The scheduled handler's work (worker/index.ts): first the global kill switch (`hourlyKillSwitch`, in a scope of its own with
 * the staff login), which does not wait for the read of all workspaces. Then the sweeps of the hour (`runCron`, in the handler's
 * database scope, the login madison_scheduler), and the work of some hours. A part that fails does not hold back the next one: the
 * first error is thrown at the end.
 */
export async function runHourly(bindings: SchedulerBindings, now: Date): Promise<{ sent: number; failed: number }> {
  const errors: unknown[] = [];
  const attempt = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      errors.push(error);
      // Only the first one is thrown at the end.
      if (errors.length > 1)
        workerLogger().error('One more part of the hourly run failed', { error: error instanceof Error ? error.message : String(error) });
    }
  };
  // A scope of its own: no other part of the cron gets the staff login, which row-level security does not hold.
  const killSwitch = (at: Date, dayEnded = false) =>
    withRequestDatabase(
      bindings.HYPERDRIVE.connectionString,
      () =>
        hourlyKillSwitch({
          ports: async () => {
            const staff = await getStaffDb();
            return { ledger: new PgSpendLedger(staff), audit: new PgAuditLog(staff) };
          },
          caps: () => readCaps(bindings as unknown as Record<string, string | undefined>),
          logger: workerLogger(),
          now: at,
          dayEnded,
        }),
      bindings.HYPERDRIVE_STAFF?.connectionString,
    );
  // The 00:00 run also checks the day that just ended: spend that passed the ceiling in its last hour is paged too.
  if (now.getUTCHours() === 0) await attempt(() => killSwitch(new Date(now.getTime() - 3_600_000), true));
  await attempt(() => killSwitch(now));
  let sweeps = { sent: 0, failed: 0 };
  await attempt(async () => {
    sweeps = await runCron(bindings, now);
  });
  if (now.getUTCHours() === QUIET_LOGINS_HOUR && bindings.ZERNIO_LOGIN_CLIENT_ID)
    await attempt(async () => {
      const logger = workerLogger();
      const { renewed, failed } = await renewQuietLogins(poolQuietLogins(settingsOf(bindings), secretKeysOf(bindings).keys, logger), now);
      if (renewed + failed > 0) logger.info('Quiet Zernio logins', { renewed, failed });
    });
  if (now.getUTCHours() === PURGE_HOUR) {
    const deletes = purgesDeletedChats(bindings.PURGE_DELETED_CHATS);
    await attempt(() =>
      purgeDeleted(
        poolPurge(settingsOf(bindings), bindings.BRAIN, (workspaceId) => bindings.WORKSPACE.getByName(workspaceId), workerLogger()),
        deletes,
        Date.now,
        purgesPastFailedChats(bindings.PURGE_PAST_FAILED_CHATS),
      ),
    );
    if (deletes) await attempt(() => removeOldUploads({ listIds: allWorkspaceIds, bucket: bindings.BRAIN, logger: workerLogger() }, now));
  }
  // Last: it can take some minutes, and a result that is read an hour later is still right.
  await attempt(() => {
    const settings = settingsOf(bindings);
    return readAdChangeEnds({
      workspaceIds: poolWorkspaceReads(settings).listIds,
      inWorkspace: (workspaceId) => (run) => withWorkspace(workspaceId, run, settings),
      objectOf: (workspaceId) => bindings.WORKSPACE.getByName(workspaceId),
      logger: workerLogger(),
    });
  });
  if (errors.length > 0) throw errors[0];
  return sweeps;
}
