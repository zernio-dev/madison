import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  refreshAccounts: vi.fn(),
  runScheduled: vi.fn(),
  registerZernioReads: vi.fn(),
  loadZernioKey: vi.fn(),
  withPgDb: vi.fn(),
  retryMissingRules: vi.fn(),
  zone: { name: 'UTC' },
  schedule: { hourly: '7 * * * *' as string | null, daily: '20 6 * * *' as string | null, weekly: '40 6 * * 1' as string | null },
}));
vi.mock('@madison/core/madison/secrets/zernio-key', () => ({ loadZernioKey: h.loadZernioKey }));
vi.mock('./run-scheduled', async (original) => ({
  ...(await original<typeof import('./run-scheduled')>()),
  runScheduled: h.runScheduled,
  registerZernioReads: h.registerZernioReads,
}));
vi.mock('./shared/pg-db', () => ({ withPgDb: h.withPgDb }));
vi.mock('@madison/core/madison/setup/setup-rules', () => ({ retryMissingRules: h.retryMissingRules }));
vi.mock('@madison/core/madison/config', async (original) => ({
  ...(await original<typeof import('@madison/core/madison/config')>()),
  refreshAccounts: h.refreshAccounts,
}));
vi.mock('@madison/core/madison/schedule', async (original) => ({
  ...(await original<typeof import('@madison/core/madison/schedule')>()),
  SWEEP_CRONS: h.schedule,
  get SCHEDULE_TIME_ZONE() {
    return h.zone.name;
  },
}));

import { setStoredZernioKey } from '@madison/core/zernio-api';
import { createNodeLogger, nodeRuntime, onStopSignal, startScheduler, startTimer, type Schedules } from './node';

const schedules: Schedules = { hourly: '7 * * * *', daily: '20 6 * * *', weekly: '40 6 * * 1', routines: '* * * * *' };
const only = (some: Partial<Schedules>): Schedules => ({ hourly: null, daily: null, weekly: null, routines: null, ...some });
const logger = { warn: vi.fn(), error: vi.fn() };
const processEnv = {
  DATABASE_URL: 'postgres://x',
  ZERNIO_STAFF_API_KEY: 'key',
  MADISON_AGENT_URL: 'http://127.0.0.1:8787',
  MADISON_AGENT_TOKEN: 'token',
};
const minutes = (count: number) => vi.advanceTimersByTimeAsync(count * 60_000);
let stops: Array<() => Promise<void>>;
type Run = Parameters<typeof startTimer>[0]['run'];
const start = (options: Partial<Parameters<typeof startTimer>[0]> & { run: Run }) => {
  const timer = startTimer({ schedules, logger, ...options });
  stops.push(timer.stop);
  return timer;
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  // A Monday.
  vi.setSystemTime('2026-12-14T06:05:30Z');
  h.runScheduled.mockResolvedValue(undefined);
  h.registerZernioReads.mockReturnValue({ client: true });
  h.zone.name = 'UTC';
  Object.assign(h.schedule, { hourly: '7 * * * *', daily: '20 6 * * *', weekly: '40 6 * * 1' });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  stops = [];
});
afterEach(async () => {
  await Promise.all(stops.map((stop) => stop()));
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('startTimer', () => {
  it('runs each job on its own cron, with the minute of the tick as now', async () => {
    const run = vi.fn<Run>(async () => {});
    start({ schedules: { ...schedules, routines: null }, run });
    await minutes(60);
    expect(run.mock.calls).toEqual([
      ['hourly', new Date('2026-12-14T06:07:00Z')],
      ['daily', new Date('2026-12-14T06:20:00Z')],
      ['weekly', new Date('2026-12-14T06:40:00Z')],
    ]);
    await minutes(24 * 60);
    expect(run.mock.calls.filter(([job]) => job === 'daily')).toHaveLength(2);
    expect(run.mock.calls.filter(([job]) => job === 'weekly')).toHaveLength(1);
  });

  it('looks for due routines every minute', async () => {
    const run = vi.fn<Run>(async () => {});
    start({ schedules: only({ routines: '* * * * *' }), run });
    await minutes(3);
    expect(run.mock.calls).toEqual(['06:06', '06:07', '06:08'].map((time) => ['routines', new Date(`2026-12-14T${time}:00Z`)]));
  });

  it('never runs a job whose schedule is null', async () => {
    const run = vi.fn<Run>(async () => {});
    const timer = start({ schedules: { ...schedules, hourly: null, routines: null }, run });
    await minutes(24 * 60);
    expect(Object.keys(timer.next())).toEqual(['daily', 'weekly']);
    expect(new Set(run.mock.calls.map(([job]) => job))).toEqual(new Set(['daily', 'weekly']));
  });

  it('keeps two jobs with the same cron apart', async () => {
    const run = vi.fn<Run>(async () => {});
    start({ schedules: only({ hourly: '20 6 * * *', daily: '20 6 * * *' }), run });
    await minutes(20);
    expect(run.mock.calls.map(([job]) => job)).toEqual(['hourly', 'daily']);
  });

  it('reads the crons in the time zone it is given, across a clock change', async () => {
    const run = vi.fn<Run>(async () => {});
    vi.setSystemTime('2026-10-24T00:00:00Z');
    start({ schedules: only({ daily: '20 6 * * *' }), timeZone: 'Europe/Madrid', run });
    await minutes(2 * 24 * 60);
    // Madrid leaves summer time on 25 October 2026.
    expect(run.mock.calls.map(([, now]) => now.toISOString())).toEqual(['2026-10-24T04:20:00.000Z', '2026-10-25T05:20:00.000Z']);
  });

  it("skips a tick while the job's last run goes on, and lets the other jobs run", async () => {
    let release = () => {};
    const run = vi.fn<Run>((job) =>
      job === 'routines'
        ? new Promise<void>((resolve) => {
            release = resolve;
          })
        : Promise.resolve(),
    );
    start({ schedules: only({ hourly: '7 * * * *', routines: '* * * * *' }), run });
    await minutes(3);
    expect(run.mock.calls.map(([job]) => job)).toEqual(['routines', 'hourly']);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/skipped/), { job: 'routines' });
    release();
    await minutes(1);
    expect(run.mock.calls.map(([job]) => job)).toEqual(['routines', 'hourly', 'routines']);
    release();
  });

  it('logs a run that throws and keeps the schedule', async () => {
    const error = new Error('database is down');
    const run = vi.fn<Run>().mockRejectedValueOnce(error).mockResolvedValue(undefined);
    start({ schedules: only({ routines: '* * * * *' }), run });
    await minutes(2);
    expect(logger.error).toHaveBeenCalledWith('Scheduled job failed', { job: 'routines', error });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('refuses a cron that is not valid or has no five fields, by the name of its job, and leaves nothing running', async () => {
    const run = vi.fn<Run>(async () => {});
    expect(() => startTimer({ schedules: { ...schedules, weekly: 'monday' }, logger, run })).toThrow(/weekly schedule "monday"/);
    expect(() => startTimer({ schedules: { ...schedules, weekly: '0 40 6 * * 1' }, logger, run })).toThrow(/weekly schedule/);
    await minutes(60);
    expect(run).not.toHaveBeenCalled();
  });

  it('stops: waits for the run in flight and starts nothing more', async () => {
    let release = () => {};
    const run = vi.fn<Run>(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const timer = start({ schedules: only({ routines: '* * * * *' }), run });
    await minutes(1);
    const stopped = vi.fn();
    const stop = timer.stop().then(stopped);
    await minutes(5);
    expect(stopped).not.toHaveBeenCalled();
    release();
    await stop;
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('startScheduler', () => {
  const startNode = (env: NodeJS.ProcessEnv = processEnv) => {
    stops.push(startScheduler(env).stop);
  };

  it('runs the configured schedules through the shared jobs, and skips a schedule that is off', async () => {
    h.schedule.daily = null;
    startNode();
    await minutes(60);
    const jobs = h.runScheduled.mock.calls.map(([args]) => args.job);
    expect(jobs.filter((job) => job !== 'routines')).toEqual(['hourly', 'weekly']);
    expect(jobs.filter((job) => job === 'routines')).toHaveLength(60);
    const [timed] = h.runScheduled.mock.calls.find(([args]) => args.job === 'hourly')!;
    expect(timed).toMatchObject({ job: 'hourly', now: new Date('2026-12-14T06:07:00Z'), client: { client: true } });
  });

  it('takes in the ad accounts of Settings before each run, and runs with the old ones when the file is wrong', async () => {
    h.refreshAccounts
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error('accounts: not a list');
      });
    startNode();
    await minutes(1);
    expect(h.refreshAccounts.mock.invocationCallOrder[0]).toBeLessThan(h.runScheduled.mock.invocationCallOrder[0]);
    expect(console.error).not.toHaveBeenCalled();
    await minutes(1);
    expect(h.refreshAccounts.mock.calls.length).toBe(h.runScheduled.mock.calls.length);
    expect(vi.mocked(console.error).mock.calls.flat().join(' ')).toContain('The changed madison.yaml is not used');
  });

  it("tries each minute to make Madison's rules where they are missing, on a self-hosted install only, with the run's database and logger", async () => {
    h.withPgDb.mockImplementation(async (_options: unknown, query: (db: unknown) => Promise<unknown>) => query({ fake: 'db' }));
    startNode();
    await minutes(3);
    expect(h.retryMissingRules).not.toHaveBeenCalled();
    startNode({ ...processEnv, MADISON_AUTH: 'local' });
    await minutes(3);
    expect(h.retryMissingRules).toHaveBeenCalledTimes(3);
    const [args] = h.retryMissingRules.mock.calls[0];
    expect(args).toMatchObject({ db: { fake: 'db' } });
    expect(typeof args.log.warn).toBe('function');
    // Not one of the shared jobs: a hosted entry never runs it.
    expect(h.runScheduled.mock.calls.map(([run]) => run.job)).not.toContain('rules');
  });

  it("does not try to make Madison's rules without a Zernio key", async () => {
    startNode({ ...processEnv, ZERNIO_STAFF_API_KEY: undefined, MADISON_AUTH: 'local' });
    await minutes(2);
    expect(h.retryMissingRules).not.toHaveBeenCalled();
  });

  it('reads the crons in the time zone of the company settings', async () => {
    h.zone.name = 'Europe/Madrid';
    vi.setSystemTime('2026-12-14T05:00:30Z');
    startNode();
    await minutes(60);
    const daily = h.runScheduled.mock.calls.filter(([args]) => args.job === 'daily').map(([args]) => args.now);
    expect(daily).toEqual([new Date('2026-12-14T05:20:00Z')]);
  });

  it('says at the start that the classifier is off without its API key, and says nothing with one', async () => {
    const said = () => vi.mocked(console.log).mock.calls.flat().join(' ');
    startNode({ ...processEnv, CLASSIFIER_API_KEY: undefined });
    expect(said()).toContain('The classifier is off: no API key (CLASSIFIER_API_KEY)');
    vi.mocked(console.log).mockClear();
    startNode({ ...processEnv, CLASSIFIER_API_KEY: 'key' });
    expect(said()).not.toContain('The classifier is off');
  });

  it('refuses to start with a wrong MADISON_AGENT_HEADERS', async () => {
    expect(() => startScheduler({ ...processEnv, MADISON_AGENT_HEADERS: 'shh' })).toThrow(/MADISON_AGENT_HEADERS is not valid JSON/);
    await minutes(2);
    expect(h.runScheduled).not.toHaveBeenCalled();
  });

  describe('the route for the "Run the … checks now" buttons', () => {
    const serving = { ...processEnv, MADISON_SCHEDULER_PORT: '0', CRON_SECRET: 'c'.repeat(40) };
    const startServing = async (env: NodeJS.ProcessEnv) => {
      const scheduler = startScheduler(env, { serve: true });
      stops.push(scheduler.stop);
      const server = await scheduler.listening;
      return { scheduler, server, url: `http://127.0.0.1:${server?.port}/sweep` };
    };

    it('listens on the host and port of the settings, answers 401 to a wrong secret and 404 to another path, and stops with the scheduler', async () => {
      const { server, url } = await startServing(serving);
      expect(server).not.toBeNull();
      expect((await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer nope' }, body: '{"kind":"hourly"}' })).status).toBe(401);
      expect(
        (await fetch(url.replace('/sweep', '/routines'), { method: 'POST', headers: { Authorization: `Bearer ${serving.CRON_SECRET}` } }))
          .status,
      ).toBe(404);
      expect(h.runScheduled).not.toHaveBeenCalled();
      await stops.pop()!();
      await expect(fetch(url, { method: 'POST' })).rejects.toThrow();
    });

    it('listens on nothing unless it is asked to, as in the tests of the timer', async () => {
      const scheduler = startScheduler(serving);
      stops.push(scheduler.stop);
      expect(await scheduler.listening).toBeNull();
    });

    it('refuses to start with a port that is not one, and says which setting', () => {
      expect(() => startScheduler({ ...serving, MADISON_SCHEDULER_PORT: 'http' }, { serve: true })).toThrow(/MADISON_SCHEDULER_PORT/);
    });

    it('says that the buttons of the web app do not work without a long CRON_SECRET, and keeps the timer', async () => {
      const { server } = await startServing({ ...serving, CRON_SECRET: 'short' });
      expect(server).not.toBeNull();
      const warned = vi.mocked(console.warn).mock.calls.flat().join(' ');
      expect(warned).toContain('CRON_SECRET is not set, or is shorter than 32 characters');
      expect(warned).toContain('buttons of the web app do not work until it is');
      expect(warned).not.toContain('short"');
      await minutes(60);
      expect(h.runScheduled).toHaveBeenCalled();
    });

    it('logs a port that is taken and keeps the timer', async () => {
      const first = await startServing(serving);
      const { server } = await startServing({ ...serving, MADISON_SCHEDULER_PORT: String(first.server?.port) });
      expect(server).toBeNull();
      expect(vi.mocked(console.error).mock.calls.flat().join(' ')).toContain('POST /sweep does not listen');
      await minutes(60);
      expect(h.runScheduled).toHaveBeenCalled();
    });
  });

  describe('with no key in the settings', () => {
    const noKey = { ...processEnv, ZERNIO_STAFF_API_KEY: undefined };
    beforeEach(() => {
      h.withPgDb.mockImplementation(async (_options, query) => query({}));
    });
    afterEach(() => setStoredZernioKey(null));

    it('starts, and runs nothing until a person typed a key in the web app', async () => {
      h.loadZernioKey.mockResolvedValue({ source: 'none' });
      const scheduler = startScheduler(noKey);
      stops.push(scheduler.stop);
      await vi.advanceTimersByTimeAsync(0);
      const said = (text: string) =>
        [console.warn, console.log].flatMap((log) => vi.mocked(log).mock.calls).filter(([line]) => String(line).includes(text));
      expect(said('No Zernio key yet')).toHaveLength(1);
      await minutes(5);
      expect(h.registerZernioReads).not.toHaveBeenCalled();
      expect(h.runScheduled).not.toHaveBeenCalled();
      expect(said('Zernio key')).toHaveLength(1);
      h.loadZernioKey.mockResolvedValue({ source: 'unreadable' });
      await minutes(3);
      expect(
        vi.mocked(console.warn).mock.calls.filter(([line]) => String(line).includes('does not open with this MADISON_SECRET_KEY')),
      ).toHaveLength(1);
      h.loadZernioKey.mockImplementation(async () => {
        setStoredZernioKey('typed');
        return { source: 'stored' };
      });
      await minutes(60);
      expect(h.registerZernioReads).toHaveBeenCalledWith(expect.objectContaining({ ZERNIO_STAFF_API_KEY: 'typed' }));
      expect(h.runScheduled).toHaveBeenCalled();
      expect(said('There is a Zernio key now')).toHaveLength(1);
    });
    it.each([
      [
        'reconnect',
        'The Zernio login has ended, so no sweep and no routine runs. Press "Reconnect Zernio" on the Settings page of Madison',
      ],
      ['login', 'Zernio gives no token for the login now, so no sweep and no routine runs. Madison tries again'],
      ['none', 'No Zernio key yet, so no sweep and no routine runs. Set ZERNIO_API_KEY, or connect Zernio on the Settings page of Madison'],
    ])('says what to do about "%s", and nothing after it', async (source, words) => {
      // As the log writes it, in JSON.
      const text = words.replaceAll('"', '\\"');
      h.loadZernioKey.mockResolvedValue({ source });
      stops.push(startScheduler(noKey).stop);
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.mocked(console.warn).mock.calls.some(([line]) => String(line).includes(text))).toBe(true);
      expect(vi.mocked(console.warn).mock.calls.some(([line]) => String(line).includes(`${text} on`))).toBe(false);
    });
    it('starts when the database does not answer, and asks again at the next job', async () => {
      h.loadZernioKey.mockRejectedValueOnce(new Error('no database')).mockResolvedValue({ source: 'none' });
      const scheduler = startScheduler(noKey);
      stops.push(scheduler.stop);
      await minutes(2);
      expect(vi.mocked(console.warn).mock.calls.filter(([line]) => String(line).includes('No Zernio key yet'))).toHaveLength(1);
      expect(h.runScheduled).not.toHaveBeenCalled();
    });
    it('makes a new client only when the key changes', async () => {
      h.loadZernioKey.mockImplementation(async () => {
        setStoredZernioKey('one');
        return { source: 'stored' };
      });
      const scheduler = startScheduler(noKey);
      stops.push(scheduler.stop);
      await minutes(130);
      expect(h.runScheduled.mock.calls.length).toBeGreaterThan(1);
      expect(h.registerZernioReads).toHaveBeenCalledOnce();
      h.loadZernioKey.mockImplementation(async () => {
        setStoredZernioKey('two');
        return { source: 'stored' };
      });
      await minutes(60);
      expect(h.registerZernioReads).toHaveBeenLastCalledWith(expect.objectContaining({ ZERNIO_STAFF_API_KEY: 'two' }));
    });
    it('a key in the settings wins, and the database is not asked', async () => {
      const scheduler = startScheduler({ ...noKey, ZERNIO_API_KEY: 'from-env' });
      stops.push(scheduler.stop);
      await minutes(60);
      expect(h.registerZernioReads).toHaveBeenCalledWith(expect.objectContaining({ ZERNIO_STAFF_API_KEY: 'from-env' }));
      expect(h.loadZernioKey).not.toHaveBeenCalled();
    });
  });

  it('names a missing DATABASE_URL', () => {
    expect(() => startScheduler({ ...processEnv, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
  });
});

describe('onStopSignal', () => {
  const during = () => {
    let finish = () => {};
    const exit = vi.fn();
    const signal = onStopSignal({
      stop: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      exit,
    });
    return { exit, signal, finish: () => finish() };
  };

  it('waits for the run in flight when one Ctrl+C arrives twice, then exits cleanly', async () => {
    const { exit, signal, finish } = during();
    signal();
    await vi.advanceTimersByTimeAsync(30);
    signal();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(exit).not.toHaveBeenCalled();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(exit.mock.calls).toEqual([[0]]);
  });

  it('exits at once on a later signal', async () => {
    const { exit, signal } = during();
    signal();
    await vi.advanceTimersByTimeAsync(2_000);
    signal();
    expect(exit.mock.calls).toEqual([[1]]);
  });

  it('waits no longer than ten seconds', async () => {
    const { exit, signal } = during();
    signal();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(exit.mock.calls).toEqual([[0]]);
  });
});

describe('nodeRuntime', () => {
  it('takes the Zernio key from ZERNIO_API_KEY, or from its older name', () => {
    const keyOf = (keys: NodeJS.ProcessEnv) => nodeRuntime({ DATABASE_URL: 'postgres://test', ...keys }).env.ZERNIO_STAFF_API_KEY;
    expect(keyOf({ ZERNIO_API_KEY: 'new', ZERNIO_STAFF_API_KEY: 'old' })).toBe('new');
    expect(keyOf({ ZERNIO_STAFF_API_KEY: 'old' })).toBe('old');
    expect(keyOf({})).toBe('');
  });
  it('is out of shadow mode unless MADISON_SHADOW asks for it', () => {
    expect(nodeRuntime(processEnv).env.MADISON_SHADOW).toBe('off');
    expect(nodeRuntime({ ...processEnv, MADISON_SHADOW: 'on' }).env.MADISON_SHADOW).toBe('on');
  });

  it('opens its database from DATABASE_URL', async () => {
    h.withPgDb.mockResolvedValue('rows');
    const query = vi.fn();
    expect(await nodeRuntime(processEnv).withDb(query)).toBe('rows');
    expect(h.withPgDb).toHaveBeenCalledWith({ connectionString: 'postgres://x', applicationName: 'madison-scheduler' }, query);
  });

  it('waits for the work handed to it, failed or not', async () => {
    const runtime = nodeRuntime(processEnv);
    let release = () => {};
    runtime.waitUntil(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    runtime.waitUntil(Promise.reject(new Error('flush failed')));
    const settled = vi.fn();
    const waiting = runtime.settled().then(settled);
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).not.toHaveBeenCalled();
    release();
    await waiting;
  });
});

describe('createNodeLogger', () => {
  it('writes one JSON line with credentials masked and empty fields left out', () => {
    createNodeLogger().error('Account sweep failed', {
      kind: 'hourly',
      apiKey: 'sk_live_1234567890',
      error: new Error('connection lost'),
      sweepId: null,
    });
    const line = JSON.parse(vi.mocked(console.error).mock.calls[0][0] as string);
    expect(line).toMatchObject({
      level: 'ERROR',
      message: 'Account sweep failed',
      kind: 'hourly',
      apiKey: '[redacted]',
      errorMessage: expect.stringContaining('connection lost'),
    });
    expect(line).not.toHaveProperty('sweepId');
  });
});
