/**
 * The scheduler as a plain Node process: a timer that starts the sweeps and the chat routines on the schedules of
 * packages/core/madison/schedule.ts. `pnpm start` in the repo root migrates the database and runs this file. The jobs are
 * the shared ones of run-scheduled.ts.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assertConfig } from '@madison/config';
import { Cron } from 'croner';
import { redactLogFields } from '@madison/core/api/redact-log-fields';
import { redactUrlSecrets } from '@madison/errors/redact';
import { logger as jsonLogger } from '@madison/core/logger';
import { ApiError } from '@madison/core/api/errors';
import { readCompanyFile } from '@madison/core/madison/brain/company-files';
import { refreshAccounts } from '@madison/core/madison/config';
import { retryMissingRules } from '@madison/core/madison/setup/setup-rules';
import { ROUTINE_CRON, SCHEDULE_TIME_ZONE, SWEEP_CRONS } from '@madison/core/madison/schedule';
import { loadZernioKey } from '@madison/core/madison/secrets/zernio-key';
import { envZernioKey, type ZernioApi, zernioApiKey } from '@madison/core/zernio-api';
import { MIN_SECRET_LENGTH, parsePort, startSweepServer, type SweepServer } from './http';
import { agentEndpoint } from './request-agent-job';
import {
  isShadow,
  registerZernioReads,
  runScheduled,
  type RunLogger,
  type ScheduledJob,
  type SchedulerEnv,
  type SchedulerRuntime,
} from './run-scheduled';
import { withPgDb } from './shared/pg-db';

const APPLICATION_NAME = 'madison-scheduler';
/** How long a stop waits for the jobs in flight. A sweep cut short is marked abandoned by a later one. */
const STOP_TIMEOUT_MS = 10_000;
const REPEATED_SIGNAL_MS = 1_000;

/**
 * The jobs of this process: the shared ones, and `rules`, which only a self-hosted install has. It makes Madison's own rules on a
 * chosen ad account that has none, when the try after the choice failed or stopped (packages/core/madison/setup/setup-rules.ts).
 */
export type NodeJob = ScheduledJob | 'rules';

/** One five-field cron per job; null (or no `rules`) turns the job off. */
export type Schedules = Record<ScheduledJob, string | null> & { rules?: string | null };

/** Each minute: an ad account whose wait is not over costs one read of the database, and no call to Zernio. */
const RULES_CRON = '* * * * *';

/** A hosted Madison makes its rules in another way: the job is off there, as before. */
const configuredSchedules = (processEnv: NodeJS.ProcessEnv): Schedules => ({
  ...SWEEP_CRONS,
  routines: ROUTINE_CRON,
  rules: processEnv.MADISON_AUTH === 'local' ? RULES_CRON : null,
});

/** JSON lines on the console, with credentials masked. */
export function createNodeLogger(): RunLogger {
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

export interface NodeRuntime extends SchedulerRuntime {
  /** Waits for the work handed to `waitUntil`. */
  settled(): Promise<void>;
}

/** A file of the company folder; null with no such file, or no folder. */
async function readFolderFile(_workspaceId: string, path: string): Promise<string | null> {
  const file = await readCompanyFile(path).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  });
  if (file && file.kind !== 'text') throw new Error(`${path} is not a text file that can be read`);
  return file?.content ?? null;
}

/** The settings and the database of a Node process. Refuses to start without a database. */
export function nodeRuntime(processEnv: NodeJS.ProcessEnv): NodeRuntime {
  const connectionString = processEnv.DATABASE_URL;
  if (!connectionString)
    throw new Error('DATABASE_URL is not set. For the Postgres of compose.yaml it is postgres://madison:madison@127.0.0.1:5432/madison');
  const env: SchedulerEnv = {
    ...processEnv,
    // An empty key is refused, by name, when the Zernio reads are registered.
    ZERNIO_STAFF_API_KEY: envZernioKey(processEnv) ?? '',
    // Here the agent's URL and token say whether it is used, so shadow mode is off unless it is asked for.
    MADISON_SHADOW: processEnv.MADISON_SHADOW?.trim() || 'off',
  };
  const pending = new Set<Promise<unknown>>();
  return {
    env,
    withDb: (query) => withPgDb({ connectionString, applicationName: APPLICATION_NAME }, query),
    readBrainFile: readFolderFile,
    createLogger: createNodeLogger,
    waitUntil: (work) => {
      const tracked: Promise<unknown> = work.catch(() => undefined).finally(() => pending.delete(tracked));
      pending.add(tracked);
    },
    settled: async () => {
      await Promise.all(pending);
    },
  };
}

/** The start of the minute: a cron names minutes, and a timer fires some milliseconds into one. */
const minuteOf = (date: Date) => new Date(Math.floor(date.getTime() / 60_000) * 60_000);

export interface Timer {
  /** The jobs that are on, with their next run. */
  next(): Partial<Record<NodeJob, Date | null>>;
  /** Starts nothing more, and waits for the runs in flight. */
  stop(): Promise<void>;
}

/**
 * Runs each job on its cron, read in `timeZone`. A job that is still running when its next tick comes skips that tick;
 * different jobs run side by side. A run that throws is logged and the schedule goes on.
 */
export function startTimer({
  schedules,
  timeZone = 'UTC',
  run,
  logger,
}: {
  schedules: Schedules;
  timeZone?: string;
  run: (job: NodeJob, now: Date) => Promise<void>;
  logger: Pick<RunLogger, 'warn' | 'error'>;
}): Timer {
  const crons = new Map<NodeJob, Cron>();
  const running = new Set<Promise<void>>();
  const stopAll = () => {
    for (const cron of crons.values()) cron.stop();
  };
  for (const [job, pattern] of Object.entries(schedules) as Array<[NodeJob, string | null | undefined]>) {
    if (pattern === null || pattern === undefined) continue;
    const tick = async () => {
      const work = run(job, minuteOf(new Date())).catch((error: unknown) => logger.error('Scheduled job failed', { job, error }));
      running.add(work);
      await work;
      running.delete(work);
    };
    try {
      crons.set(
        job,
        new Cron(
          pattern,
          { mode: '5-part', timezone: timeZone, protect: () => logger.warn('Scheduled job skipped: its last run has not ended', { job }) },
          tick,
        ),
      );
    } catch (error) {
      // The jobs already set would keep the process alive with part of its schedules.
      stopAll();
      throw new Error(`The ${job} schedule "${pattern}" is not valid: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
  }
  return {
    next: () => Object.fromEntries([...crons].map(([job, cron]) => [job, cron.nextRun()])),
    stop: async () => {
      stopAll();
      await Promise.all(running);
    },
  };
}

/** Why there is no Zernio credential, for the log. */
const MISSING: Partial<Record<string, string>> = {
  unreadable:
    'The stored Zernio key or login does not open with this MADISON_SECRET_KEY, so no sweep and no routine runs. Put the old secret back, or set ZERNIO_API_KEY',
  reconnect: 'The Zernio login has ended, so no sweep and no routine runs. Press "Reconnect Zernio" on the Settings page of Madison',
  login: 'Zernio gives no token for the login now, so no sweep and no routine runs. Madison tries again',
};

/**
 * The Zernio client of each run. With a key in the settings it is always the same one. Without one, a person types the key
 * in the web app: each run reads it from the database, and until then it says what is missing. The scheduler must start
 * all the same, because the web app waits for it, and only there can a person type a key.
 */
function zernioClients(
  runtime: SchedulerRuntime,
  processEnv: NodeJS.ProcessEnv,
): () => Promise<{ client: ZernioApi } | { missing: string }> {
  const clientOf = (key: string) => registerZernioReads({ ...runtime.env, ZERNIO_STAFF_API_KEY: key });
  if (envZernioKey(processEnv)) {
    const client = clientOf(runtime.env.ZERNIO_STAFF_API_KEY);
    return async () => ({ client });
  }
  let current: { key: string; client: ZernioApi } | null = null;
  return async () => {
    const { source } = await runtime.withDb((db) => loadZernioKey(() => db, processEnv));
    const key = zernioApiKey(processEnv);
    if (!key)
      return {
        missing:
          MISSING[source] ??
          'No Zernio key yet, so no sweep and no routine runs. Set ZERNIO_API_KEY, or connect Zernio on the Settings page of Madison',
      };
    if (current?.key !== key) current = { key, client: clientOf(key) };
    return { client: current.client };
  };
}

/**
 * Starts the timer on this process's settings. A missing setting or a bad schedule throws before anything runs. With `serve`,
 * `POST /sweep` also listens (http.ts), which the "Run the … checks now" buttons of the web app need; a port that is taken is logged
 * and the timer goes on.
 */
export function startScheduler(
  processEnv: NodeJS.ProcessEnv,
  { serve = false }: { serve?: boolean } = {},
): { stop(): Promise<void>; listening: Promise<SweepServer | null> } {
  const host = processEnv.MADISON_SCHEDULER_HOST?.trim() || '127.0.0.1';
  const port = serve ? parsePort(processEnv.MADISON_SCHEDULER_PORT, 8788) : 0;
  const runtime = nodeRuntime(processEnv);
  const zernioClient = zernioClients(runtime, processEnv);
  const agent = agentEndpoint(runtime.env);
  const logger = createNodeLogger();
  let saidMissing: string | null = null;
  /** The client, or null with no key to work with. That is said once, and not each minute. */
  const usableClient = async (): Promise<ZernioApi | null> => {
    const zernio = await zernioClient();
    const missing = 'missing' in zernio ? zernio.missing : null;
    if (missing && saidMissing !== missing) logger.warn(missing);
    if (!missing && saidMissing) logger.info('There is a Zernio key now: the sweeps and the routines run');
    saidMissing = missing;
    return 'client' in zernio ? zernio.client : null;
  };
  const run = async (job: NodeJob, now: Date) => {
    try {
      // A person may have chosen another ad account in the web app since the last run.
      refreshAccounts();
    } catch (error) {
      logger.error('The changed madison.yaml is not used', { error: error instanceof Error ? error.message : String(error) });
    }
    // With no key, nothing runs. Without one in the settings this also reads the key that a person typed, which the rules use too.
    const client = await usableClient();
    if (!client) return;
    if (job === 'rules') await runtime.withDb((db) => retryMissingRules({ db, log: logger }));
    else await runScheduled({ runtime, client, job, now });
  };
  const timer = startTimer({ schedules: configuredSchedules(processEnv), timeZone: SCHEDULE_TIME_ZONE, logger, run });
  logger.info('Scheduler started', { nextRuns: timer.next() });
  // At the start, and not only at the first job. With no answer of the database, the first job asks again.
  if (!envZernioKey(processEnv)) runtime.waitUntil(usableClient().catch(() => {}));
  const secret = processEnv.CRON_SECRET;
  const listening: Promise<SweepServer | null> = !serve
    ? Promise.resolve(null)
    : startSweepServer({
        route: {
          secret,
          runtime,
          logger,
          client: zernioClient,
          beforeSweep: () => {
            try {
              refreshAccounts();
            } catch (error) {
              logger.error('The changed madison.yaml is not used', { error: error instanceof Error ? error.message : String(error) });
            }
          },
        },
        host,
        port,
      }).then(
        (server) => {
          logger.info('POST /sweep listens', { host, port: server.port });
          if (!secret || secret.length < MIN_SECRET_LENGTH)
            logger.warn(
              `CRON_SECRET is not set, or is shorter than ${MIN_SECRET_LENGTH} characters: the "Run the … checks now" buttons of the web app do not work until it is`,
            );
          return server;
        },
        (error: unknown) => {
          logger.error('POST /sweep does not listen: the "Run the … checks now" buttons of the web app do not work', {
            host,
            port,
            error: error instanceof Error ? error.message : String(error),
          });
          return null;
        },
      );
  if (!runtime.env.CLASSIFIER_API_KEY)
    logger.info('The classifier is off: no API key (CLASSIFIER_API_KEY). The keyword audit uses the off-brand words alone');
  if (isShadow(runtime.env)) logger.warn('Shadow mode is on: no agent job and no chat routine runs');
  else if (!agent) logger.warn('MADISON_AGENT_URL or MADISON_AGENT_TOKEN is not set: the sweeps run, but no agent job and no chat routine');
  return {
    listening,
    stop: async () => {
      const server = await listening;
      await Promise.all([timer.stop(), server?.close()]);
      await runtime.settled();
    },
  };
}

/**
 * What a stop signal does: waits for the runs in flight, at most STOP_TIMEOUT_MS, then exits. A later signal exits at
 * once. Under a package manager one Ctrl+C can arrive twice, from the terminal and from the manager, so a repeat within a second is the same one.
 */
export function onStopSignal({ stop, exit }: { stop: () => Promise<void>; exit: (code: number) => void }): () => void {
  let firstAt: number | null = null;
  return () => {
    if (firstAt !== null) {
      if (Date.now() - firstAt >= REPEATED_SIGNAL_MS) exit(1);
      return;
    }
    firstAt = Date.now();
    setTimeout(() => exit(0), STOP_TIMEOUT_MS).unref();
    void stop().then(() => exit(0));
  };
}

function main(): void {
  const scheduler = startScheduler(process.env, { serve: true });
  const stop = onStopSignal({ stop: scheduler.stop, exit: (code) => process.exit(code) });
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

// Not `import.meta.main`: tsx, which runs this file, does not set it.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assertConfig('scheduler');
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
