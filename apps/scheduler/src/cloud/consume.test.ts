import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  sweep: vi.fn(),
  countSweeps: vi.fn(),
  nextPlace: vi.fn(),
  findSecond: vi.fn(),
  retryRules: vi.fn(),
  followSpend: vi.fn(),
  forget: vi.fn(),
  addRules: vi.fn(),
  settleLate: vi.fn(),
  stuck: vi.fn(),
}));
vi.mock('../run-scheduled', () => ({ sweep: h.sweep }));
vi.mock('@madison/core/madison/setup/setup-rules', () => ({ retryMissingRules: h.retryRules }));
vi.mock('@madison/core/madison/setup/left-out-rules', () => ({ addLeftOutRules: h.addRules }));
vi.mock('@madison/core/madison/setup/stuck-setup', () => ({ stuckSetup: h.stuck }));
vi.mock('@madison/core/madison/setup/spike-rule', () => ({ settleLateRules: h.settleLate }));
vi.mock('@madison/core/madison/setup/follow-spend', () => ({ followSpend: h.followSpend }));
vi.mock('@madison/core/madison/repositories/ended-sweeps', () => ({
  countEndedSweeps: h.countSweeps,
  nextSweepPlace: h.nextPlace,
  findSecondCheck: h.findSecond,
}));
vi.mock('@madison/core/madison/repositories/sweep-orders', () => ({ dropSweepOrders: h.forget }));

const { consumeSweeps, MAX_ATTEMPTS, MESSAGE_MS, NEXT_KIND_MS } = await import('./consume');
const { WorkspaceDeletedError } = await import('@madison/core/db/workspace-deleted');
type Deps = Parameters<typeof consumeSweeps>[1];

const NOW = new Date('2026-12-21T06:08:00Z');
const BODY = { v: 1, workspaceId: 'acme', customerId: '111', hour: '2026-12-21T06:00:00.000Z', kinds: ['hourly', 'daily'] };
const config = { workspaceId: 'acme', customerId: '111', enabled: true, platform: 'google', timeZone: 'UTC' };

function message(body: unknown = BODY, attempts = 1) {
  return { id: `m${Math.random()}`, body, attempts, ack: vi.fn(), retry: vi.fn() };
}

let logs: Array<[string, string, Record<string, unknown> | undefined]>;
function deps(overrides: Partial<Deps> = {}): Deps {
  const log = (level: string) => (text: string, context?: Record<string, unknown>) => void logs.push([level, text, context]);
  return {
    runtime: {
      env: { ZERNIO_STAFF_API_KEY: 'k' },
      // The consumer reads and writes only through workspaceDb.
      withDb: () => Promise.reject(new Error('use workspaceDb')),
      createLogger: () => ({ info: log('info'), warn: log('warn'), error: log('error'), flush: async () => undefined }),
      waitUntil: () => undefined,
    },
    workspaceDb: vi.fn((workspaceId: string) => (query: (db: never) => Promise<unknown>) => query({ workspaceId } as never)) as never,
    resolve: vi.fn(async () => ({ config: config as never, client: {} as never })),
    limiter: { check: vi.fn(), startSweep: vi.fn(async () => ({ allowed: true as const })) },
    now: () => NOW,
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  logs = [];
  h.countSweeps.mockResolvedValue(0);
  h.forget.mockResolvedValue(undefined);
  h.nextPlace.mockResolvedValue(null);
  h.retryRules.mockResolvedValue(undefined);
  h.stuck.mockResolvedValue(null);
  h.addRules.mockResolvedValue(undefined);
  h.settleLate.mockResolvedValue(undefined);
  h.followSpend.mockResolvedValue({ again: false });
  h.sweep.mockResolvedValue([{ sweepId: 's1', status: 'ok', counts: null, customerId: '111', platform: 'google' }]);
});

describe('consumeSweeps', () => {
  it("runs the message's kinds in order for its account, with the hand-off, and acks it", async () => {
    const handOff = vi.fn();
    const one = message();
    expect(await consumeSweeps([one], deps({ handOff }))).toEqual(['done']);
    expect(h.sweep.mock.calls.map(([input]) => [input.kind, input.trigger, input.accounts, input.handOff])).toEqual([
      ['hourly', 'cron', [config], handOff],
      ['daily', 'cron', [config], handOff],
    ]);
    // Both the check and the sweeps use the database of the message's workspace.
    expect(h.countSweeps).toHaveBeenCalledWith(
      { workspaceId: 'acme' },
      { workspaceId: 'acme', customerId: '111', kind: 'hourly', since: new Date(BODY.hour) },
    );
    const [[{ runtime }]] = h.sweep.mock.calls;
    expect(await runtime.withDb(async (db: unknown) => db)).toEqual({ workspaceId: 'acme' });
    expect(one.ack).toHaveBeenCalledTimes(1);
    expect(one.retry).not.toHaveBeenCalled();
  });

  it('drops a message whose process ended in each run, with one line, and runs no more kinds of it', async () => {
    h.sweep.mockResolvedValue([{ sweepId: null, status: 'skipped', counts: null, gaveUp: true, customerId: '111', platform: 'google' }]);
    const one = message(BODY, 4);
    expect(await consumeSweeps([one], deps())).toEqual(['dropped']);
    expect(h.sweep).toHaveBeenCalledOnce();
    expect([one.ack.mock.calls.length, one.retry.mock.calls.length]).toEqual([1, 0]);
    expect(logs.filter(([level]) => level === 'error').map(([, text]) => text)).toEqual([
      'Sweep message dropped: its process ended in each run',
    ]);
  });

  it('skips a kind that already ended this hour: a second delivery runs nothing twice', async () => {
    h.countSweeps.mockImplementation(async (_db: unknown, { kind }: { kind: string }) => (kind === 'hourly' ? 1 : 0));
    expect(await consumeSweeps([message()], deps())).toEqual(['done']);
    expect(h.sweep.mock.calls.map(([input]) => input.kind)).toEqual(['daily']);
  });

  it('runs a check once more in the hour for an order that names a later start, and not twice', async () => {
    const after = '2026-12-21T06:05:30.000Z';
    const order = { ...BODY, kinds: ['hourly'], after };
    expect(await consumeSweeps([message(order)], deps())).toEqual(['done']);
    expect(h.countSweeps.mock.calls[0]![1]).toMatchObject({ kind: 'hourly', since: new Date(after) });
    h.countSweeps.mockResolvedValue(1);
    expect(await consumeSweeps([message(order)], deps())).toEqual(['done']);
    expect(h.sweep).toHaveBeenCalledOnce();
  });

  describe('the second try of a daily check', () => {
    const second = { hour: '2026-12-21T09:00:00.000Z', of: BODY.hour, why: 'answer 503' };
    const again = { ...BODY, hour: second.hour, kinds: ['daily'], after: BODY.hour };
    const later = { now: () => new Date('2026-12-21T09:20:00Z') };
    beforeEach(() => {
      h.countSweeps.mockResolvedValue(1);
      h.findSecond.mockResolvedValue(second);
    });

    it('runs beside the first one, which the turn knows, with one line of the reason and the result', async () => {
      const run = deps(later);
      expect(await consumeSweeps([message(again)], run)).toEqual(['done']);
      expect(h.findSecond.mock.calls[0]![1]).toEqual({ workspaceId: 'acme', customerId: '111', kind: 'daily', since: new Date(BODY.hour) });
      expect(h.sweep).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          kind: 'daily',
          turn: { messageId: expect.any(String), again: false, since: new Date(BODY.hour), second },
        }),
      );
      expect(run.limiter.startSweep).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'acme', hour: new Date(second.hour) });
      expect(logs).toContainEqual([
        'info',
        'Second try of a daily check',
        { workspaceId: 'acme', customerId: '111', hour: second.hour, reason: 'answer 503', result: 'ok' },
      ]);
    });

    it('does not warn again of a set-up of the rules that waits for a person: the first check of the day did', async () => {
      h.stuck.mockResolvedValue({ how: 'waits', failures: 4 });
      expect(await consumeSweeps([message(again)], deps(later))).toEqual(['done']);
      expect(h.sweep).toHaveBeenCalledOnce();
      expect(h.stuck).toHaveBeenCalled();
      expect(logs.filter(([level]) => level === 'warn')).toEqual([]);
    });

    it('does not run when it ran before, when the first check noted none, or when its day is over', async () => {
      h.countSweeps.mockResolvedValueOnce(2);
      expect(await consumeSweeps([message(again)], deps(later))).toEqual(['done']);
      h.findSecond.mockResolvedValueOnce(null);
      expect(await consumeSweeps([message(again)], deps(later))).toEqual(['done']);
      h.findSecond.mockResolvedValueOnce({ ...second, of: '2026-12-21T05:00:00.000Z' });
      expect(await consumeSweeps([message(again)], deps(later))).toEqual(['done']);
      expect(await consumeSweeps([message(again)], deps({ now: () => new Date('2026-12-22T00:01:00Z') }))).toEqual(['done']);
      expect(h.sweep).not.toHaveBeenCalled();
    });

    it('is not for the message of the first check that comes twice, and an account that is off meanwhile gets none', async () => {
      expect(await consumeSweeps([message({ ...BODY, kinds: ['daily'] })], deps(later))).toEqual(['done']);
      const off = deps({ ...later, resolve: vi.fn(async () => ({ config: { ...config, enabled: false } as never, client: {} as never })) });
      expect(await consumeSweeps([message(again)], off)).toEqual(['dropped']);
      expect(h.sweep).not.toHaveBeenCalled();
    });

    it('only the check of the hour in the schedule may note one: a person who starts one in another hour sends the same message', async () => {
      h.countSweeps.mockResolvedValue(0);
      const schedules = { timeZone: 'UTC', hourly: '7 * * * *', daily: '20 6 * * *', weekly: null };
      const resolve = (own: object) => vi.fn(async () => ({ config: config as never, client: {} as never, ...own }));
      const run = (hour: string, own: object) =>
        consumeSweeps([message({ ...BODY, hour, kinds: ['daily'] })], deps({ ...later, resolve: resolve(own) }));
      await run('2026-12-21T06:00:00.000Z', { schedules });
      await run('2026-12-21T07:00:00.000Z', { schedules });
      await run('2026-12-21T06:00:00.000Z', { schedules: { ...schedules, daily: null } });
      await run('2026-12-21T06:00:00.000Z', {});
      expect(h.sweep.mock.calls.map(([{ turn }]) => turn.planned)).toEqual([true, false, false, false]);
    });
  });

  it('drops a wrong body without a retry, and the others of the batch still run', async () => {
    const wrong = [
      message({ ...BODY, kinds: ['hourly', 'hourly'] }),
      message({ ...BODY, hour: '2026-12-21T06:30:00.000Z' }),
      message({ ...BODY, workspaceId: 'Not A Workspace' }),
      message({ ...BODY, extra: true }),
      message('text'),
    ];
    const good = message();
    expect(await consumeSweeps([...wrong, good], deps())).toEqual(['dropped', 'dropped', 'dropped', 'dropped', 'dropped', 'done']);
    for (const one of wrong) {
      expect(one.ack).toHaveBeenCalled();
      expect(one.retry).not.toHaveBeenCalled();
    }
    expect(h.sweep).toHaveBeenCalledTimes(2);
  });

  it('drops a message whose account is gone or off, without a sweep', async () => {
    const gone = deps({ resolve: vi.fn(async () => null) });
    expect(await consumeSweeps([message()], gone)).toEqual(['dropped']);
    const off = deps({ resolve: vi.fn(async () => ({ config: { ...config, enabled: false } as never, client: {} as never })) });
    expect(await consumeSweeps([message()], off)).toEqual(['dropped']);
    expect(h.sweep).not.toHaveBeenCalled();
    // The page does not go on saying that this check runs.
    expect(h.forget.mock.calls).toEqual([
      [{ workspaceId: 'acme' }, BODY],
      [{ workspaceId: 'acme' }, BODY],
    ]);
  });

  it('acks a dropped message also when its order cannot be removed, and removes none of a message that ran or comes again', async () => {
    h.forget.mockRejectedValue(new Error('database down'));
    const one = message();
    expect(await consumeSweeps([one], deps({ resolve: vi.fn(async () => null) }))).toEqual(['dropped']);
    expect(one.ack).toHaveBeenCalledTimes(1);
    expect(logs.map(([, text]) => text)).toContain('The order of a dropped sweep message was not removed');
    h.forget.mockClear();
    expect(await consumeSweeps([message()], deps())).toEqual(['done']);
    expect(await consumeSweeps([message()], deps({ resolve: vi.fn(async () => Promise.reject(new Error('down'))) }))).toEqual(['retry']);
    expect(h.forget).not.toHaveBeenCalled();
    expect(
      await consumeSweeps([message(BODY, MAX_ATTEMPTS)], deps({ resolve: vi.fn(async () => Promise.reject(new Error('down'))) })),
    ).toEqual(['dropped']);
    expect(h.forget).toHaveBeenCalledTimes(1);
  });

  it("asks the caps once per message, for the workspace's run of the message's hour, before the first sweep that runs", async () => {
    const run = deps();
    const one = message();
    expect(await consumeSweeps([one], run)).toEqual(['done']);
    expect(run.limiter.startSweep).toHaveBeenCalledTimes(1);
    expect(run.limiter.startSweep).toHaveBeenCalledWith({ workspaceId: 'acme', hour: new Date(BODY.hour) });
    expect(h.sweep).toHaveBeenCalledTimes(2);
    // A second delivery after both ran: nothing runs, so the caps are not asked.
    h.countSweeps.mockResolvedValue(1);
    const again = deps();
    expect(await consumeSweeps([message()], again)).toEqual(['done']);
    expect(again.limiter.startSweep).not.toHaveBeenCalled();
    // A delivery after the hourly kind ran: the daily one runs, and the caps are asked once.
    h.sweep.mockClear();
    h.countSweeps.mockImplementation(async (_db: unknown, { kind }: { kind: string }) => (kind === 'hourly' ? 1 : 0));
    const rest = deps();
    expect(await consumeSweeps([message()], rest)).toEqual(['done']);
    expect(rest.limiter.startSweep).toHaveBeenCalledTimes(1);
    expect(h.sweep.mock.calls.map(([input]) => input.kind)).toEqual(['daily']);
  });

  it('counts a check that waited for hours in the hour of its message, and gives it the time of now', async () => {
    const now = new Date('2026-12-21T11:31:00Z');
    const run = deps({ now: () => now });
    expect(await consumeSweeps([message({ ...BODY, kinds: ['daily'] })], run)).toEqual(['done']);
    expect(run.limiter.startSweep).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'acme', hour: new Date('2026-12-21T06:00:00Z') });
    expect(h.sweep).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ now, turn: expect.objectContaining({ since: new Date('2026-12-21T06:00:00Z') }) }),
    );
  });

  it("tries Madison's missing rules on the message's account once, in its workspace, after the sweeps", async () => {
    const order: string[] = [];
    h.retryRules.mockImplementation(async () => void order.push('rules'));
    h.sweep.mockImplementation(async ({ kind }: { kind: string }) => {
      order.push(kind);
      return [{ sweepId: 's1', status: 'ok', counts: null, customerId: '111', platform: 'google' }];
    });
    expect(await consumeSweeps([message()], deps())).toEqual(['done']);
    expect(order).toEqual(['hourly', 'daily', 'rules']);
    expect(h.retryRules).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ db: { workspaceId: 'acme' }, accounts: [config], clock: expect.any(Function) }),
    );
  });
  it("runs the sweeps when the try of Madison's rules fails, and says so in one line", async () => {
    h.retryRules.mockRejectedValue(new Error('the table is locked'));
    expect(await consumeSweeps([message()], deps())).toEqual(['done']);
    expect(h.sweep).toHaveBeenCalledTimes(2);
    expect(logs).toContainEqual([
      'warn',
      "Madison's own rules were not tried again",
      expect.objectContaining({ error: 'the table is locked' }),
    ]);
  });
  it('warns of a set-up of the rules that stopped each hour, and of one that waits for a person with the daily check only', async () => {
    const hourly = () => message({ ...BODY, kinds: ['hourly'] });
    const said = () => logs.filter(([, line]) => String(line).startsWith('A set-up of the rules'));
    h.stuck.mockResolvedValueOnce({ how: 'stopped', failures: 2 });
    await consumeSweeps([hourly()], deps());
    expect(said()).toEqual([['warn', 'A set-up of the rules stopped before its end', { failures: 2 }]]);
    logs = [];
    h.stuck.mockResolvedValue({ how: 'waits', failures: 4 });
    await consumeSweeps([hourly()], deps());
    expect(said()).toEqual([]);
    await consumeSweeps([message()], deps());
    expect(said()).toEqual([['warn', 'A set-up of the rules failed and waits for a person', { failures: 4 }]]);
    // The look only tells: the try runs without it.
    h.retryRules.mockClear();
    h.stuck.mockRejectedValue(new Error('no answer'));
    expect(await consumeSweeps([message()], deps())).toEqual(['done']);
    expect(h.retryRules).toHaveBeenCalledTimes(1);
  });
  it('settles the late rules once an hour, only with the setting, and a failure is one line', async () => {
    h.settleLate.mockRejectedValue(new Error('Zernio 500'));
    const anotherWorkspaceHas = vi.fn(async () => true);
    await consumeSweeps([message()], deps());
    expect(h.settleLate).not.toHaveBeenCalled();
    expect(await consumeSweeps([message()], deps({ lateRules: { setting: 'count:all', anotherWorkspaceHas } }))).toEqual(['done']);
    expect(h.settleLate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ db: { workspaceId: 'acme' }, config, setting: 'count:all' }),
    );
    expect(await h.settleLate.mock.calls[0]![0].hasOther(['x'])).toBe(true);
    expect(anotherWorkspaceHas).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'acme', customerId: '111', checks: ['x'] });
    expect(logs).toContainEqual(['warn', 'The late rules of Madison were not settled', expect.objectContaining({ error: 'Zernio 500' })]);
  });
  it('leaves the late rules to the hourly message: the daily check has a message of its own', async () => {
    const lateRules = { setting: 'count:all', anotherWorkspaceHas: vi.fn(async () => true) };
    expect(await consumeSweeps([message({ ...BODY, kinds: ['daily'] })], deps({ lateRules }))).toEqual(['done']);
    expect(h.sweep).toHaveBeenCalledOnce();
    expect(h.settleLate).not.toHaveBeenCalled();
    expect(await consumeSweeps([message({ ...BODY, kinds: ['hourly'] })], deps({ lateRules }))).toEqual(['done']);
    expect(h.settleLate).toHaveBeenCalledOnce();
  });
  it('adds the hourly rules that were left out only after a check that heard of hourly numbers, and a failure is one line', async () => {
    await consumeSweeps([message()], deps());
    expect(h.addRules).not.toHaveBeenCalled();
    h.sweep.mockResolvedValue([{ sweepId: 's1', status: 'ok', counts: null, customerId: '111', platform: 'google', hourlyNumbers: true }]);
    h.addRules.mockRejectedValue(new Error('the table is locked'));
    expect(await consumeSweeps([message()], deps())).toEqual(['done']);
    expect(h.addRules).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ db: { workspaceId: 'acme' }, config, clock: expect.any(Function) }),
    );
    expect(logs).toContainEqual([
      'warn',
      "Madison's hourly rules were not added",
      expect.objectContaining({ error: 'the table is locked' }),
    ]);
  });
  it('follows the usual spend that the daily sweep read, in the workspace of the message, and never after another sweep', async () => {
    const ended = { sweepId: 's1', status: 'ok', counts: null, customerId: '111', platform: 'google' };
    h.sweep.mockImplementation(async ({ kind }: { kind: string }) => [kind === 'daily' ? { ...ended, usualSpend: 250 } : ended]);
    expect(await consumeSweeps([message()], deps())).toEqual(['done']);
    expect(h.followSpend).toHaveBeenCalledExactlyOnceWith({
      db: { workspaceId: 'acme' },
      customerId: '111',
      measured: 250,
      now: NOW,
      waitUntil: new Date('2026-12-21T06:20:00Z'),
    });
    // A day whose numbers do not say it: the alerts that waited can still move.
    h.sweep.mockResolvedValue([ended]);
    await consumeSweeps([message()], deps());
    expect(h.followSpend).toHaveBeenLastCalledWith(expect.objectContaining({ measured: null }));
    h.followSpend.mockClear();
    await consumeSweeps([message({ ...BODY, kinds: ['hourly'] })], deps());
    expect(h.followSpend).not.toHaveBeenCalled();
  });
  it('comes again 20 minutes later when an alert was near its own check, with no second sweep and no second count', async () => {
    h.followSpend.mockResolvedValue({ again: true });
    const run = deps();
    const one = message();
    expect(await consumeSweeps([one], run)).toEqual(['retry']);
    expect(one.retry).toHaveBeenCalledWith({ delaySeconds: 1200 });
    h.countSweeps.mockResolvedValue(1);
    const again = message(BODY, 2);
    expect(await consumeSweeps([again], run)).toEqual(['retry']);
    expect(h.sweep).toHaveBeenCalledTimes(2);
    expect(run.limiter.startSweep).toHaveBeenCalledTimes(1);
    expect(h.followSpend).toHaveBeenLastCalledWith(expect.objectContaining({ measured: null }));
    // Then it waits for the next day.
    const last = message(BODY, 4);
    expect(await consumeSweeps([last], run)).toEqual(['done']);
    expect(last.ack).toHaveBeenCalledTimes(1);
  });
  it('follows no usual spend while the daily check has no place yet', async () => {
    h.nextPlace.mockImplementation(async (_db: unknown, { kind }: { kind: string }) =>
      kind === 'daily' ? new Date(NOW.getTime() + 3_600_000) : null,
    );
    const one = message();
    expect(await consumeSweeps([one], deps())).toEqual(['retry']);
    expect(one.retry).toHaveBeenCalledWith({ delaySeconds: 3600 });
    expect(h.followSpend).not.toHaveBeenCalled();
  });
  it('comes again for the kind with no place yet, not 20 minutes later for the alerts', async () => {
    h.followSpend.mockResolvedValue({ again: true });
    h.nextPlace.mockImplementation(async (_db: unknown, { kind }: { kind: string }) =>
      kind === 'weekly' ? new Date(NOW.getTime() + 3_600_000) : null,
    );
    const one = message({ ...BODY, kinds: ['daily', 'weekly'] });
    expect(await consumeSweeps([one], deps())).toEqual(['retry']);
    expect(h.followSpend).toHaveBeenCalledTimes(1);
    expect(one.retry).toHaveBeenCalledWith({ delaySeconds: 3600 });
  });
  it('says in one line that the usual spend was not followed, and the message is done', async () => {
    h.followSpend.mockRejectedValue(new Error('Zernio 500'));
    expect(await consumeSweeps([message()], deps())).toEqual(['done']);
    expect(logs).toContainEqual(['warn', 'The usual daily spend was not followed', expect.objectContaining({ error: 'Zernio 500' })]);
  });
  it('tries no rules when a cap holds the hour, or every kind ended this hour', async () => {
    await consumeSweeps(
      [message()],
      deps({ limiter: { check: vi.fn(), startSweep: vi.fn(async () => ({ allowed: false as const, reason: 'suspended' })) } }),
    );
    h.countSweeps.mockResolvedValue(1);
    await consumeSweeps([message()], deps());
    expect(h.retryRules).not.toHaveBeenCalled();
  });
  it('drops a message that a cap refuses for good, and sends back one that a cap holds until a known time', async () => {
    const suspended = deps({
      limiter: { check: vi.fn(), startSweep: vi.fn(async () => ({ allowed: false as const, reason: 'suspended' })) },
    });
    const first = message();
    expect(await consumeSweeps([first], suspended)).toEqual(['dropped']);
    expect(first.ack).toHaveBeenCalled();
    expect(h.sweep).not.toHaveBeenCalled();
    const retryAt = new Date(NOW.getTime() + 25 * 60_000);
    const held = deps({
      limiter: { check: vi.fn(), startSweep: vi.fn(async () => ({ allowed: false as const, reason: '1 sweep per hour', retryAt })) },
    });
    const second = message();
    expect(await consumeSweeps([second], held)).toEqual(['retry']);
    expect(second.retry).toHaveBeenCalledWith({ delaySeconds: 25 * 60 });
    // A time further away than the queue can wait: it asks again after 12 hours.
    const far = deps({
      limiter: {
        check: vi.fn(),
        startSweep: vi.fn(async () => ({ allowed: false as const, reason: 'x', retryAt: new Date(NOW.getTime() + 3 * 86_400_000) })),
      },
    });
    const third = message();
    expect(await consumeSweeps([third], far)).toEqual(['retry']);
    expect(third.retry).toHaveBeenCalledWith({ delaySeconds: 12 * 3_600 });
    // A time already past waits a minute; and a cap's wait is no failure to start, so it is not dropped at the last attempt.
    const past = deps({
      limiter: {
        check: vi.fn(),
        startSweep: vi.fn(async () => ({ allowed: false as const, reason: 'x', retryAt: new Date(NOW.getTime() - 5_000) })),
      },
    });
    const late = message(BODY, 8);
    expect(await consumeSweeps([late], past)).toEqual(['retry']);
    expect(late.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
    expect(late.ack).not.toHaveBeenCalled();
    expect(h.sweep).not.toHaveBeenCalled();
  });

  it("runs each message's work in its own workspace, when the entry gives one", async () => {
    const seen: string[] = [];
    const inWorkspace = async <T>(workspaceId: string, run: () => Promise<T>): Promise<T> => {
      seen.push(`in ${workspaceId}`);
      const result = await run();
      seen.push(`out ${workspaceId}`);
      return result;
    };
    h.sweep.mockImplementation(async () => {
      seen.push('sweep');
      return [{ sweepId: 's1', status: 'completed', counts: null, customerId: '111' }];
    });
    expect(await consumeSweeps([message()], deps({ inWorkspace }))).toEqual(['done']);
    expect(seen).toEqual(['in acme', 'sweep', 'sweep', 'out acme']);
    // A failure there is a retry, as any other.
    const broken = deps({ inWorkspace: vi.fn(async () => Promise.reject(new Error('settings unreadable'))) });
    expect(await consumeSweeps([message()], broken)).toEqual(['retry']);
  });

  it('lets a kind with no place yet wait until one opens, and runs the others now', async () => {
    const opens = new Date(NOW.getTime() + 90 * 60_000);
    h.nextPlace.mockImplementation(async (_db: unknown, { kind }: { kind: string }) => (kind === 'daily' ? opens : null));
    const one = message();
    expect(await consumeSweeps([one], deps())).toEqual(['retry']);
    expect(h.sweep.mock.calls.map(([input]) => input.kind)).toEqual(['hourly']);
    expect(h.nextPlace).toHaveBeenCalledWith({ workspaceId: 'acme' }, { workspaceId: 'acme', customerId: '111', kind: 'daily', now: NOW });
    expect(one.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds: 90 * 60 });
    expect(one.ack).not.toHaveBeenCalled();
    expect(logs).toContainEqual(['warn', expect.stringMatching(/ran often/), expect.objectContaining({ kind: 'daily' })]);

    // Its next delivery, with the place open: only the daily one is left.
    h.nextPlace.mockResolvedValue(null);
    h.countSweeps.mockImplementation(async (_db: unknown, { kind }: { kind: string }) => (kind === 'hourly' ? 1 : 0));
    const again = message(BODY, 2);
    expect(await consumeSweeps([again], deps({ now: () => new Date(opens.getTime() + 1000) }))).toEqual(['done']);
    expect(h.sweep.mock.calls.map(([input]) => input.kind)).toEqual(['hourly', 'daily']);
  });

  it('says that the queue is late when a message waited half an hour, or half an hour longer than the round plans', async () => {
    const at = (time: string) => new Date(`2026-12-21T${time}:00Z`);
    const waitedAt = async (sent: string, now: string, attempts = 1) => {
      logs = [];
      await consumeSweeps([{ ...message(BODY, attempts), timestamp: at(sent) }], deps({ now: () => at(now) }));
      return logs.flatMap(([level, text, context]) => (text.includes('queue is late') ? [[level, context?.waitedMinutes]] : []));
    };
    // A message that a person sent.
    expect(await waitedAt('06:20', '06:49')).toEqual([]);
    expect(await waitedAt('06:20', '06:50')).toEqual([['warn', 30]]);
    // One of the round: the last one starts 55 minutes after the hour began.
    expect(await waitedAt('06:00', '07:24')).toEqual([]);
    expect(await waitedAt('06:00', '07:25')).toEqual([['warn', 85]]);
    // A later delivery waited because it was told to.
    expect(await waitedAt('06:00', '09:00', 2)).toEqual([]);
  });

  it('drops a message more than a day old', async () => {
    const late = deps({ now: () => new Date('2026-12-22T07:00:00Z') });
    expect(await consumeSweeps([message()], late)).toEqual(['dropped']);
    expect(h.sweep).not.toHaveBeenCalled();
  });

  it('refuses an account of another workspace from resolve, and retries', async () => {
    const wrong = deps({ resolve: vi.fn(async () => ({ config: { ...config, workspaceId: 'other' } as never, client: {} as never })) });
    const one = message();
    expect(await consumeSweeps([one], wrong)).toEqual(['retry']);
    expect(h.sweep).not.toHaveBeenCalled();
  });

  it('retries while another sweep of the kind holds the lock, and then runs the kinds that did not end', async () => {
    h.sweep.mockResolvedValueOnce([{ sweepId: 'other', status: 'skipped', counts: null, customerId: '111' }]);
    const first = message(BODY, 1);
    expect(await consumeSweeps([first], deps())).toEqual(['retry']);
    expect(first.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
    expect(first.ack).not.toHaveBeenCalled();
    // The next delivery: the hourly sweep that held the lock ended, so only the daily one runs.
    h.sweep.mockClear();
    h.countSweeps.mockImplementation(async (_db: unknown, { kind }: { kind: string }) => (kind === 'hourly' ? 1 : 0));
    const second = message(BODY, 2);
    expect(await consumeSweeps([second], deps())).toEqual(['done']);
    expect(h.sweep.mock.calls.map(([input]) => input.kind)).toEqual(['daily']);
  });

  it('retries with a growing delay when a sweep could not start, and stops at the last attempt', async () => {
    h.sweep.mockResolvedValue([{ sweepId: null, status: 'failed', counts: null, error: 'connection refused', customerId: '111' }]);
    const first = message(BODY, 1);
    const third = message(BODY, 3);
    const fifth = message(BODY, 5);
    const seventh = message(BODY, MAX_ATTEMPTS - 1);
    const last = message(BODY, MAX_ATTEMPTS);
    expect(await consumeSweeps([first, third, fifth, seventh, last], deps())).toEqual(['retry', 'retry', 'retry', 'retry', 'dropped']);
    expect(first.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
    expect(third.retry).toHaveBeenCalledWith({ delaySeconds: 240 });
    expect(fifth.retry).toHaveBeenCalledWith({ delaySeconds: 900 });
    expect(seventh.retry).toHaveBeenCalledWith({ delaySeconds: 900 });
    expect(last.ack).toHaveBeenCalled();
    expect(last.retry).not.toHaveBeenCalled();
    // The daily sweep waits for the retry: the hourly one could not start.
    expect(h.sweep.mock.calls.every(([input]) => input.kind === 'hourly')).toBe(true);
  });

  it('retries when the database, the cap or resolve throws, and acks a sweep that ran and failed', async () => {
    h.countSweeps.mockRejectedValueOnce(new Error('connection refused'));
    expect(await consumeSweeps([message()], deps())).toEqual(['retry']);
    expect(
      await consumeSweeps(
        [message()],
        deps({ limiter: { check: vi.fn(), startSweep: vi.fn(async () => Promise.reject(new Error('down'))) } }),
      ),
    ).toEqual(['retry']);
    expect(await consumeSweeps([message()], deps({ resolve: vi.fn(async () => Promise.reject(new Error('down'))) }))).toEqual(['retry']);
    h.sweep.mockResolvedValue([{ sweepId: 's1', status: 'failed', counts: null, error: 'Zernio 500', customerId: '111' }]);
    expect(await consumeSweeps([message()], deps())).toEqual(['done']);
  });

  it('drops a message whose workspace is being deleted, with no retry and no alarm in the log', async () => {
    h.countSweeps.mockRejectedValueOnce(new Error('Failed query', { cause: new WorkspaceDeletedError() }));
    const one = message();
    expect(await consumeSweeps([one], deps())).toEqual(['dropped']);
    expect(one.ack).toHaveBeenCalledTimes(1);
    expect(one.retry).not.toHaveBeenCalled();
    expect(h.sweep).not.toHaveBeenCalled();
    expect(logs.map(([level]) => level)).toEqual(['info', 'info']);
  });

  it('tells the sweeps to stop after 12 minutes, and leaves no timer behind', async () => {
    vi.useFakeTimers();
    try {
      const stopped: boolean[] = [];
      h.sweep.mockImplementation(async ({ stop }: { stop: AbortSignal }) => {
        await vi.advanceTimersByTimeAsync(MESSAGE_MS - 1);
        stopped.push(stop.aborted);
        await vi.advanceTimersByTimeAsync(1);
        stopped.push(stop.aborted);
        return [{ sweepId: 's1', status: 'ok', counts: null, customerId: '111', platform: 'google' }];
      });
      expect(await consumeSweeps([message({ ...BODY, kinds: ['daily'] })], deps())).toEqual(['done']);
      expect(stopped).toEqual([false, true]);
      // No time for more: the next hour tries Madison's rules. The usual spend is only for what the daily check read.
      expect(h.retryRules).not.toHaveBeenCalled();
      expect(h.followSpend).toHaveBeenCalledTimes(1);
      h.sweep.mockResolvedValue([{ sweepId: 's1', status: 'ok', counts: null, customerId: '111', platform: 'google' }]);
      await consumeSweeps([message()], deps());
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it('gives the kinds after a long sweep a delivery of their own, and runs no kind twice', async () => {
    let clock = NOW.getTime();
    const ended = new Set<string>();
    h.countSweeps.mockImplementation(async (_db: unknown, { kind }: { kind: string }) => (ended.has(kind) ? 1 : 0));
    h.sweep.mockImplementation(async ({ kind }: { kind: string }) => {
      ended.add(kind);
      clock += kind === 'daily' ? MESSAGE_MS - NEXT_KIND_MS + 1 : 1_000;
      return [{ sweepId: 's1', status: 'ok', counts: null, customerId: '111', platform: 'google', usualSpend: 250 }];
    });
    const run = deps({ now: () => new Date(clock) });
    const body = { ...BODY, kinds: ['hourly', 'daily', 'weekly'] };
    // Also when the message waited for a cap many times before.
    const first = message(body, MAX_ATTEMPTS);
    expect(await consumeSweeps([first], run)).toEqual(['retry']);
    expect(first.retry).toHaveBeenCalledWith({ delaySeconds: 1 });
    expect(first.ack).not.toHaveBeenCalled();
    // What the daily check read is used in the delivery that read it.
    expect(h.followSpend).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ measured: 250 }));
    const second = message(body, MAX_ATTEMPTS + 1);
    expect(await consumeSweeps([second], run)).toEqual(['done']);
    expect(second.ack).toHaveBeenCalledTimes(1);
    expect(h.sweep.mock.calls.map(([input]) => input.kind)).toEqual(['hourly', 'daily', 'weekly']);
  });
  it('follows the usual spend after the daily check, and a kind that is left never waits for it', async () => {
    let clock = NOW.getTime();
    let slow = 'hourly';
    const ended = new Set<string>();
    h.countSweeps.mockImplementation(async (_db: unknown, { kind }: { kind: string }) => (ended.has(kind) ? 1 : 0));
    h.sweep.mockImplementation(async ({ kind }: { kind: string }) => {
      ended.add(kind);
      clock += kind === slow ? MESSAGE_MS - NEXT_KIND_MS + 1 : 1_000;
      return [{ sweepId: 's1', status: 'ok', counts: null, customerId: '111', platform: 'google', usualSpend: 250 }];
    });
    h.followSpend.mockResolvedValue({ again: true });
    const run = deps({ now: () => new Date(clock) });
    const body = { ...BODY, kinds: ['hourly', 'daily', 'weekly'] };
    // The daily check is left: nothing to follow yet.
    const first = message(body);
    await consumeSweeps([first], run);
    expect(h.followSpend).not.toHaveBeenCalled();
    expect(first.retry).toHaveBeenCalledWith({ delaySeconds: 1 });
    // The weekly check is left: it comes at once, and not with the alerts that can move 20 minutes later.
    slow = 'daily';
    const second = message(body, 2);
    await consumeSweeps([second], run);
    expect(h.followSpend).toHaveBeenLastCalledWith(expect.objectContaining({ measured: 250 }));
    expect(second.retry).toHaveBeenCalledWith({ delaySeconds: 1 });
    ended.clear();
    ended.add('hourly').add('daily');
    const third = message(body, 3);
    await consumeSweeps([third], run);
    expect(third.retry).toHaveBeenCalledWith({ delaySeconds: 1200 });
  });
  it('gives the campaigns one by one 2 minutes less than the message has', async () => {
    await consumeSweeps([message()], deps());
    expect(h.sweep).toHaveBeenCalledWith(
      expect.objectContaining({ stop: expect.any(AbortSignal), slowReadsEnd: new Date(NOW.getTime() + MESSAGE_MS - 120_000) }),
    );
  });
  it('runs one message at a time unless asked for more, and never more than 5', async () => {
    let running = 0;
    let most = 0;
    h.sweep.mockImplementation(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return [{ sweepId: 's1', status: 'ok', counts: null }];
    });
    const batch = Array.from({ length: 12 }, () => message({ ...BODY, kinds: ['hourly'] }));
    expect(await consumeSweeps(batch, deps(), { concurrency: 50 })).toEqual(Array(12).fill('done'));
    expect(most).toBe(5);
    most = 0;
    await consumeSweeps(batch, deps());
    expect(most).toBe(1);
    most = 0;
    await consumeSweeps(batch, deps(), { concurrency: 2 });
    expect(most).toBe(2);
    most = 0;
    await consumeSweeps(batch, deps(), { concurrency: 0 });
    expect(most).toBe(1);
  });
});
