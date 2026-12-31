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
const { agentJobOf, busyWaitMs, closeJobRow, jobRunAnswerOf, MAX_CAP_STALLS, runAgentJobWorkflow, spreadMs, workflowJobHandOff } =
  await import('./jobs');
type Ports = Parameters<typeof runAgentJobWorkflow>[0]['ports'];

const job = { workspaceId: 'acme', customerId: '111', jobId: 'job000000000000000000001', kind: 'hourly-triage' as const, params: {} };
const TRIAGE = { summary: 'Nothing new.', findings: [], feedItems: [], notes: [] };
const START = new Date('2026-12-21T10:00:00Z');
const HOUR = 60 * 60 * 1000;
const STORED = { applied: true as const, kind: 'hourly-triage' as const, stored: 0, confirmed: 0, items: 0, notes: 0 };

/**
 * A Workflow step that runs each callback once, sends its result through JSON as the platform stores it, and refuses a
 * name used twice (it would replay the first step's result). `sleepUntil` moves the clock to the wake time, and
 * throws for a time in the past, as the platform.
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
      if (at.getTime() <= Date.now()) throw new Error('the sleep ends in the past');
      vi.setSystemTime(at);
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
    mayRunAgain: vi.fn(async () => true),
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
    expect(vi.mocked(ports.logger.info).mock.calls).toEqual([
      ['Agent job runs now', { jobId: job.jobId, kind: job.kind, workspaceId: job.workspaceId }],
      ['Agent job stored', expect.objectContaining({ jobId: job.jobId, applied: true })],
    ]);
    expect(ports.close).not.toHaveBeenCalled();
  });

  describe('a run that found its model busy', () => {
    const model = { provider: 'gemini' as const, model: null };
    const busy = { status: 'failed' as const, error: 'Google is busy with this model. (Error ID: ABCD2345)', busyModel: model };
    const done = { status: 'done' as const, result: TRIAGE };
    const answers = (...list: object[]) => ({ runJob: vi.fn(async () => (list.length > 1 ? list.shift()! : list[0]!) as never) });
    const closedWithFirst = { status: 'closed', close: { status: 'failed', error: busy.error } };
    const lineOf = (ports: Ports) => vi.mocked(ports.logger.info).mock.calls.filter(([text]) => text === 'Second try of a report');

    it('runs a daily review once more that had begun, with the same model, and no other kind of job', async () => {
      const begun = { status: 'failed' as const, error: busy.error, begunModel: model };
      const review = { ...job, kind: 'daily-review' as const, params: { date: '2026-12-21' } };
      const ports = fakePorts({ runner: answers(begun, begun) });
      const { step, wakes } = fakeStep();
      expect(await runAgentJobWorkflow({ job: review, step, ports })).toEqual(closedWithFirst);
      // The second one ended in the same way: there is no third.
      expect(vi.mocked(ports.runner.runJob).mock.calls.map((call) => call[4 as never])).toEqual([undefined, model]);
      expect(wakes).toEqual([new Date(START.getTime() + HOUR / 2 + spreadMs(job.jobId))]);
      expect(ports.mayRunAgain).toHaveBeenLastCalledWith(review, model, false);
      // Until then the row waits for a result, so no page says that the review failed.
      expect(ports.close).toHaveBeenCalledOnce();

      const other = fakePorts({ runner: answers(begun, done) });
      expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports: other })).toEqual(closedWithFirst);
      expect(other.runner.runJob).toHaveBeenCalledOnce();
    });

    it('runs once more after half an hour, with a new input and the same model, and stores one result', async () => {
      const inputs = [{ findings: ['old'] }, { findings: [] }];
      const ports = fakePorts({
        runner: answers(busy, done),
        prepare: vi.fn(async () => ({ prompt: 'the prompt', input: inputs.shift() })),
      });
      const { step, names, wakes } = fakeStep();
      expect(await runAgentJobWorkflow({ job, step, ports })).toEqual({ status: 'stored', outcome: STORED });
      expect(wakes).toEqual([new Date(START.getTime() + HOUR / 2 + spreadMs(job.jobId))]);
      const schema = forModel(JOB_KINDS['hourly-triage']!.result);
      expect(vi.mocked(ports.runner.runJob).mock.calls).toEqual([
        ['acme', job.jobId, 'the prompt', schema],
        ['acme', job.jobId, 'the prompt', schema, model],
      ]);
      expect(ports.mayRunAgain).toHaveBeenCalledTimes(2);
      expect(ports.mayRunAgain).toHaveBeenLastCalledWith(job, model, false);
      expect(ports.store).toHaveBeenCalledOnce();
      expect(ports.close).not.toHaveBeenCalled();
      expect(names.slice(3)).toEqual([
        'run the job 0',
        'wait for the busy model',
        'build the prompt again',
        'check the caps before run again 0',
        'look at the job before run again 0',
        'run the job again 0',
        'log the second run',
        'store the result',
      ]);
      expect(lineOf(ports)).toEqual([
        [
          'Second try of a report',
          { workspaceId: 'acme', jobId: job.jobId, kind: 'hourly-triage', reason: 'gemini was busy', result: 'done' },
        ],
      ]);
    });

    it('never runs a third time: busy again, the job ends', async () => {
      const ports = fakePorts({ runner: answers(busy) });
      expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports })).toEqual(closedWithFirst);
      expect(ports.runner.runJob).toHaveBeenCalledTimes(2);
      expect(ports.close).toHaveBeenCalledOnce();
      expect(lineOf(ports)[0]![1]).toMatchObject({ result: 'failed' });
    });

    it('is looked at again after each wait for the place: a newer report meanwhile stops it', async () => {
      const taken = { status: 'busy' as const, error: 'Another run of this workspace is going.' };
      const mayRunAgain = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValue(false);
      const ports = fakePorts({ runner: answers(busy, taken, done), mayRunAgain });
      expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports })).toMatchObject({
        status: 'closed',
        close: { status: 'failed' },
      });
      expect(ports.runner.runJob).toHaveBeenCalledTimes(2);
      expect(ports.store).not.toHaveBeenCalled();
    });

    it('does not run again after any other failure', async () => {
      const ports = fakePorts({ runner: answers({ status: 'failed', error: busy.error }) });
      expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports })).toEqual(closedWithFirst);
      expect(ports.runner.runJob).toHaveBeenCalledOnce();
      expect(ports.mayRunAgain).not.toHaveBeenCalled();
    });

    it('ends with the text of the first run when the job is not wanted any more, or its sweep is gone', async () => {
      const off = fakePorts({ runner: answers(busy, done), mayRunAgain: vi.fn(async () => false) });
      expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports: off })).toEqual(closedWithFirst);
      const prepared = [{ prompt: 'the prompt', input: {} }, null];
      const gone = fakePorts({ runner: answers(busy, done), prepare: vi.fn(async () => prepared.shift()!) });
      expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports: gone })).toEqual(closedWithFirst);
      for (const ports of [off, gone]) {
        expect(ports.runner.runJob).toHaveBeenCalledOnce();
        expect(lineOf(ports)[0]![1]).toMatchObject({ result: 'not wanted any more' });
      }
    });

    it('asks the caps again, waits for one that opens soon, and gives up on one that opens tomorrow', async () => {
      const cap = (inMs: number) => ({ allowed: false as const, reason: 'full', retryAt: new Date(Date.now() + inMs) });
      const limits = (...later: Array<() => object>) => {
        let asked = 0;
        return { check: vi.fn(async () => (asked++ < 2 ? { allowed: true } : (later.shift()?.() ?? { allowed: true })) as never) };
      };
      const soon = fakePorts({ runner: answers(busy, done), limiter: limits(() => cap(10 * 60_000)) });
      expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports: soon })).toMatchObject({ status: 'stored' });
      const tomorrow = fakePorts({ runner: answers(busy, done), limiter: limits(() => cap(14 * HOUR)) });
      expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports: tomorrow })).toEqual(closedWithFirst);
      expect(tomorrow.runner.runJob).toHaveBeenCalledOnce();
    });

    it('ends with the text of the first run when the second one never starts: another model, a limit, or a sandbox that stays busy', async () => {
      const other = fakePorts({ runner: answers(busy, { status: 'not-started', error: 'Another model is chosen now.' }) });
      expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports: other })).toEqual(closedWithFirst);
      const held = fakePorts({ runner: answers(busy, { status: 'busy', error: 'Another run.' }) });
      expect(await runAgentJobWorkflow({ job, step: fakeStep().step, ports: held })).toEqual(closedWithFirst);
      // The two jobs one after the other, each at most 80 minutes after its first run: within the time that the page says "waiting".
      expect(Date.now() - START.getTime()).toBeLessThan(2 * 80 * 60_000 + HOUR / 2);
    });

    it('goes on from its stored steps after a new version of the Worker', async () => {
      const stored = new Map<string, string>();
      const steps = (stopAt: string | null) => ({
        do: async (name: string, ...rest: unknown[]) => {
          if (!stored.has(name)) stored.set(name, JSON.stringify({ value: await (rest.at(-1) as () => Promise<unknown>)() }));
          return JSON.parse(stored.get(name)!).value;
        },
        sleepUntil: async (name: string, to: Date) => {
          if (name === stopAt) throw new Error('the Worker was replaced');
          if (to.getTime() <= Date.now()) throw new Error('the sleep ends in the past');
          vi.setSystemTime(to);
        },
      });
      const ports = fakePorts({ runner: answers(busy, done) });
      const cut = steps('wait for the busy model');
      // The platform stops the instance at its sleep; nothing of it is stored.
      await expect(runAgentJobWorkflow({ job, step: cut as never, ports })).rejects.toThrow('replaced');
      stored.delete('close the job after an error');
      expect(await runAgentJobWorkflow({ job, step: steps(null) as never, ports })).toMatchObject({ status: 'stored' });
      expect(ports.runner.runJob).toHaveBeenCalledTimes(2);
      expect(ports.store).toHaveBeenCalledOnce();
    });
  });

  describe('a run that a restart cut off', () => {
    const model = { provider: 'gemini' as const, model: null };
    const cut = { status: 'failed' as const, error: 'The run of this job was cut off (the workspace restarted).', cutModel: model };
    const busy = { status: 'failed' as const, error: 'Google is busy with this model. (Error ID: ABCD2345)', busyModel: model };
    const done = { status: 'done' as const, result: TRIAGE };
    const daily = { ...job, kind: 'daily-review' as const, params: { date: '2026-12-21' } };
    const weekly = { ...job, kind: 'weekly-review' as const, params: { date: '2026-12-21' } };
    const answers = (...list: object[]) => ({ runJob: vi.fn(async () => (list.length > 1 ? list.shift()! : list[0]!) as never) });
    const failedWith = (error: string) => ({ status: 'closed', close: { status: 'failed', error } });
    const item = { campaignId: null, findingIds: [], title: 'All is well', body: '', actions: [], importance: 'low' };
    const report = { noticing: [], fyi: [], watchlist: [], campaigns: [], changes: [] };
    const good = {
      'daily-review': { findings: [], feedItems: [{ kind: 'brief', ...item }], report, notes: [] },
      'weekly-review': { feedItem: { kind: 'weekly', ...item }, report, notes: [] },
    };
    const secondTries = (ports: Ports) => vi.mocked(ports.runner.runJob).mock.calls.filter((call) => call.length === 5);

    it.each([daily, weekly])('runs a $kind once more, five to ten minutes later, and closes nothing before', async (one) => {
      const ports = fakePorts({ runner: answers(cut, { status: 'done', result: good[one.kind] }) });
      const { step, names, wakes } = fakeStep();
      expect(await runAgentJobWorkflow({ job: one, step, ports })).toEqual({ status: 'stored', outcome: STORED });
      expect(wakes).toEqual([new Date(START.getTime() + 5 * 60_000 + spreadMs(job.jobId))]);
      expect(ports.runner.runJob).toHaveBeenCalledTimes(2);
      expect(secondTries(ports).map((call) => call[4 as never])).toEqual([model]);
      expect(ports.mayRunAgain).toHaveBeenLastCalledWith(one, model, true);
      expect(names.slice(3, 9)).toEqual([
        'run the job 0',
        'wait after the restart',
        'build the prompt again',
        'check the caps before run again 0',
        'look at the job before run again 0',
        'run the job again 0',
      ]);
      expect(ports.logger.info).toHaveBeenCalledWith(
        'Second try of a report',
        expect.objectContaining({ kind: one.kind, reason: 'cut off by a restart', result: 'done' }),
      );
      expect(ports.store).toHaveBeenCalledOnce();
      expect(ports.store).toHaveBeenCalledWith(one, expect.objectContaining({ status: 'succeeded', error: null }));
      expect(ports.close).not.toHaveBeenCalled();
    });

    it('never runs a third time, whichever of the two ended how', async () => {
      for (const [first, second] of [
        [cut, cut],
        [busy, cut],
        [cut, busy],
      ] as const) {
        const ports = fakePorts({ runner: answers(first, second, done) });
        expect(await runAgentJobWorkflow({ job: daily, step: fakeStep().step, ports })).toEqual(failedWith(second.error));
        expect(ports.runner.runJob).toHaveBeenCalledTimes(2);
        expect(ports.close).toHaveBeenCalledOnce();
        expect(ports.store).not.toHaveBeenCalled();
      }
    });

    it('does not run another kind of job once more, nor one whose answer names no model', async () => {
      const audit = { ...job, kind: 'keyword-audit' as const, params: {} };
      const { cutModel: _, ...plain } = cut;
      for (const [one, answer] of [
        [job, cut],
        [audit, cut],
        [daily, plain],
        [daily, { ...plain, cutModel: 'gemini' }],
        [daily, { ...plain, cutModel: { provider: 'other', model: null } }],
      ] as const) {
        const ports = fakePorts({ runner: answers(answer, done) });
        expect(await runAgentJobWorkflow({ job: one, step: fakeStep().step, ports })).toEqual(failedWith(cut.error));
        expect(ports.runner.runJob).toHaveBeenCalledOnce();
        expect(ports.close).toHaveBeenCalledOnce();
      }
    });

    it('ends with the text of the first run when the second one is not wanted, may not start, or a limit is full', async () => {
      let asked = 0;
      const full = { allowed: false as const, reason: 'full', retryAt: new Date(START.getTime() + 14 * HOUR) };
      const cases = [
        fakePorts({ runner: answers(cut, done), mayRunAgain: vi.fn(async () => false) }),
        fakePorts({ runner: answers(cut, { status: 'not-started', error: 'Another model is chosen now.' }) }),
        fakePorts({ runner: answers(cut, done), limiter: { check: vi.fn(async () => (asked++ < 2 ? { allowed: true } : full) as never) } }),
      ];
      for (const ports of cases) {
        vi.setSystemTime(START);
        expect(await runAgentJobWorkflow({ job: daily, step: fakeStep().step, ports })).toEqual(failedWith(cut.error));
        expect(ports.close).toHaveBeenCalledOnce();
      }
    });

    /** The platform's steps over a storage that stays: `stopAt` ends the instance there, before the result of the step is stored. */
    const steps = (stored: Map<string, string>, stopAt: string | null) => ({
      do: async (name: string, ...rest: unknown[]) => {
        if (stored.has(name)) return JSON.parse(stored.get(name)!).value;
        const value = await (rest.at(-1) as () => Promise<unknown>)();
        if (name === stopAt) return new Promise(() => {});
        stored.set(name, JSON.stringify({ value }));
        return JSON.parse(stored.get(name)!).value;
      },
      sleepUntil: async (name: string, to: Date) => {
        if (name === stopAt) return new Promise(() => {});
        if (stored.has(name)) return;
        if (to.getTime() <= Date.now()) throw new Error('the sleep ends in the past');
        vi.setSystemTime(to);
        stored.set(name, '{}');
      },
    });

    it.each([
      'wait after the restart',
      'build the prompt again',
      'check the caps before run again 0',
      'look at the job before run again 0',
      'run the job again 0',
      'log the second run',
      'close the job',
    ])('has one second try and one end when the Workflow starts again at "%s"', async (stopAt) => {
      // As the object: each id runs once, and a later call of it gets the stored answer.
      const kept = new Map<string, object>();
      const runs: string[] = [];
      const runJob = vi.fn(async (_ws: string, id: string, _prompt: string, _schema: object, second?: object) => {
        const own = second ? `${id}_2` : id;
        if (!kept.has(own)) {
          runs.push(own);
          kept.set(own, second ? { status: 'failed', error: 'It failed again.' } : cut);
        }
        return kept.get(own) as never;
      });
      // As the row: it closes once, and a second close changes nothing.
      const row = { status: 'requested', ends: [] as string[] };
      const close = vi.fn(async (_job: unknown, { error }: { error: string }) => {
        if (row.status !== 'requested') return;
        row.status = 'failed';
        row.ends.push(error);
      });
      const ports = fakePorts({ runner: { runJob }, close });
      const stored = new Map<string, string>();
      void runAgentJobWorkflow({ job: daily, step: steps(stored, stopAt) as never, ports });
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(stored.has(stopAt)).toBe(false);
      const end = await runAgentJobWorkflow({ job: daily, step: steps(stored, null) as never, ports });
      expect(end).toEqual(failedWith('It failed again.'));
      expect(runs).toEqual([job.jobId, `${job.jobId}_2`]);
      expect(row.ends).toEqual(['It failed again.']);
    });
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
    for (const limit of [
      'Madison is paused for this workspace because of unusually high use. It starts again at 2026-12-22 00:00 UTC.',
      // The words of older versions.
      'This workspace reached its limit of 20 jobs a day. It starts again at 2026-12-22 00:00 UTC.',
      "You reached Madison's limit (20 job runs per day). It starts again at 2026-12-22 00:00 UTC.",
    ])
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
    // One line for each start: the time of the run counts from the last one, without the waits.
    expect(vi.mocked(ports.logger.info).mock.calls.filter(([text]) => text === 'Agent job runs now')).toHaveLength(3);
    // It asks again soon: a long wait would leave the place empty after a short run.
    const wait = busyWaitMs(job.jobId);
    expect([wait >= 60_000, wait <= 90_000]).toEqual([true, true]);
    expect(wakes.map((wake) => wake.getTime())).toEqual([START.getTime() + wait, START.getTime() + 2 * wait]);

    const always = fakePorts({ runner: { runJob: vi.fn(async () => busy) } });
    const long = fakeStep();
    const from = Date.now();
    expect(await runAgentJobWorkflow({ job, step: long.step, ports: always })).toMatchObject({
      close: { status: 'not-accepted', error: `the workspace's sandbox stayed busy: ${busy.error}` },
    });
    // Two hours in all, with far fewer steps than a Workflow can have.
    expect(Date.now() - from).toBeGreaterThan(2 * HOUR - 2 * wait);
    expect(Date.now() - from).toBeLessThanOrEqual(2 * HOUR);
    expect(long.names.length).toBeLessThan(400);
  });

  it('five reports asked in one minute run one after the other, and the place is never empty for longer than a wait', async () => {
    const RUN_MS = 60_000;
    // The object of a workspace: one run at a time, and each job once.
    const place = { until: 0, runs: [] as Array<{ from: number; id: string }> };
    // Each Workflow has its own time; the one whose time is next goes on.
    const clock = new Map<string, { at: number; go: () => void }>();
    const ids = [1, 2, 3, 4, 5].map((n) => `job00000000000000000000${n}`);
    const next = () => {
      const [first] = [...clock].sort(([, a], [, b]) => a.at - b.at);
      if (!first) return;
      clock.delete(first[0]);
      vi.setSystemTime(Math.max(Date.now(), first[1].at));
      first[1].go();
    };
    const work = ids.map(async (jobId, index) => {
      const sleep = (at: number) => new Promise<void>((go) => clock.set(jobId, { at, go }));
      await sleep(START.getTime() + index * 10_000);
      const { step } = fakeStep();
      const ports = fakePorts({
        runner: {
          runJob: vi.fn(async (_workspaceId: string, id: string) => {
            if (Date.now() < place.until) return { status: 'busy' as const, error: 'Another run of this workspace is going.' };
            place.runs.push({ from: Date.now(), id });
            place.until = Date.now() + RUN_MS;
            await sleep(place.until);
            return { status: 'done' as const, result: TRIAGE };
          }),
        },
      });
      return runAgentJobWorkflow({
        job: { ...job, jobId },
        step: { ...step, sleepUntil: async (_name: string, at: Date) => sleep(at.getTime()) },
        ports,
      });
    });
    let open = true;
    const all = Promise.all(work).finally(() => (open = false));
    while (open) {
      // All that can go on without time has gone on.
      await new Promise((resolve) => setImmediate(resolve));
      next();
    }
    expect((await all).map(({ status }) => status)).toEqual(Array(5).fill('stored'));
    expect(place.runs.map(({ id }) => id).sort()).toEqual(ids);
    const empty = place.runs.slice(1).map(({ from }, index) => from - place.runs[index]!.from - RUN_MS);
    expect(Math.min(...empty)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...empty)).toBeLessThanOrEqual(90_000);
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

  it('goes on when a restart took longer than the wait for the sandbox: a sleep in the past would end the job', async () => {
    const taken = { status: 'busy' as const, error: 'Another run of this workspace is going.' };
    const runJob = vi.fn().mockResolvedValueOnce(taken).mockResolvedValue({ status: 'done', result: TRIAGE });
    const { step } = fakeStep();
    const slow = {
      ...step,
      do: async <T>(name: string, ...rest: [() => Promise<T>] | [unknown, () => Promise<T>]) => {
        const value = await step.do(name, ...(rest as [() => Promise<T>]));
        if (name === 'run the job 0') vi.setSystemTime(Date.now() + HOUR);
        return value;
      },
    };
    expect(await runAgentJobWorkflow({ job, step: slow, ports: fakePorts({ runner: { runJob } }) })).toMatchObject({ status: 'stored' });
    expect(runJob).toHaveBeenCalledTimes(2);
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

  it('keeps an answer that reviews a finding twice, with the first review, and says it in the log', () => {
    const findingId = '65f0000000000000000000f1';
    const review = { findingId, important: false, verdict: 'noise', confidence: 0.9, cause: 'c', explanation: 'e', proposedFix: null };
    const out = of({ ...TRIAGE, findings: [review, { ...review, explanation: 'other' }] }, { findings: [{ id: findingId }] });
    expect(out).toMatchObject({ status: 'succeeded', error: null, result: { findings: [review] } });
    expect(logger.info).toHaveBeenCalledWith(
      `Agent job: findings[1]: dropped, finding ${findingId} is reviewed twice, and differs from the first`,
      expect.objectContaining({ kind: 'hourly-triage' }),
    );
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
  it('gives a line with the job to an error that the workspace Worker logged, with the same id', async () => {
    const lines = vi.fn();
    const error = 'Madison did not answer. (Error ID: ABCDEFGH)';
    const down = () => Promise.reject(new Error('no connection'));
    await expect(closeJobRow(down, lines)(job, { status: 'failed', error })).rejects.toThrow('no connection');
    // scripts/cloud/log-words.test.mjs reads this form.
    expect(lines.mock.calls).toEqual([
      [`error ABCDEFGH job ${job.jobId} (${job.kind}) of workspace acme: what went wrong is in the other line with this id`],
    ]);
  });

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

  it('writes one line when it closes the row of a job whose error has an id', async () => {
    const lines = vi.fn();
    h.claimJob.mockResolvedValueOnce(true);
    await closeJobRow(withDb, lines)(job, { status: 'failed', error: 'Madison did not answer. (Error ID: ABCDEFGH)' });
    expect(lines).toHaveBeenCalledTimes(1);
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
