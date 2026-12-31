import { newDatabaseId } from '@madison/core/api/database-id';
import { isWorkspaceDeleted } from '@madison/core/db/workspace-deleted';
import { jobResultSchema, type AgentJob } from '@madison/core/madison/jobs/contract';
import { claimJob, finishJob, insertJob, markJobNotAccepted } from '@madison/core/madison/repositories/agent-jobs.repository';
import type { AgentJobOutcome } from '@madison/core/madison/services/apply-agent-job-result';
import { readModelState } from '@madison/core/madison/setup/model-state';
import { JOB_LIMIT, storedJobError } from '@madison/core/madison/stored-errors';
import type { AgentJobKind, MadisonDb } from '@madison/core/madison/types';
import type { JobModel, JobResultSchema, JobRunAnswer, WorkspaceJobRpc } from '@madison/core/madison/workspace-job-rpc';
import { errorForLog, errorIdOf, hasErrorId } from '@madison/errors';
import { checkJobConsistency, fitJobResult, forModel, JOB_KINDS } from '@madison/jobs';
import type { JobHandOff, RunLogger } from '../run-scheduled';
import type { WorkspaceLimiter } from './limits';

// Agent jobs in the cloud: a sweep's job request starts one Workflow instance (`workflowJobHandOff`). The Workflow asks
// the workspace's caps, builds the job's prompt as madison-agentd does (@madison/jobs, job-prompt.ts), has the workspace's
// Durable Object run it in the sandbox with the kind's result schema (`runJob`), checks the answer as madison-agentd does,
// and stores it with core's applyAgentJobOutcome in the workspace's context. A job never waits for a person: a tool that
// needs an Allow is refused inside it, and a change is only staged.

/** What a job's Workflow instance starts with. Its id is the job's row id. */
export interface AgentJobParams {
  workspaceId: string;
  customerId: string;
  jobId: string;
  kind: AgentJobKind;
  params: Record<string, string>;
}

/**
 * The job's prompt and the input it was built from; or, when the input holds nothing to judge, the answer itself
 * (`empty`, as madison-agentd answers without a model call); or why the job is refused (`refused`: an input too large to
 * review); or null when the job or its sweep is gone.
 */
export type JobPrompt =
  | { prompt: string; input: unknown }
  | { empty: Record<string, unknown>; input: unknown }
  | { refused: string }
  | null;

/** What the Workflow uses. Each one that reads or writes the database runs in the job's workspace (entry.ts). */
export interface JobPorts {
  limiter: Pick<WorkspaceLimiter, 'check'>;
  runner: WorkspaceJobRpc;
  /** Reads the job's input and builds its prompt. */
  prepare: (job: AgentJobParams) => Promise<JobPrompt>;
  /** Stores the finished job (core's applyAgentJobOutcome). */
  store: (job: AgentJobParams, agentJob: AgentJob) => Promise<AgentJobOutcome>;
  /** Whether a job that found its model busy, or was cut off (`cut`), may still run once more (second-run.ts). False when its workspace is gone. */
  mayRunAgain: (job: AgentJobParams, model: JobModel, cut: boolean) => Promise<boolean>;
  /** Closes the job's row when the job does not end well (`closeJobRow`). */
  close: (job: AgentJobParams, close: JobClose) => Promise<void>;
  logger: Pick<RunLogger, 'info' | 'warn'>;
}

/** A step's retries and time limit, in the platform's shape. */
export interface JobStepConfig {
  retries: { limit: number; delay: number };
  timeout: string;
}

/** The steps of a Workflow that the job uses: the platform's `WorkflowStep` has them. */
export interface JobWorkflowStep {
  do<T>(name: string, callback: () => Promise<T>): Promise<T>;
  do<T>(name: string, config: JobStepConfig, callback: () => Promise<T>): Promise<T>;
  sleepUntil(name: string, timestamp: Date): Promise<void>;
}

/** Refusals of the caps after the time that the last one named had come: then the job ends as not accepted. */
export const MAX_CAP_STALLS = 3;
/** Sleeps for the caps in all: a bound on the waits, far above what the stalls allow. */
const MAX_CAP_SLEEPS = 30;
/** The longest one sleep for a cap: a later time is slept towards in parts, and a part does not count as a stall. */
const MAX_SLEEP_MS = 24 * 60 * 60 * 1000;
/**
 * How long after the first run's answer the Workflow still waits for the caps: a day under the 14 days the workspace
 * object keeps a job's answer from the job's start (its JOB_ANSWER_KEEP_MS). A later `runJob` would find the answer gone
 * and run the agent a second time.
 */
const CAP_WAIT_AFTER_RUN_MS = 13 * 24 * 60 * 60 * 1000;
/**
 * How long a job waits for the sandbox in all, after answers `busy` (another job runs, or a chat holds the rest of the day's time), before it
 * ends as not accepted. Two hours are about 120 tries of three steps, and a Workflow can have 10,000.
 */
const BUSY_LIMIT_MS = 2 * 60 * 60 * 1000;
/**
 * The wait after each: 60 to 90 seconds, of its own for each job. Nobody wakes a job when the place is free, and a report often takes a minute,
 * so a long wait would leave the place empty.
 */
export const busyWaitMs = (jobId: string): number => 60_000 + Math.floor(spreadMs(jobId) / 10);
/** Jobs that wake at the same time wake up to this much apart (`spreadMs`). */
const SPREAD_MS = 5 * 60 * 1000;
/** How long after a run that found its model busy the job runs once more, plus the job's spread. A provider is busy for minutes, and the next check comes in an hour. */
const BUSY_MODEL_WAIT_MS = 30 * 60 * 1000;
/** The second run starts at most this long after the first one, whatever holds it. `mayRunAgain` also looks at the time since the job was asked for. */
const SECOND_RUN_WITHIN_MS = 75 * 60 * 1000;
/** The wait after a run that a restart cut off, plus the job's spread: no model is busy then, and the spread keeps the jobs of one restart apart. */
const CUT_WAIT_MS = 5 * 60 * 1000;
/** The jobs that a restart may cut off and that then run once more: the reports. They only read before their answer. */
const REPORTS = new Set<AgentJobParams['kind']>(['daily-review', 'weekly-review']);
/** The call that begins a sleep takes a moment: its end must not pass meanwhile. */
const SHORTEST_SLEEP_MS = 2_000;
/** The wait before the second try to store a job's row; three times as long before the third. */
const HAND_OFF_AGAIN_MS = 5_000;
/**
 * The run of the job in the sandbox. The Durable Object runs a job once (WorkspaceJobRpc): a second `runJob` of the same
 * job gets its stored answer, or `busy` while it runs, so a retry after a lost call or a step that ran out of time reads
 * the answer and never runs the agent again (no alert or staged change goes out twice). Its time limit is above the job's
 * own (25 minutes from the start of the CLI) plus the sandbox's start.
 */
const AGENT_STEP: JobStepConfig = { retries: { limit: 2, delay: 60_000 }, timeout: '30 minutes' };

/** The answers of applyAgentJobOutcome that leave the row open: the Workflow closes it. */
const LEFT_OPEN = new Set(['unknown-kind', 'not-finished', 'unknown-job', 'invalid-job']);

/**
 * How the Workflow closes the job's row when the job does not end well (`closeJobRow`). `not-accepted`: the agent never
 * ran (a cap said no before any run, the job was gone, the sandbox stayed busy, the object answered `not-started`), so
 * the next sweep's gate asks again. `failed`: the agent ran, or may have, so the gate counts it as a look, as it does
 * for a job that madison-agentd took and that failed; also a cap that ends the job after a run went out, and an input
 * too large to review, which madison-agentd refuses as failed too.
 */
export type JobClose = { status: 'not-accepted' | 'failed'; error: string };

/** How the job ended: its result stored (or refused by the store, which closes the row), or its row closed. */
export type JobEnd = { status: 'stored'; outcome: AgentJobOutcome } | { status: 'closed'; close: JobClose };

/**
 * A delay of 0 to 5 minutes, the same for a job each time (from its id): the jobs that one cap held wake apart, not all
 * at the same second. It also keeps the wake time the same when the platform runs the Workflow again.
 */
export function spreadMs(jobId: string): number {
  let hash = 0;
  for (const char of jobId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % SPREAD_MS;
}

/**
 * The body of the job's Workflow. The platform runs it again from its stored steps after a restart, so every step has a
 * name of its own that does not change between runs, and every time it uses comes from a step's stored result. When the
 * job does not end well, or a step fails for good, the job's row is closed.
 */
export async function runAgentJobWorkflow({
  job,
  step,
  ports,
}: {
  job: AgentJobParams;
  step: JobWorkflowStep;
  ports: JobPorts;
}): Promise<JobEnd> {
  // Set before the first step that may start the agent: from there, a job that does not end well closes as failed.
  const progress = { agentStarted: false };
  let end: JobEnd;
  try {
    end = await runJobSteps({ job, step, ports, progress });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const close: JobClose = { status: progress.agentStarted ? 'failed' : 'not-accepted', error: `The job's Workflow failed: ${message}` };
    try {
      await step.do('close the job after an error', () => ports.close(job, close));
    } catch {
      // The row stays requested until the gate reads it as stale; the Workflow shows the first error, not this one.
    }
    throw error;
  }
  if (end.status === 'closed') {
    const { close } = end;
    await step.do('close the job', () => ports.close(job, close));
  }
  return end;
}

async function runJobSteps({
  job,
  step,
  ports,
  progress,
}: {
  job: AgentJobParams;
  step: JobWorkflowStep;
  ports: JobPorts;
  progress: { agentStarted: boolean };
}): Promise<JobEnd> {
  const kind = JOB_KINDS[job.kind];
  if (!kind) return closed('not-accepted', `unknown job kind "${job.kind}"`);
  const waits = capWaits(job, step);
  const caps = await waitForCaps({ job, step, limiter: ports.limiter, waits, name: 'check the caps', checks: { n: 0 } });
  if (caps) return closed('not-accepted', `${JOB_LIMIT}${caps}`);
  const prepared = await step.do('build the prompt', () => ports.prepare(job));
  if (!prepared) return closed('not-accepted', 'the job or its sweep is gone');
  // Refused as madison-agentd refuses it: the row closes as failed, so the next sweep does not ask again at once.
  if ('refused' in prepared) return closed('failed', prepared.refused);
  let { input } = prepared;
  let answer: JobRunAnswer;
  if ('empty' in prepared) answer = { status: 'done', result: prepared.empty };
  else {
    const ran = await runInSandbox({
      job,
      step,
      progress,
      runner: ports.runner,
      limiter: ports.limiter,
      waits,
      logger: ports.logger,
      prompt: prepared.prompt,
      schema: forModel(kind.result),
    });
    // Before any run the agent never ran. After one it may have: a `busy` answer can be this job's own run, and its
    // status does not say which (only its text does), so a chat's `busy` closes as failed too.
    if ('capsRefused' in ran) return closed(ran.sent ? 'failed' : 'not-accepted', `${JOB_LIMIT}${ran.capsRefused}`);
    answer = ran.answer;
    const again = answer.status === 'failed' ? secondTryOf(job, answer) : null;
    if (again) {
      const second = await runOnceMore({
        job,
        step,
        ports,
        waits,
        first: { ...again, at: ran.at },
        schema: forModel(kind.result),
      });
      if (second) ({ answer, input } = second);
    }
  }
  if (answer.status !== 'done') {
    // `busy` for 2 hours or more: the object runs a job for 25 minutes at most, so this is almost always another run's.
    // The rare exception: on the last attempt the first call started this job and was lost, and the retry got its `busy`.
    if (answer.status === 'busy') return closed('not-accepted', `the workspace's sandbox stayed busy: ${answer.error}`);
    const told = answer.plain ? `${JOB_LIMIT}${answer.error}` : hasErrorId(answer.error) ? answer.error : null;
    // The agent never ran and nothing is kept: the next sweep's gate does not count it as a look.
    if (answer.status === 'not-started') return closed('not-accepted', told ?? `the job did not start: ${answer.error}`);
    return closed('failed', told ?? answer.error);
  }
  const { result } = answer;
  const outcome = await step.do('store the result', async () => {
    const stored = await ports.store(job, agentJobOf({ job, input, result, now: new Date(), logger: ports.logger }));
    // In the step: a Workflow that the platform runs again does not log it twice.
    const context = { jobId: job.jobId, kind: job.kind, workspaceId: job.workspaceId, ...stored };
    ports.logger.info(stored.applied ? 'Agent job stored' : 'Agent job result not stored', context);
    return stored;
  });
  if (!outcome.applied && LEFT_OPEN.has(outcome.reason)) return closed('failed', `the result was not stored: ${outcome.reason}`);
  return { status: 'stored', outcome };
}

/**
 * Sleeps until then, or goes on when that time has passed: the platform throws for a sleep in the past, and the start after a restart can come
 * later than the end of a short sleep. The step names are all different, so a sleep that is left out moves no other step.
 */
async function sleepUntil(step: JobWorkflowStep, name: string, wake: number): Promise<void> {
  const now = Date.now();
  if (wake > now) await step.sleepUntil(name, new Date(Math.max(wake, now + SHORTEST_SLEEP_MS)));
}

const closed = (status: JobClose['status'], error: string): JobEnd => ({ status: 'closed', close: { status, error } });

/** A refusal of the caps, as a step stores it: the times as text. */
type CapRefusal = { reason: string; retryAt: string | null; at: string };

/** Asks the workspace's caps for the job now. */
async function askCaps(job: AgentJobParams, limiter: Pick<WorkspaceLimiter, 'check'>): Promise<CapRefusal | null> {
  const now = new Date();
  const result = await limiter.check({ workspaceId: job.workspaceId, action: 'job', now });
  return result.allowed ? null : { reason: result.reason, retryAt: result.retryAt?.toISOString() ?? null, at: now.toISOString() };
}

/** The waits of one job for its caps (`capWaits`): `wait` after a refusal, `allowed` after a check that let it through. */
type CapWaits = { wait: (refusal: CapRefusal) => Promise<string | null>; allowed: () => void };

/**
 * The waits of one job for its caps, before its prompt and before each run, so the stalls add up. After a refusal with a
 * time it sleeps until then (at most a day at a time, plus the job's spread) and gives null; else why the job ends. Only
 * a refusal after the time the last one named has come counts as a stall: a kill switch (refused until the next 00:00
 * UTC) is waited out, and a cap that stays shut ends the job after MAX_CAP_STALLS. A check that lets the job through
 * means the last time was kept, so a later refusal is not measured by it.
 */
function capWaits(job: AgentJobParams, step: JobWorkflowStep): CapWaits {
  let promised: number | null = null;
  let stalls = 0;
  let sleeps = 0;
  const wait = async ({ reason, retryAt, at }: CapRefusal): Promise<string | null> => {
    const asked = Date.parse(at);
    if (promised !== null && asked >= promised) stalls++;
    if (!retryAt || stalls >= MAX_CAP_STALLS || sleeps >= MAX_CAP_SLEEPS) return reason;
    promised = Date.parse(retryAt);
    const wake = Math.min(promised, asked + MAX_SLEEP_MS) + spreadMs(job.jobId);
    await sleepUntil(step, `wait for the cap ${sleeps++}`, wake);
    return null;
  };
  return { wait, allowed: () => void (promised = null) };
}

/**
 * Asks the caps in steps named `${name} ${n}` until they allow the job: null then, else why they did not. With a
 * `deadline`, a refusal that names no time or a later one ends the wait.
 */
async function waitForCaps({
  job,
  step,
  limiter,
  waits,
  name,
  checks,
  deadline = null,
  allowed,
}: {
  job: AgentJobParams;
  step: JobWorkflowStep;
  limiter: Pick<WorkspaceLimiter, 'check'>;
  waits: CapWaits;
  name: string;
  /** Counts the checks of this name over the calls, so each step name is used once. */
  checks: { n: number };
  deadline?: number | null;
  /** Called in the step that let the job through, so a Workflow that the platform runs again does not call it twice. */
  allowed?: () => void;
}): Promise<string | null> {
  for (;;) {
    const refusal = await step.do(`${name} ${checks.n++}`, async () => {
      const refused = await askCaps(job, limiter);
      if (!refused) allowed?.();
      return refused;
    });
    if (!refusal) return (waits.allowed(), null);
    if (deadline !== null && (!refusal.retryAt || Date.parse(refusal.retryAt) > deadline)) return refusal.reason;
    const end = await waits.wait(refusal);
    if (end) return end;
  }
}

/**
 * Runs the job in the sandbox. A check of the caps, a step of its own, comes just before each run step, so no `runJob`
 * goes out unless the caps allowed it just before; a refusal waits as before the prompt. The run step itself only calls
 * `runJob`: when the platform runs it again (after a throw, its time limit, or a restart), the call reads this job's
 * answer, which the object gives before its own caps, and the object starts nothing without its own limiter's yes. So a
 * refusal never holds back the answer of a run that went out. While another run is in the way (`busy`), it waits and asks
 * again. After a run went out, it waits for the caps only while the object still keeps the answer (CAP_WAIT_AFTER_RUN_MS).
 * `capsRefused`: the caps ended the job; `sent` says a `runJob` of it went out before, so the agent may have run.
 * `progress.agentStarted` is set just before the first run step. `again`: the second run of the job (`runOnceMore`), which has steps of its own
 * names, and starts before `until` or not at all.
 */
async function runInSandbox({
  job,
  step,
  progress,
  runner,
  limiter,
  waits,
  logger,
  prompt,
  schema,
  again,
}: {
  job: AgentJobParams;
  step: JobWorkflowStep;
  progress: { agentStarted: boolean };
  runner: WorkspaceJobRpc;
  limiter: Pick<WorkspaceLimiter, 'check'>;
  waits: CapWaits;
  logger: JobPorts['logger'];
  prompt: string;
  schema: JobResultSchema;
  again?: { model: JobModel; until: number; wanted: () => Promise<boolean> };
}): Promise<{ answer: JobRunAnswer; at: string } | { capsRefused: string; sent: boolean }> {
  const checks = { n: 0 };
  const names = again ? ' again' : '';
  let deadline: number | null = again?.until ?? null;
  const busyWait = busyWaitMs(job.jobId);
  for (let attempt = 0; ; attempt++) {
    // From here the time of the run counts, without the waits before it: the last such line of a job is its real start.
    const allowed = () => logger.info('Agent job runs now', { jobId: job.jobId, kind: job.kind, workspaceId: job.workspaceId });
    const name = `check the caps before run${names}`;
    const caps = await waitForCaps({ job, step, limiter, waits, name, checks, deadline, allowed });
    if (caps) return { capsRefused: caps, sent: attempt > 0 };
    // The wait for the place can be long: the job is looked at again just before each start.
    if (again && !(await step.do(`look at the job before run again ${attempt}`, again.wanted)))
      return { answer: { status: 'not-started', error: 'not wanted any more' }, at: new Date().toISOString() };
    progress.agentStarted = true;
    const { answer, at } = await step.do(`run the job${names} ${attempt}`, AGENT_STEP, async () => ({
      answer: jobRunAnswerOf(await runner.runJob(job.workspaceId, job.jobId, prompt, schema, ...(again ? [again.model] : []))),
      at: new Date().toISOString(),
    }));
    const wake = Date.parse(at) + busyWait;
    if (answer.status !== 'busy' || (attempt + 1) * busyWait > BUSY_LIMIT_MS || (again && wake > again.until)) return { answer, at };
    deadline ??= Date.parse(at) + CAP_WAIT_AFTER_RUN_MS;
    await sleepUntil(step, `wait for the sandbox${names} ${attempt}`, wake);
  }
}

type SecondTry = { model: JobModel; why: string; cut: boolean };

/** Whether a failed run is followed by one more, and why. */
function secondTryOf(
  job: AgentJobParams,
  { busyModel, begunModel, cutModel }: Exclude<JobRunAnswer, { status: 'done' }>,
): SecondTry | null {
  if (busyModel) return { model: busyModel, why: `${busyModel.provider} was busy`, cut: false };
  // The daily review only reads before its answer, so a second run repeats nothing that a person sees.
  if (begunModel && job.kind === 'daily-review') return { model: begunModel, why: `${begunModel.provider} was busy or down`, cut: false };
  if (cutModel && REPORTS.has(job.kind)) return { model: cutModel, why: 'cut off by a restart', cut: true };
  return null;
}

/**
 * The second and last run of a job whose first one found its model busy (`busyModel`, `begunModel`) or was cut off (`cutModel`). It waits in
 * the Workflow, holds no sandbox meanwhile, and goes on after a new version of the Worker. Before it, all is asked again: the job
 * (`mayRunAgain`), its input, the caps, and in the object the model and the token limit of the workspace. Null: it did not run, and the first
 * answer counts.
 */
async function runOnceMore({
  job,
  step,
  ports,
  waits,
  first,
  schema,
}: {
  job: AgentJobParams;
  step: JobWorkflowStep;
  ports: JobPorts;
  waits: CapWaits;
  first: SecondTry & { at: string };
  schema: JobResultSchema;
}): Promise<{ answer: JobRunAnswer; input: unknown } | null> {
  const { model, why, cut } = first;
  const at = Date.parse(first.at);
  const wake = at + (cut ? CUT_WAIT_MS : BUSY_MODEL_WAIT_MS) + spreadMs(job.jobId);
  await sleepUntil(step, cut ? 'wait after the restart' : 'wait for the busy model', wake);
  const wanted = () => ports.mayRunAgain(job, model, cut);
  const run = async (): Promise<{ answer: JobRunAnswer; input: unknown } | string> => {
    const prepared = await step.do('build the prompt again', async () => ((await wanted()) ? ports.prepare(job) : null));
    if (!prepared) return 'not wanted any more';
    if ('refused' in prepared) return 'its input is too large';
    if ('empty' in prepared) return { answer: { status: 'done', result: prepared.empty }, input: prepared.input };
    const ran = await runInSandbox({
      job,
      step,
      progress: { agentStarted: true },
      runner: ports.runner,
      limiter: ports.limiter,
      waits,
      logger: ports.logger,
      prompt: prepared.prompt,
      schema,
      again: { model, until: at + SECOND_RUN_WITHIN_MS, wanted },
    });
    if ('capsRefused' in ran) return 'a limit of the workspace';
    // It never ran: the text of the first run says what happened.
    if (ran.answer.status === 'busy' || ran.answer.status === 'not-started') return ran.answer.status;
    return { answer: ran.answer, input: prepared.input };
  };
  const second = await run();
  const result = typeof second === 'string' ? second : second.answer.status;
  await step.do('log the second run', async () => {
    const { workspaceId, jobId, kind } = job;
    ports.logger.info('Second try of a report', { workspaceId, jobId, kind, reason: why, result });
  });
  return typeof second === 'string' ? null : second;
}

/**
 * The Durable Object's answer, checked: it comes from another Worker. Any other shape is a failed run (the agent may
 * have run: the run is not asked for again).
 */
export function jobRunAnswerOf(answer: unknown): JobRunAnswer {
  const value = answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
  if (value.status === 'done' && 'result' in value) return { status: 'done', result: value.result };
  if ((value.status === 'failed' || value.status === 'not-started' || value.status === 'busy') && typeof value.error === 'string')
    return {
      status: value.status,
      error: value.error.slice(0, 500),
      ...(value.plain === true ? { plain: true as const } : {}),
      ...(isJobModel(value.busyModel) ? { busyModel: { provider: value.busyModel.provider, model: value.busyModel.model } } : {}),
      ...(isJobModel(value.begunModel) ? { begunModel: { provider: value.begunModel.provider, model: value.begunModel.model } } : {}),
      ...(isJobModel(value.cutModel) ? { cutModel: { provider: value.cutModel.provider, model: value.cutModel.model } } : {}),
    };
  return { status: 'failed', error: 'The workspace object answered the job in another shape' };
}

const isJobModel = (value: unknown): value is JobModel => {
  const { provider, model } = (value ?? {}) as Record<string, unknown>;
  return ['claude', 'codex', 'gemini'].includes(provider as string) && (model === null || typeof model === 'string');
};

/**
 * The finished job as core stores it, from the sandbox's answer, checked as madison-agentd checks it: text and lists
 * cut to the schema's limits (`fitJobResult`), the result's shape (core's job contract, where madison-agentd runs Ajv on
 * the same schema), then the rules against the input (`checkJobConsistency`, which reshapes what it reads, so it runs
 * only on a result of the right shape). An answer that breaks them is a failed job with `invalid_result`, which the store
 * closes without writing anything. Core's contract is a little more lenient than Ajv: it drops keys the schema does not
 * name and fills a few defaults, where Ajv refuses. That only matters for an answer the CLI did not hold to the schema
 * (Gemini's), and what it stores is still of the right shape.
 */
export function agentJobOf({
  job,
  input,
  result,
  now,
  logger,
}: {
  job: AgentJobParams;
  input: unknown;
  result: unknown;
  now: Date;
  logger: Pick<RunLogger, 'info' | 'warn'>;
}): AgentJob {
  const base = { id: job.jobId, kind: job.kind, params: job.params, costUsd: null, finishedAt: now.toISOString() };
  const invalid = (message: string): AgentJob => ({ ...base, status: 'failed', result: null, error: { code: 'invalid_result', message } });
  const context = { jobId: job.jobId, kind: job.kind, workspaceId: job.workspaceId };
  const fitted = fitJobResult(job.kind, result);
  if (fitted.trimmed.length > 0)
    logger.warn('Agent job result trimmed to the schema limits', { ...context, trimmed: fitted.trimmed.join(', ') });
  const value = fitted.result;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('the answer is not a JSON object');
  const record = value as Record<string, unknown>;
  const shape = jobResultSchema.safeParse({ kind: job.kind, result: record });
  if (!shape.success) {
    const issue = shape.error.issues[0];
    const at = issue?.path.slice(1).join('.') || 'result';
    return invalid(`agent output did not match the ${job.kind} schema: ${at} ${issue?.message ?? 'is invalid'}`);
  }
  const inconsistent = checkJobConsistency(job.kind, input, record, (message) => logger.info(`Agent job: ${message}`, context));
  if (inconsistent) return invalid(`agent output does not fit the ${job.kind} input: ${inconsistent}`);
  return { ...base, status: 'succeeded', result: record, error: null };
}

const LOGGED_BY_THE_WORKSPACE = 'what went wrong is in the other line with this id';

/**
 * The `close` of a job's Workflow. `not-accepted` changes only a row still `requested`. `failed` changes only a row
 * still open, in one transaction, so a result that was already stored is never written over.
 */
export function closeJobRow(
  withDb: <T>(workspaceId: string, query: (db: MadisonDb) => Promise<T>) => Promise<T>,
  log: (line: string) => void,
): (job: AgentJobParams, close: JobClose) => Promise<void> {
  return ({ workspaceId, jobId, kind }, { status, error: raw }) => {
    let stored: string | null = null;
    const storeError = () => {
      if (stored !== null) return stored;
      const where = `job ${jobId} (${kind}) of workspace ${workspaceId}`;
      // The workspace Worker logged what happened, and does not know the job: this line has its id and the job.
      const id = errorIdOf(raw);
      if (id) log(`error ${id} ${where}: ${LOGGED_BY_THE_WORKSPACE}`);
      stored = storedJobError({ where, error: raw, log });
      return stored;
    };
    return withDb(workspaceId, async (db) => {
      const error = storeError();
      const now = new Date();
      if (status === 'not-accepted') return markJobNotAccepted(db, { workspaceId, jobId, now, error });
      await db.transaction(async (tx) => {
        if (!(await claimJob(tx, { workspaceId, jobId, status: 'failed' }))) return;
        await finishJob(tx, {
          workspaceId,
          jobId,
          status: 'failed',
          costUsd: null,
          finishedAt: now,
          outcome: { stored: 0, items: 0, skipped: 0, error },
        });
      });
    }).catch((failure: unknown) => {
      // A workspace that is deleted meanwhile has no row to close, and logs nothing. When the database fails, the log still has the job's error.
      if (!isWorkspaceDeleted(failure)) storeError();
      throw failure;
    });
  };
}

/**
 * How long the platform keeps an ended instance, with the job's prompt and result. A delete of the workspace does not reach it: the
 * delete dialog says "a few days" (apps/web/app/(app)/settings/DeleteWorkspaceDialog.tsx).
 */
export const JOB_COPY = { successRetention: '3 days', errorRetention: '3 days' } as const;

/** What starts a Workflow instance: the platform's Workflow binding has it. */
export interface WorkflowStarter {
  create(options: { id: string; params: AgentJobParams; retention: typeof JOB_COPY }): Promise<unknown>;
}

/**
 * The cloud's hand-off of a sweep's job: the job's row first, as madison-agentd's hand-off does, then one Workflow
 * instance with the row's id. When the instance cannot start, the row is closed as not accepted, so the next sweep's
 * gate does not count it as a look at those findings. A workspace with no model key gets no job and no row.
 * `settings` have the key that opens the workspace's choice of a provider.
 */
export function workflowJobHandOff({
  workflow,
  settings,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: {
  workflow: WorkflowStarter;
  settings: Record<string, string | undefined>;
  sleep?: (ms: number) => Promise<void>;
}): JobHandOff {
  return async ({ db, request, config, now, logger }) => {
    const { kind, params, sweepId, reason, candidates } = request;
    const { workspaceId, customerId } = config;
    const jobId = newDatabaseId();
    const storeRow = async () => {
      if ((await readModelState(db, workspaceId, { settings })) === 'none') return false;
      await insertJob(db, { id: jobId, workspaceId, customerId, kind, sweepId, params, reason, candidates, requestedAt: now });
      return true;
    };
    // The sweep is stored and does not run again: without this row nobody would know of its review.
    const stored = await storeRow()
      .catch(() => sleep(HAND_OFF_AGAIN_MS).then(storeRow))
      .catch(() => sleep(3 * HAND_OFF_AGAIN_MS).then(storeRow));
    if (!stored) {
      logger.info('No review: the workspace has no model key. The checks go on without it', { kind, sweepId, workspaceId, customerId });
      return;
    }
    const context = { kind, jobId, sweepId, reason, workspaceId, customerId };
    try {
      await workflow.create({
        id: jobId,
        params: { workspaceId, customerId, jobId, kind, params },
        retention: JOB_COPY,
      });
      logger.info('Agent job started', context);
    } catch (error) {
      const raw = `The job's Workflow did not start: ${errorForLog(error)}`;
      const told = storedJobError({ where: `job ${jobId} (${kind})`, error: raw, log: (line) => logger.warn(line, context) });
      await markJobNotAccepted(db, { workspaceId, jobId, now: new Date(), error: told });
    }
  };
}
