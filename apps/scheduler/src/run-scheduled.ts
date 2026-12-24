import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { AgentEndpoint } from '@madison/core/madison/agent-transport';
import { zernioApiReads } from '@madison/core/ads/zernio-api-reads';
import { setZernioReads } from '@madison/core/ads/zernio-reads';
import type { MadisonConfig } from '@madison/core/madison/config';
import { ROUTINE_CRON, sweepKindForCron } from '@madison/core/madison/schedule';
import { type ModelState, readModelState } from '@madison/core/madison/setup/model-state';
import type { SweepKind } from '@madison/core/madison/types';
import { madisonWorkspaces } from '@madison/core/madison/workspaces';
import { createZernioApi, zernioApiFromEnv, type ZernioApi } from '@madison/core/zernio-api/client';
import { agentEndpoint, requestAgentJob, type AgentEnv, type JobRequest } from './request-agent-job';
import { agentdRoutines, runDueRoutines } from './run-routines';
import type { SweepTurn } from '@madison/core/madison/repositories/sweep-turns.repository';
import { type ReadBrainFile, runSweep, type SweepLogger } from './run-sweep';
import { runSweeps, type AccountSweepOutcome } from './run-sweeps';
import { clientUntil } from './time-limit';
import { fetchSources } from './sources';

/** The settings the jobs read, whatever starts them. */
export interface SchedulerEnv extends AgentEnv {
  /** Unset keeps the classifier out of the weekly sweep: the off-brand words flag, and Madison judges every keyword and search term. */
  CLASSIFIER_API_KEY?: string;
  /** Zernio's site root; unset is `https://zernio.com`. */
  ZERNIO_URL?: string;
  ZERNIO_STAFF_API_KEY: string;
  /**
   * Shadow mode, on unless this is exactly `off`. In shadow mode the sweeps still read Zernio and write the madison
   * database, but nothing reaches madison-agentd: no agent jobs, so no alerts of Madison's, and no chat routines.
   */
  MADISON_SHADOW?: string;
}

export interface RunLogger extends SweepLogger {
  /** Sends what the run logged, for a logger that keeps it until the end. */
  flush(): Promise<unknown>;
}

/** What differs between the entries that start the jobs: the settings, the database client and the logger. */
export interface SchedulerRuntime {
  env: SchedulerEnv;
  /** Runs `query` on a database client opened for this call only. */
  withDb<T>(query: (db: NodePgDatabase) => Promise<T>): Promise<T>;
  /** A file of a workspace's brain, for the words that the weekly check reads. Absent: the check uses the words of the settings. */
  readBrainFile?: ReadBrainFile;
  /** One logger per run. */
  createLogger(): RunLogger;
  /** Work the run does not wait for, which the entry must still let finish. */
  waitUntil(work: Promise<unknown>): void;
}

/** Only `MADISON_SHADOW = "off"` lets the scheduler talk to madison-agentd. The Node timer (node.ts) passes `off` for an empty value. */
export const isShadow = (env: Pick<SchedulerEnv, 'MADISON_SHADOW'>): boolean => env.MADISON_SHADOW?.trim().toLowerCase() !== 'off';

/**
 * madison-agentd's address, or null: unset in the env, held back by shadow mode, or a setting no request can carry. A
 * wrong setting is logged and the sweeps go on without the agent.
 */
function agentOf(env: SchedulerEnv, logger: RunLogger): ReturnType<typeof agentEndpoint> {
  if (isShadow(env)) return null;
  try {
    return agentEndpoint(env);
  } catch (error) {
    logger.error('madison-agentd is off: a setting is wrong', { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

/** Per call of a sweep's source: Zernio's ads routes ask Google or Meta live, and Zernio's old Worker waited with no limit. */
const SOURCE_TIMEOUT_MS = 300_000;

type ZernioEnv = Pick<SchedulerEnv, 'ZERNIO_STAFF_API_KEY' | 'ZERNIO_URL'>;

/** The client that a sweep's sources read with: a longer timeout per call than Madison's other reads. It changes nothing for the process. */
export const sourcesClient = ({ ZERNIO_STAFF_API_KEY, ZERNIO_URL }: ZernioEnv): ZernioApi =>
  createZernioApi({ baseUrl: ZERNIO_URL || 'https://zernio.com', apiKey: ZERNIO_STAFF_API_KEY, timeoutMs: SOURCE_TIMEOUT_MS });

/**
 * Runs before any job of an install with one workspace. The entry passes the settings in, because not every runtime has a `process.env`:
 * core's Zernio reads (the Meta objects of the sweeps) are registered from them, one for the process. Returns the sweeps' client. A hosted
 * Madison must not call it: there core reads with the key of the workspace that it runs in (ads/zernio-reads.ts).
 */
export function registerZernioReads(env: ZernioEnv): ZernioApi {
  const keys = { ZERNIO_STAFF_API_KEY: env.ZERNIO_STAFF_API_KEY, ZERNIO_URL: env.ZERNIO_URL };
  // zernioApiFromEnv refuses a missing key or a URL that is not http(s), before anything runs.
  setZernioReads(zernioApiReads(zernioApiFromEnv(keys)));
  return sourcesClient(keys);
}

/** Every account of every workspace, in order. */
export const allAccounts = (): MadisonConfig[] => madisonWorkspaces().flatMap((workspace) => [...workspace.accounts]);
/** The accounts the schedules sweep, and a manual sweep that names no account. */
export const enabledAccounts = (): MadisonConfig[] => allAccounts().filter((account) => account.enabled);

/**
 * Whether a later sweep asks for this job again when this one did not. A signal that opened or escalated can be a single
 * event, such as an ad platform that stopped a campaign: only the sweep that finds it asks for its review.
 */
const askedAgain = ({ kind, reason }: JobRequest): boolean => kind === 'hourly-triage' && (reason === 'moved' || reason === 'stale');

/**
 * How a sweep hands an agent job on, in place of a request to madison-agentd: the cloud starts a Workflow per job
 * (cloud/jobs.ts). It records the job's row itself. Shadow mode still holds every job back.
 */
export type JobHandOff = (input: {
  db: NodePgDatabase;
  request: JobRequest;
  config: MadisonConfig;
  now: Date;
  logger: RunLogger;
}) => Promise<void>;

/** Every account's sweep of `kind`, one after another, each on its own database connection so one account's failure stays its own. */
export async function sweep({
  runtime,
  client,
  kind,
  trigger,
  now,
  accounts,
  handOff,
  stop,
  slowReadsEnd,
  turn,
}: {
  runtime: SchedulerRuntime;
  client: ZernioApi;
  kind: SweepKind;
  trigger: 'cron' | 'manual';
  now: Date;
  accounts: readonly MadisonConfig[];
  /** Absent: madison-agentd over HTTP, as the Node timer does. */
  handOff?: JobHandOff;
  /** Set once the sweeps have no time left (cloud/consume.ts). Absent: they take the time that they need. */
  stop?: AbortSignal;
  slowReadsEnd?: Date;
  /** The queue message that the sweep runs for (cloud/consume.ts). Absent: the sweeps run one after the other. */
  turn?: SweepTurn;
}): Promise<AccountSweepOutcome[]> {
  const { env } = runtime;
  const logger = runtime.createLogger();
  const agent = handOff ? null : agentOf(env, logger);
  if (isShadow(env)) logger.info('Shadow mode: the sweep asks madison-agentd for no job', { kind });
  // Asked once per workspace and sweep, and only when there is a job to ask for.
  const models = new Map<string, Promise<ModelState>>();
  const modelOf = (db: NodePgDatabase, workspaceId: string, from: { agent: AgentEndpoint }): Promise<ModelState> => {
    const known = models.get(workspaceId);
    if (known) return known;
    const asked = readModelState(db, workspaceId, from).then((state) => {
      if (state === 'none') logger.info('No review: Madison has no model yet. The checks go on without it', { kind, workspaceId });
      return state;
    });
    models.set(workspaceId, asked);
    return asked;
  };
  try {
    return await runSweeps({
      kind,
      accounts,
      logger,
      sweepAccount: (config) =>
        runtime.withDb((database) => {
          const handedOff =
            handOff && !isShadow(env) ? (request: JobRequest) => handOff({ db: database, request, config, now, logger }) : undefined;
          const requestJob = handedOff
            ? handedOff
            : agent
              ? async (request: JobRequest) => {
                  const model = await modelOf(database, config.workspaceId, { agent });
                  // No job row and nothing to repair: the first review after a model is there takes what is still live.
                  if (model === 'none') return;
                  // No job row: a later sweep finds the same signals, or the same news, without an answer and asks again. The
                  // other jobs are asked for only once, so they go out: on Claude the agent service holds them until the sign-in; on
                  // Codex it runs them at once (docs/user/claude-login.md).
                  if (askedAgain(request) && model === 'lost')
                    return logger.warn(
                      'Agent job skipped: the agent service needs its login: Claude, or Codex with MADISON_PROVIDER=codex (docs/user/claude-login.md)',
                      {
                        kind: request.kind,
                        sweepId: request.sweepId,
                      },
                    );
                  await requestAgentJob({
                    db: database,
                    agent,
                    request,
                    workspaceId: config.workspaceId,
                    customerId: config.customerId,
                    now,
                    logger,
                  });
                }
              : undefined;
          return runSweep({
            kind,
            trigger,
            now,
            config,
            db: database,
            client: stop ? clientUntil(client, stop) : client,
            stop,
            slowReadsEnd,
            fetchSources,
            logger,
            requestJob,
            classifier: { apiKey: env.CLASSIFIER_API_KEY || undefined, log: logger },
            readBrainFile: runtime.readBrainFile,
            turn,
          });
        }),
    });
  } finally {
    runtime.waitUntil(logger.flush());
  }
}

/**
 * Routines run on their own schedule and connection, so a failing sweep cannot hold them back. Shadow mode runs none.
 * Exported for a runtime with a scheduler of its own, such as a serverless worker that runs the routines on request.
 * @public
 */
export async function runRoutines({ runtime, now }: { runtime: SchedulerRuntime; now: Date }): Promise<{ ran: boolean; reason?: string }> {
  const { env } = runtime;
  if (isShadow(env)) return { ran: false, reason: 'shadow mode: no routine reaches madison-agentd' };
  const logger = runtime.createLogger();
  try {
    const agent = agentOf(env, logger);
    if (!agent) return { ran: false, reason: 'MADISON_AGENT_URL or MADISON_AGENT_TOKEN is not set, or a setting of the agent is wrong' };
    const failed = await runtime.withDb(async (database) => {
      const errors: string[] = [];
      // Each workspace on its own: one that fails does not hold back the next.
      for (const workspace of madisonWorkspaces()) {
        try {
          await runDueRoutines({
            db: database,
            agent: agentdRoutines({ db: database, agent, workspaceId: workspace.id, logger }),
            workspaceId: workspace.id,
            now,
            logger,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          logger.error('Routines failed', { workspaceId: workspace.id, error: message });
          errors.push(`${workspace.id}: ${message}`);
        }
      }
      return errors;
    });
    return failed.length === 0 ? { ran: true } : { ran: false, reason: failed.join('; ') };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('Routines failed', { error: message });
    return { ran: false, reason: message };
  } finally {
    await logger.flush();
  }
}

/** What a schedule starts: a sweep of one kind, or the due routines. */
export type ScheduledJob = SweepKind | 'routines';

/**
 * The job of a cron, for an entry that is told only which cron fired, such as a serverless worker's cron trigger. Null
 * when no schedule has it.
 * @public
 */
export function jobForCron(cron: string): ScheduledJob | null {
  return cron === ROUTINE_CRON ? 'routines' : sweepKindForCron(cron);
}

/** One tick of a schedule. `client` comes from `registerZernioReads`, which runs first. */
export async function runScheduled({
  runtime,
  client,
  job,
  now,
}: {
  runtime: SchedulerRuntime;
  client: ZernioApi;
  job: ScheduledJob;
  now: Date;
}): Promise<void> {
  if (job === 'routines') {
    await runRoutines({ runtime, now });
    return;
  }
  const accounts = enabledAccounts();
  if (accounts.length === 0) {
    // A new install has no ad account until a person chooses one on the set-up page: nothing to sweep, and not an error.
    const logger = runtime.createLogger();
    logger.info('No ad account is chosen, or none is switched on: no sweep to run. Choose one on the set-up page', { kind: job });
    await logger.flush();
    return;
  }
  await sweep({ runtime, client, kind: job, trigger: 'cron', now, accounts });
}
