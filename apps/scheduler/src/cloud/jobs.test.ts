import { forModel, JOB_KINDS } from '@madison/jobs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  insertJob: vi.fn(),
  markJobNotAccepted: vi.fn(),
  claimJob: vi.fn(),
  finishJob: vi.fn(),
  readModelState: vi.fn(),
}));
vi.mock('@madison/core/madison/setup/model-state', () => ({ readModelState: h.readModelState }));
vi.mock('@madison/core/madison/repositories/agent-jobs.repository', () => ({
  insertJob: h.insertJob,
  markJobNotAccepted: h.markJobNotAccepted,
  claimJob: h.claimJob,
  finishJob: h.finishJob,
}));

const { jobErrorText } = await import('@madison/core/madison/stored-errors');
const { agentJobOf, closeJobRow, jobRunAnswerOf, MAX_BUSY_WAITS, MAX_CAP_STALLS, runAgentJobWorkflow, spreadMs, workflowJobHandOff } =
  await import('./jobs');
type Ports = Parameters<typeof runAgentJobWorkflow>[0]['ports'];

const job = { workspaceId: 'acme', customerId: '111', jobId: 'job000000000000000000001', kind: 'hourly-triage' as const, params: {} };
const TRIAGE = { summary: 'Nothing new.', findings: [], feedItems: [], notes: [] };
const START = new Date('2026-12-21T10:00:00Z');
const HOUR = 60 * 60 * 1000;
const STORED = { applied: true as const, kind: 'hourly-triage' as const, stored: 0, confirmed: 0, items: 0, notes: 0 };

/**
 * A Workflow step that runs each callback once, sends its result through JSON as the platform stores it, and refuses a
 * name used twice (it would replay the first step's result). `sleepUntil` moves the clock to the wake time.
 */
function fakeStep() {
  const names: string[] = [];
  const configs: Record<string, unknown> = {};
  const wakes: Date[] = [];
  const step = {
    do: async <T>(name: string, ...rest: [() => Promise<T>] | [unknown, () => Promise<T>]) => {
      if (names.includes(name)) throw new Error(`step name used twice: ${name}`);
      names.push(name);
      const callback = rest.length === 1 ? rest[0] : rest[1];
      if (rest.length === 2) configs[name] = rest[0];
      const value = await callback();
      return (value === undefined ? value : JSON.parse(JSON.stringify(value))) as T;
    },
    sleepUntil: async (name: string, at: Date) => {
      if (names.includes(name)) throw new Error(`step name used twice: ${name}`);
      names.push(name);
      wakes.push(at);
      if (at.getTime() > Date.now()) vi.setSystemTime(at);
    },
  };
  return { step, names, configs, wakes };
}

/** Ports that allow, build a prompt, run to `TRIAGE` and store; each can be replaced. */
function fakePorts(over: Partial<Ports> = {}) {
  const ports = {
    limiter: { check: vi.fn(async () => ({ allowed: true as const })) },
    runner: { runJob: vi.fn(async () => ({ status: 'done' as const, result: TRIAGE })) },
    prepare: vi.fn(async () => ({ prompt: 'the prompt', input: { findings: [] } })),
    store: vi.fn(async () => STORED),
    close: vi.fn(async () => undefined),
    logger: { info: vi.fn(), warn: vi.fn() },
    ...over,
  };
  return ports as typeof ports & Ports;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
});
afterEach(() => vi.useRealTimers());

describe('runAgentJobWorkflow', () => {
  it("asks the caps, builds the prompt, runs the job with the kind's schema once, and stores the answer", async () => {
    const ports = fakePorts();
    const { step, names, configs } = fakeStep();
    expect(await runAgentJobWorkflow({ job, step, ports })).toEqual({ status: 'stored', outcome: STORED });
    expect(ports.limiter.check).toHaveBeenCalledWith({ workspaceId: 'acme', action: 'job', now: START });
    expect(ports.prepare).toHaveBeenCalledWith(job);
    expect(ports.runner.runJob).toHaveBeenCalledWith('acme', job.jobId, 'the prompt', forModel(JOB_KINDS['hourly-triage']!.result));
    expect(ports.store).toHaveBeenCalledWith(job, {
      id: job.jobId,
      kind: 'hourly-triage',
      params: {},
      status: 'succeeded',
      result: TRIAGE,
      error: null,
      costUsd: null,
      finishedAt: START.toISOString(),
    });
    expect(names).toEqual(['check the caps 0', 'build the prompt', 'check the caps before run 0', 'run the job 0', 'store the result']);
    // A retry of the run reads the Durable Object's stored answer: the agent never runs twice.
    expect(configs['run the job 0']).toEqual({ retries: { limit: 2, delay: 60_000 }, timeout: '30 minutes' });
    expect(ports.logger.info).toHaveBeenCalledWith('Agent job stored', expect.objectContaining({ jobId: job.jobId, applied: true }));
    expect(ports.close).not.toHaveBeenCalled();
  });

  it('stores the answer to an input with nothing to judge without a run', async () => {
    const empty = { ...TRIAGE, summary: 'No candidates.' };
    const ports = fakePorts({ prepare: vi.fn(async () => ({ empty, input: {} })) });
    const { step, names } = fakeStep();
    expect(await runAgentJobWorkflow({ job, step, ports })).toEqual({ status: 'stored', outcome: STORED });
    expect(ports.runner.runJob).not.toHaveBeenCalled();
    expect(ports.store).toHaveBeenCalledWith(job, expect.objectContaining({ status: 'succeeded', result: empty }));
    expect(names).toEqual(['check the caps 0', 'build the prompt', 'store the result']);
  });

  it('closes the row as not accepted when the job or its sweep is gone, or the kind is unknown, without a run', async () => {
    const gone = fakePorts({ prepare: vi.fn(async () => null) });
    expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports: gone })).toEqual({
      status: 'closed',
      close: { status: 'not-accepted', error: 'the job or its sweep is gone' },
    });
    expect(gone.close).toHaveBeenCalledWith(job, { status: 'not-accepted', error: 'the job or its sweep is gone' });
    expect(gone.runner.runJob).not.toHaveBeenCalled();

    const odd = fakePorts();
    const unknown = { ...job, kind: 'monthly-review' as never };
    expect(await runAgentJobWorkflow({ job: unknown, step: fakeStep().step, ports: odd })).toMatchObject({
      close: { status: 'not-accepted', error: 'unknown job kind "monthly-review"' },
    });
    expect(odd.limiter.check).not.toHaveBeenCalled();
  });

  it('closes the row as failed, without a run, for an input too large to review, as madison-agentd refuses it', async () => {
    const ports = fakePorts({ prepare: vi.fn(async () => ({ refused: 'the hourly-triage input is too large to review' })) });
    expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports })).toEqual({
      status: 'closed',
      close: { status: 'failed', error: 'the hourly-triage input is too large to review' },
    });
    expect(ports.runner.runJob).not.toHaveBeenCalled();
  });

  it('closes the row as not accepted when the object answers that the agent never ran', async () => {
    const answer = { status: 'not-started' as const, error: 'The sandbox did not start.' };
    const ports = fakePorts({ runner: { runJob: vi.fn(async () => answer) } });
    expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports })).toEqual({
      status: 'closed',
      close: { status: 'not-accepted', error: 'the job did not start: The sandbox did not start.' },
    });
    expect(ports.runner.runJob).toHaveBeenCalledTimes(1);
    expect(ports.store).not.toHaveBeenCalled();
  });

  it('keeps the words of a limit that the workspace object gives, and a text with an error id', async () => {
    const closeOf = async (answer: { status: 'failed' | 'not-started'; error: string; plain?: true }) => {
      const ports = fakePorts({ runner: { runJob: vi.fn(async () => answer) } });
      const end = await runAgentJobWorkflow({ job, step: fakeStep().step, ports });
      return end.status === 'closed' ? jobErrorText(end.close.error) : end.status;
    };
    const limit = 'Limit reached (30 job runs per day), try again tomorrow.';
    expect(await closeOf({ status: 'not-started', error: limit, plain: true })).toBe(limit);
    expect(await closeOf({ status: 'failed', error: 'The job took longer than 15 minutes and was stopped.', plain: true })).toBe(
      'The job took longer than 15 minutes and was stopped.',
    );
    const told = 'Madison could not run the job. (Error ID: ABCD2345)';
    expect(await closeOf({ status: 'not-started', error: told })).toBe(told);
    expect(await closeOf({ status: 'failed', error: 'spawn /app/x ENOENT' })).toMatch(
      /^The job did not finish, and Madison does not know why\./,
    );
  });

  it('closes the row as failed when the run fails, or answers in another shape', async () => {
    const failed = fakePorts({ runner: { runJob: vi.fn(async () => ({ status: 'failed' as const, error: 'out of time' })) } });
    expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports: failed })).toEqual({
      status: 'closed',
      close: { status: 'failed', error: 'out of time' },
    });
    expect(failed.store).not.toHaveBeenCalled();
    const odd = fakePorts({ runner: { runJob: vi.fn(async () => ({ status: 'ok' }) as never) } });
    expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports: odd })).toMatchObject({
      close: { status: 'failed', error: 'The workspace object answered the job in another shape' },
    });
  });

  it('waits while a chat holds the sandbox and asks again, and ends as not accepted when it stays busy', async () => {
    const busy = { status: 'busy' as const, error: 'Another run of this workspace is going.' };
    const runJob = vi.fn().mockResolvedValueOnce(busy).mockResolvedValueOnce(busy).mockResolvedValue({ status: 'done', result: TRIAGE });
    const ports = fakePorts({ runner: { runJob } });
    const { step, names, wakes } = fakeStep();
    expect(await runAgentJobWorkflow({ job, step, ports })).toMatchObject({ status: 'stored' });
    expect(names).toEqual([
      'check the caps 0',
      'build the prompt',
      'check the caps before run 0',
      'run the job 0',
      'wait for the sandbox 0',
      'check the caps before run 1',
      'run the job 1',
      'wait for the sandbox 1',
      'check the caps before run 2',
      'run the job 2',
      'store the result',
    ]);
    expect(wakes[0]!.getTime()).toBe(START.getTime() + 10 * 60 * 1000 + spreadMs(job.jobId));

    const always = fakePorts({ runner: { runJob: vi.fn(async () => busy) } });
    expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports: always })).toMatchObject({
      close: { status: 'not-accepted', error: `the workspace's sandbox stayed busy: ${busy.error}` },
    });
    expect(always.runner.runJob).toHaveBeenCalledTimes(MAX_BUSY_WAITS);
  });

  it('closes the row as failed when the store leaves it open, and leaves a row the store closed', async () => {
    const refused = fakePorts({ store: vi.fn(async () => ({ applied: false as const, reason: 'invalid-job' as const })) });
    expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports: refused })).toMatchObject({
      close: { status: 'failed', error: 'the result was not stored: invalid-job' },
    });
    const invalid = { applied: false as const, reason: 'invalid-result' as const };
    const closedByStore = fakePorts({ store: vi.fn(async () => invalid) });
    expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports: closedByStore })).toEqual({ status: 'stored', outcome: invalid });
    expect(closedByStore.close).not.toHaveBeenCalled();
  });

  it('closes the row and fails the Workflow when a step fails for good: as failed once the agent may have run', async () => {
    const lost = fakePorts({ runner: { runJob: vi.fn(async () => Promise.reject(new Error('object reset'))) } });
    await expect(runAgentJobWorkflow({ job, step: fakeStep().step, ports: lost })).rejects.toThrow('object reset');
    expect(lost.close).toHaveBeenCalledWith(job, { status: 'failed', error: "The job's Workflow failed: object reset" });

    const early = fakePorts({ prepare: vi.fn(async () => Promise.reject(new Error('database down'))) });
    await expect(runAgentJobWorkflow({ job, step: fakeStep().step, ports: early })).rejects.toThrow('database down');
    expect(early.close).toHaveBeenCalledWith(job, { status: 'not-accepted', error: "The job's Workflow failed: database down" });

    // The close fails too: the Workflow shows the first error.
    const both = fakePorts({
      prepare: vi.fn(async () => Promise.reject(new Error('first'))),
      close: vi.fn(async () => Promise.reject(new Error('second'))),
    });
    await expect(runAgentJobWorkflow({ job, step: fakeStep().step, ports: both })).rejects.toThrow('first');
  });
});

describe('the caps of a job', () => {
  const refused = (retryAt?: Date) => ({ allowed: false as const, reason: 'Paused', ...(retryAt ? { retryAt } : {}) });
  const midnight = new Date('2026-12-22T00:00:00Z');

  it('sleeps until the time a refusal names, plus the spread of the job, then runs', async () => {
    const check = vi.fn().mockResolvedValueOnce(refused(midnight)).mockResolvedValue({ allowed: true });
    const ports = fakePorts({ limiter: { check } });
    const { step, names, wakes } = fakeStep();
    expect(await runAgentJobWorkflow({ job, step, ports })).toMatchObject({ status: 'stored' });
    expect(names.slice(0, 3)).toEqual(['check the caps 0', 'wait for the cap 0', 'check the caps 1']);
    expect(wakes).toEqual([new Date(midnight.getTime() + spreadMs(job.jobId))]);
  });

  it('waits out a kill switch, refused until each next 00:00 UTC, when it is off again by the third night', async () => {
    const nextMidnight = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    // On until 08:00 two days on: refused at the start and after the first two midnights; open after the third.
    const off = new Date('2026-12-23T08:00:00Z');
    const check = vi.fn(async ({ now }: { now: Date }) => (now < off ? refused(nextMidnight(now)) : { allowed: true as const }));
    const ports = fakePorts({ limiter: { check } });
    const { step, wakes } = fakeStep();
    expect(await runAgentJobWorkflow({ job, step, ports })).toMatchObject({ status: 'stored' });
    expect(wakes.map((wake) => wake.toISOString().slice(0, 10))).toEqual(['2026-12-22', '2026-12-23', '2026-12-24']);
  });

  it('a kill switch that stays on ends the job after the third night', async () => {
    const nextMidnight = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    const check = vi.fn(async ({ now }: { now: Date }) => refused(nextMidnight(now)));
    const ports = fakePorts({ limiter: { check } });
    expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports })).toMatchObject({ close: { status: 'not-accepted' } });
    expect(check).toHaveBeenCalledTimes(MAX_CAP_STALLS + 1);
  });

  it('sleeps towards a time more than a day off in parts of a day, and a part is not a stall', async () => {
    const far = new Date(START.getTime() + 3 * 24 * HOUR + HOUR);
    const check = vi.fn(async ({ now }: { now: Date }) => (now < far ? refused(far) : { allowed: true as const }));
    const ports = fakePorts({ limiter: { check } });
    const { step, wakes } = fakeStep();
    expect(await runAgentJobWorkflow({ job, step, ports })).toMatchObject({ status: 'stored' });
    expect(wakes.length).toBeGreaterThan(MAX_CAP_STALLS);
    for (const [i, wake] of wakes.entries())
      if (i > 0) expect(wake.getTime() - wakes[i - 1]!.getTime()).toBeLessThanOrEqual(24 * HOUR + 5 * 60 * 1000);
  });

  it('ends as not accepted after a cap stays shut past the times it named, or names none', async () => {
    // Each refusal names the next hour: every check after the first comes when that hour has come.
    const check = vi.fn(async ({ now }: { now: Date }) => refused(new Date(now.getTime() + HOUR)));
    const ports = fakePorts({ limiter: { check } });
    expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports })).toMatchObject({
      close: { status: 'not-accepted', error: 'a cap of the workspace: Paused' },
    });
    expect(check).toHaveBeenCalledTimes(MAX_CAP_STALLS + 1);
    expect(ports.runner.runJob).not.toHaveBeenCalled();

    const never = fakePorts({ limiter: { check: vi.fn(async () => refused()) } });
    expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports: never })).toMatchObject({
      close: { status: 'not-accepted', error: 'a cap of the workspace: Paused' },
    });
    expect(never.limiter.check).toHaveBeenCalledTimes(1);
  });

  it('a job the caps refuse just before its run never reaches runJob', async () => {
    const check = vi.fn().mockResolvedValueOnce({ allowed: true }).mockResolvedValue(refused());
    const ports = fakePorts({ limiter: { check } });
    const { step, names } = fakeStep();
    expect(await runAgentJobWorkflow({ job, step, ports })).toEqual({
      status: 'closed',
      close: { status: 'not-accepted', error: 'a cap of the workspace: Paused' },
    });
    expect(ports.runner.runJob).not.toHaveBeenCalled();
    expect(names).toEqual(['check the caps 0', 'build the prompt', 'check the caps before run 0', 'close the job']);
  });

  it('asks the caps just before every runJob, also after a wait for the sandbox', async () => {
    const calls: string[] = [];
    const check = vi.fn(async () => (calls.push('check'), { allowed: true as const }));
    const busy = { status: 'busy' as const, error: 'Another run of this workspace is going.' };
    const runJob = vi.fn(
      async () => (calls.push('runJob'), runJob.mock.calls.length === 1 ? busy : { status: 'done' as const, result: TRIAGE }),
    );
    const ports = fakePorts({ limiter: { check }, runner: { runJob } });
    expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports })).toMatchObject({ status: 'stored' });
    expect(calls).toEqual(['check', 'check', 'runJob', 'check', 'runJob']);
  });

  it('a refusal just before the run sleeps until its time, then asks again and runs', async () => {
    const check = vi
      .fn()
      .mockResolvedValueOnce({ allowed: true })
      .mockResolvedValueOnce(refused(new Date(START.getTime() + HOUR)))
      .mockResolvedValue({ allowed: true });
    const ports = fakePorts({ limiter: { check } });
    const { step, names, wakes } = fakeStep();
    expect(await runAgentJobWorkflow({ job, step, ports })).toMatchObject({ status: 'stored' });
    expect(names).toEqual([
      'check the caps 0',
      'build the prompt',
      'check the caps before run 0',
      'wait for the cap 0',
      'check the caps before run 1',
      'run the job 0',
      'store the result',
    ]);
    expect(wakes).toEqual([new Date(START.getTime() + HOUR + spreadMs(job.jobId))]);
    expect(ports.runner.runJob).toHaveBeenCalledTimes(1);
  });

  it("a run step the platform runs again only reads the job's answer: a refusal then does not hold it back", async () => {
    // The platform runs a step again after a throw: here once, for the run steps.
    const fake = fakeStep();
    const step = {
      ...fake.step,
      do: async <T>(name: string, ...rest: [() => Promise<T>] | [unknown, () => Promise<T>]) => {
        const callback = rest.length === 1 ? rest[0] : rest[1];
        if (!name.startsWith('run the job')) return fake.step.do(name, callback);
        return fake.step.do(name, rest[0], () => callback().catch(callback));
      },
    };
    const check = vi.fn().mockResolvedValueOnce({ allowed: true }).mockResolvedValueOnce({ allowed: true }).mockResolvedValue(refused());
    const runJob = vi.fn().mockRejectedValueOnce(new Error('the call was lost')).mockResolvedValue({ status: 'done', result: TRIAGE });
    const ports = fakePorts({ limiter: { check }, runner: { runJob } });
    expect(await runAgentJobWorkflow({ job, step, ports })).toMatchObject({ status: 'stored' });
    expect(runJob).toHaveBeenCalledTimes(2);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('a refusal after a run went out closes the job as failed: the agent may have run', async () => {
    const busy = { status: 'busy' as const, error: 'This job runs now.' };
    const check = vi.fn().mockResolvedValueOnce({ allowed: true }).mockResolvedValueOnce({ allowed: true }).mockResolvedValue(refused());
    const ports = fakePorts({ limiter: { check }, runner: { runJob: vi.fn(async () => busy) } });
    expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports })).toEqual({
      status: 'closed',
      close: { status: 'failed', error: 'a cap of the workspace: Paused' },
    });
    expect(ports.runner.runJob).toHaveBeenCalledTimes(1);
  });

  it("a check that lets the job through clears the last refusal's time, so kept times are not stalls", async () => {
    // Each refusal names a time an hour on, and the check after it allows: every promise is kept.
    const answers = ['refuse', 'allow', 'allow', 'refuse', 'allow', 'refuse', 'allow', 'refuse', 'allow'];
    const check = vi.fn(async () => (answers.shift() === 'refuse' ? refused(new Date(Date.now() + HOUR)) : { allowed: true as const }));
    const busy = { status: 'busy' as const, error: 'Another run of this workspace is going.' };
    const runJob = vi.fn(async () => (runJob.mock.calls.length <= 3 ? busy : { status: 'done' as const, result: TRIAGE }));
    const ports = fakePorts({ limiter: { check }, runner: { runJob } });
    expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports })).toMatchObject({ status: 'stored' });
    expect(runJob).toHaveBeenCalledTimes(4);
    expect(answers).toEqual([]);
  });

  it('after a run went out, a refusal past the 13 days the answer is kept closes the job as failed, without a second run', async () => {
    const own = { status: 'busy' as const, error: 'This job runs now.' };
    const check = vi
      .fn()
      .mockResolvedValueOnce({ allowed: true })
      .mockResolvedValueOnce({ allowed: true })
      .mockResolvedValueOnce(refused(new Date(START.getTime() + 20 * 24 * HOUR)));
    const ports = fakePorts({ limiter: { check }, runner: { runJob: vi.fn(async () => own) } });
    const { step, names } = fakeStep();
    expect(await runAgentJobWorkflow({ job, step, ports })).toEqual({
      status: 'closed',
      close: { status: 'failed', error: 'a cap of the workspace: Paused' },
    });
    expect(ports.runner.runJob).toHaveBeenCalledTimes(1);
    expect(names.filter((name) => name.startsWith('wait for the cap'))).toEqual([]);
  });

  it('a check before the first run that fails for good closes the job as not accepted: no run went out', async () => {
    const check = vi.fn().mockResolvedValueOnce({ allowed: true }).mockRejectedValue(new Error('the limiter is down'));
    const ports = fakePorts({ limiter: { check } });
    await expect(runAgentJobWorkflow({ job, step: fakeStep().step, ports })).rejects.toThrow('the limiter is down');
    expect(ports.close).toHaveBeenCalledWith(job, { status: 'not-accepted', error: "The job's Workflow failed: the limiter is down" });
    expect(ports.runner.runJob).not.toHaveBeenCalled();
  });

  it('after a restart the stored refusal replays: the job never reaches runJob, though the caps now allow', async () => {
    // The platform stores each step's result and, after a restart, runs the code again from the top with them.
    const stored = new Map<string, unknown>();
    const replaying = (crashAt?: string) => ({
      do: async <T>(name: string, ...rest: [() => Promise<T>] | [unknown, () => Promise<T>]) => {
        if (stored.has(name)) return stored.get(name) as T;
        if (name === crashAt) throw new Error('the Worker restarted');
        const value = await (rest.length === 1 ? rest[0] : rest[1])();
        stored.set(name, value === undefined ? value : JSON.parse(JSON.stringify(value)));
        return stored.get(name) as T;
      },
      sleepUntil: async () => undefined,
    });
    const check = vi.fn().mockResolvedValueOnce({ allowed: true }).mockResolvedValueOnce(refused()).mockResolvedValue({ allowed: true });
    const ports = fakePorts({ limiter: { check } });
    await expect(runAgentJobWorkflow({ job, step: replaying('close the job'), ports })).rejects.toThrow('the Worker restarted');
    expect(await runAgentJobWorkflow({ job, step: replaying(), ports })).toEqual({
      status: 'closed',
      close: { status: 'not-accepted', error: 'a cap of the workspace: Paused' },
    });
    expect(check).toHaveBeenCalledTimes(2);
    expect(ports.runner.runJob).not.toHaveBeenCalled();
  });

  it('spreads the wake of the jobs a cap held over five minutes, the same each time for a job', () => {
    const ids = Array.from({ length: 50 }, (_, i) => `job${String(i).padStart(21, '0')}`);
    const spreads = ids.map(spreadMs);
    expect(Math.min(...spreads)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...spreads)).toBeLessThan(5 * 60 * 1000);
    expect(new Set(spreads).size).toBeGreaterThan(40);
    expect(spreadMs(job.jobId)).toBe(spreadMs(job.jobId));
  });
});

describe('agentJobOf', () => {
  const logger = { info: vi.fn(), warn: vi.fn() };
  const of = (result: unknown, input: unknown = { findings: [] }) => agentJobOf({ job, input, result, now: START, logger });

  it('cuts text over the schema limits, as madison-agentd does, and logs what it cut', () => {
    const out = of({ ...TRIAGE, summary: 'word '.repeat(200) });
    expect(out.status).toBe('succeeded');
    expect((out.result as { summary: string }).summary.length).toBeLessThanOrEqual(600);
    expect(logger.warn).toHaveBeenCalledWith(
      'Agent job result trimmed to the schema limits',
      expect.objectContaining({ trimmed: '/summary (1000 > 600 chars)' }),
    );
  });

  it('is a failed job with invalid_result for an answer that is no object, or that does not fit its input', () => {
    for (const odd of [null, 'text', [1, 2]])
      expect(of(odd)).toMatchObject({
        status: 'failed',
        result: null,
        error: { code: 'invalid_result', message: 'the answer is not a JSON object' },
      });
    const review = {
      findingId: '65f0000000000000000000f9',
      important: false,
      verdict: 'noise',
      confidence: 0.9,
      cause: 'c',
      explanation: 'e',
      proposedFix: null,
    };
    expect(of({ ...TRIAGE, findings: [review] })).toMatchObject({
      status: 'failed',
      error: {
        code: 'invalid_result',
        message: 'agent output does not fit the hourly-triage input: findings[0]: finding 65f0000000000000000000f9 is not in the input',
      },
    });
  });

  it("checks the result's shape before the rules, which would reshape it", () => {
    expect(of({ ...TRIAGE, summary: 5 })).toMatchObject({
      status: 'failed',
      error: { code: 'invalid_result', message: expect.stringMatching(/^agent output did not match the hourly-triage schema: summary /) },
    });
    expect(of({ summary: 's' })).toMatchObject({ status: 'failed', error: { code: 'invalid_result' } });
    // Wrong in shape and against the input: the shape is what is reported.
    const stray = {
      findingId: '65f0000000000000000000f9',
      important: false,
      verdict: 'noise',
      confidence: 1,
      cause: 'c',
      explanation: 'e',
      proposedFix: null,
    };
    expect(of({ ...TRIAGE, summary: 5, findings: [stray] })).toMatchObject({
      error: { message: expect.stringMatching(/^agent output did not match the hourly-triage schema: summary /) },
    });
  });

  it('reads the answer of the Durable Object only in its shape', () => {
    expect(jobRunAnswerOf({ status: 'done', result: { a: 1 } })).toEqual({ status: 'done', result: { a: 1 } });
    expect(jobRunAnswerOf({ status: 'busy', error: 'x'.repeat(900) })).toEqual({ status: 'busy', error: 'x'.repeat(500) });
    expect(jobRunAnswerOf({ status: 'not-started', error: 'e' })).toEqual({ status: 'not-started', error: 'e' });
    expect(jobRunAnswerOf({ status: 'failed', error: 'e', plain: true })).toEqual({ status: 'failed', error: 'e', plain: true });
    expect(jobRunAnswerOf({ status: 'failed', error: 'e', plain: 'yes' })).toEqual({ status: 'failed', error: 'e' });
    for (const odd of [null, {}, { status: 'done' }, { status: 'failed' }, { status: 'waiting', approvalId: 'a' }])
      expect(jobRunAnswerOf(odd)).toEqual({ status: 'failed', error: 'The workspace object answered the job in another shape' });
  });
});

describe('closeJobRow', () => {
  it('logs nothing for a job whose workspace is deleted meanwhile: it has no row to close', async () => {
    const quiet = vi.fn();
    const { WorkspaceDeletedError } = await import('@madison/core/db/workspace-deleted');
    const refused = () => Promise.reject(new WorkspaceDeletedError());
    await expect(closeJobRow(refused, quiet)(job, { status: 'failed', error: 'x' })).rejects.toBeInstanceOf(WorkspaceDeletedError);
    expect(quiet).not.toHaveBeenCalled();
  });

  it("logs the job's own error when the database cannot be opened", async () => {
    const lines = vi.fn();
    const down = () => Promise.reject(new Error('no connection'));
    await expect(closeJobRow(down, lines)(job, { status: 'failed', error: 'the agent broke' })).rejects.toThrow('no connection');
    expect(lines).toHaveBeenCalledTimes(1);
    expect(lines.mock.calls[0]![0]).toContain('the agent broke');
  });

  const log = vi.fn();
  const withDb = async <T>(workspaceId: string, query: (db: never) => Promise<T>) =>
    query({ workspaceId, transaction: async (work: (tx: unknown) => Promise<unknown>) => work('tx') } as never);

  it('closes a job the agent never ran as not accepted, if it is still requested', async () => {
    await closeJobRow(withDb, log)(job, { status: 'not-accepted', error: 'a cap of the workspace: suspended' });
    expect(h.markJobNotAccepted).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'acme' }), {
      workspaceId: 'acme',
      jobId: job.jobId,
      now: expect.any(Date),
      error: expect.stringMatching(/^suspended \(Error ID: [A-Z0-9]{8}\)$/),
    });
    expect(h.claimJob).not.toHaveBeenCalled();
  });

  it('closes a job that ran as failed, only while it is open', async () => {
    h.claimJob.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const close = closeJobRow(withDb, log);
    await close(job, { status: 'failed', error: 'out of time' });
    expect(h.claimJob).toHaveBeenCalledWith('tx', { workspaceId: 'acme', jobId: job.jobId, status: 'failed' });
    expect(h.finishJob).toHaveBeenCalledWith('tx', {
      workspaceId: 'acme',
      jobId: job.jobId,
      status: 'failed',
      costUsd: null,
      finishedAt: expect.any(Date),
      outcome: {
        stored: 0,
        items: 0,
        skipped: 0,
        error: expect.stringMatching(/^Madison ran out of time before she finished\. \(Error ID: [A-Z0-9]{8}\)$/),
      },
    });
    // The result was stored first: nothing is written over it.
    h.finishJob.mockClear();
    await close(job, { status: 'failed', error: 'out of time' });
    expect(h.finishJob).not.toHaveBeenCalled();
    expect(h.markJobNotAccepted).not.toHaveBeenCalled();
  });
});

describe('workflowJobHandOff', () => {
  const request = {
    kind: 'daily-review' as const,
    params: { date: '2026-12-21' },
    sweepId: 's1',
    reason: 'scheduled' as const,
    candidates: [],
  };
  const config = { workspaceId: 'acme', customerId: '111' };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), flush: vi.fn() };
  const now = new Date('2026-12-21T06:08:00Z');

  const settings = { MADISON_SECRET_KEY: 'made-up' };
  beforeEach(() => {
    h.readModelState.mockResolvedValue('ready');
  });

  it('writes no row and starts nothing without a model key, with one line and no warning', async () => {
    const workflow = { create: vi.fn(async () => ({})) };
    const handOver = () =>
      workflowJobHandOff({ workflow, settings })({ db: 'db' as never, request: request as never, config: config as never, now, logger });
    logger.info.mockClear();
    logger.warn.mockClear();
    h.readModelState.mockResolvedValue('none');
    await handOver();
    expect(h.readModelState).toHaveBeenCalledWith('db', 'acme', { settings });
    expect(h.insertJob).not.toHaveBeenCalled();
    expect(workflow.create).not.toHaveBeenCalled();
    expect([logger.info.mock.calls.length, logger.warn.mock.calls.length]).toEqual([1, 0]);
    for (const state of ['lost', 'unknown', 'ready']) {
      h.readModelState.mockResolvedValue(state);
      await handOver();
    }
    expect(workflow.create).toHaveBeenCalledTimes(3);
  });

  it("stores the job's row, then starts one Workflow with the row's id", async () => {
    const workflow = { create: vi.fn(async () => ({})) };
    await workflowJobHandOff({ workflow, settings })({
      db: 'db' as never,
      request: request as never,
      config: config as never,
      now,
      logger,
    });
    const [, row] = h.insertJob.mock.calls[0];
    expect(row).toMatchObject({ workspaceId: 'acme', customerId: '111', kind: 'daily-review', sweepId: 's1', requestedAt: now });
    expect(workflow.create).toHaveBeenCalledWith({
      id: row.id,
      params: { workspaceId: 'acme', customerId: '111', jobId: row.id, kind: 'daily-review', params: { date: '2026-12-21' } },
      // The delete dialog says "a few days".
      retention: { successRetention: '3 days', errorRetention: '3 days' },
    });
    expect(h.insertJob.mock.invocationCallOrder[0]).toBeLessThan(workflow.create.mock.invocationCallOrder[0]);
    expect(h.markJobNotAccepted).not.toHaveBeenCalled();
  });

  it('tries again to store the row, always with the same id, and starts one Workflow', async () => {
    const workflow = { create: vi.fn(async () => ({})) };
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    const handOver = () =>
      workflowJobHandOff({ workflow, settings, sleep })({
        db: 'db' as never,
        request: request as never,
        config: config as never,
        now,
        logger,
      });
    h.insertJob.mockClear();
    h.readModelState.mockRejectedValueOnce(new Error('no connection was free'));
    h.insertJob.mockRejectedValueOnce(new Error('the connection was cut'));
    await handOver();
    expect(new Set(h.insertJob.mock.calls.map(([, row]) => row.id)).size).toBe(1);
    expect([h.insertJob.mock.calls.length, workflow.create.mock.calls.length, waits]).toEqual([2, 1, [5_000, 15_000]]);
    h.readModelState.mockRejectedValue(new Error('the database is away'));
    await expect(handOver()).rejects.toThrow('the database is away');
    expect(workflow.create).toHaveBeenCalledOnce();
  });

  it('closes the row as not accepted when the Workflow does not start', async () => {
    const workflow = { create: vi.fn(async () => Promise.reject(new Error('instance limit'))) };
    await workflowJobHandOff({ workflow, settings })({
      db: 'db' as never,
      request: request as never,
      config: config as never,
      now,
      logger,
    });
    const [, row] = h.insertJob.mock.calls[0];
    expect(h.markJobNotAccepted).toHaveBeenCalledWith('db', {
      workspaceId: 'acme',
      jobId: row.id,
      now: expect.any(Date),
      error: expect.stringMatching(/^Madison could not start the job\. Later checks run as planned\. \(Error ID: [A-Z0-9]{8}\)$/),
    });
  });
});
