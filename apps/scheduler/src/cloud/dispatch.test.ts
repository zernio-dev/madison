import { describe, expect, it, vi } from 'vitest';
import { dispatchSweeps, planRound, sweepMessages, type CloudWorkspace } from './dispatch';
import { sweepMessageSchema, type PlannedMessage } from './queue';
import { dueKinds, hourStartOf } from './sweep-kinds';

const DEFAULTS = { timeZone: 'UTC', hourly: '7 * * * *', daily: '20 6 * * *', weekly: '40 6 * * 1' };
const at = (iso: string) => new Date(iso);

describe('dueKinds', () => {
  it('runs the hourly sweep every hour, and the daily and weekly ones in the hour their cron fires', () => {
    expect(dueKinds(DEFAULTS, at('2026-12-21T05:00:00Z'))).toEqual(['hourly']);
    // 21 Dec 2026 is a Monday.
    expect(dueKinds(DEFAULTS, at('2026-12-21T06:00:00Z'))).toEqual(['hourly', 'daily', 'weekly']);
    expect(dueKinds(DEFAULTS, at('2026-12-22T06:00:00Z'))).toEqual(['hourly', 'daily']);
  });

  it("reads the crons in the workspace's own time zone, a half-hour offset too", () => {
    const newYork = { ...DEFAULTS, timeZone: 'America/New_York' };
    // 06:20 in New York in December is 11:20 UTC.
    expect(dueKinds(newYork, at('2026-12-22T06:00:00Z'))).toEqual(['hourly']);
    expect(dueKinds(newYork, at('2026-12-22T11:00:00Z'))).toEqual(['hourly', 'daily']);
    // 06:20 in Kolkata (UTC+5:30) is 00:50 UTC.
    const kolkata = { ...DEFAULTS, timeZone: 'Asia/Kolkata' };
    expect(dueKinds(kolkata, at('2026-12-22T00:00:00Z'))).toEqual(['hourly', 'daily']);
    expect(dueKinds(kolkata, at('2026-12-22T01:00:00Z'))).toEqual(['hourly']);
  });

  it('counts a cron at the first minute of the hour in that hour, not in the hour before', () => {
    const onTheHour = { ...DEFAULTS, daily: '0 7 * * *' };
    expect(dueKinds(onTheHour, at('2026-12-22T07:00:00Z'))).toContain('daily');
    expect(dueKinds(onTheHour, at('2026-12-22T06:00:00Z'))).not.toContain('daily');
  });

  it('runs the daily sweep once on the days the clocks change', () => {
    const berlin = { ...DEFAULTS, timeZone: 'Europe/Berlin', daily: '30 2 * * *' };
    const hoursWithDaily = (day: string) =>
      Array.from({ length: 24 }, (_, hour) => at(`${day}T${String(hour).padStart(2, '0')}:00:00Z`)).filter((hour) =>
        dueKinds(berlin, hour).includes('daily'),
      ).length;
    // 29 Mar 2026: 02:30 does not exist in Berlin; 25 Oct 2026: it exists twice.
    expect(hoursWithDaily('2026-03-29')).toBe(1);
    expect(hoursWithDaily('2026-10-25')).toBe(1);
    expect(hoursWithDaily('2026-12-22')).toBe(1);
  });

  it('runs nothing for a schedule that is off, and once an hour for a cron that fires more often', () => {
    expect(dueKinds({ ...DEFAULTS, hourly: null, daily: null, weekly: null }, at('2026-12-21T06:00:00Z'))).toEqual([]);
    expect(dueKinds({ ...DEFAULTS, hourly: '*/15 * * * *' }, at('2026-12-21T05:00:00Z'))).toEqual(['hourly']);
  });
});

describe('hourStartOf', () => {
  it('is the start of the UTC hour', () => {
    expect(hourStartOf(at('2026-12-21T06:07:31.250Z')).toISOString()).toBe('2026-12-21T06:00:00.000Z');
  });
});

const workspace = (id: string, overrides: Partial<CloudWorkspace> = {}): CloudWorkspace => ({
  id,
  schedules: DEFAULTS,
  accounts: [
    { customerId: '111', enabled: true, lastCheckAt: null, timeZone: 'UTC' },
    { customerId: 'act_222', enabled: true, lastCheckAt: at('2026-12-21T04:07:00Z'), timeZone: 'UTC' },
  ],
  ...overrides,
});

describe('sweepMessages', () => {
  it('makes a message for the hourly check of each enabled ad account, and one for its longer checks, and each passes the check', () => {
    const messages = sweepMessages(
      [
        workspace('acme'),
        workspace('bikes', { accounts: [{ customerId: '333', enabled: false, lastCheckAt: null, timeZone: 'UTC' }] }),
        workspace('quiet', { schedules: { ...DEFAULTS, hourly: null, daily: null, weekly: null } }),
      ],
      at('2026-12-21T06:00:00Z'),
    );
    const common = { v: 1, workspaceId: 'acme', hour: '2026-12-21T06:00:00.000Z' };
    const both = (customerId: string, lastCheckAt: Date | null) => [
      { message: { ...common, customerId, kinds: ['hourly'] }, lastCheckAt },
      { message: { ...common, customerId, kinds: ['daily', 'weekly'] }, lastCheckAt },
    ];
    expect(messages).toEqual([...both('111', null), ...both('act_222', at('2026-12-21T04:07:00Z'))]);
    for (const { message } of messages) expect(sweepMessageSchema.parse(message)).toEqual(message);
  });

  describe('the second try of a daily check', () => {
    const second = { hour: '2026-12-21T09:00:00.000Z', of: '2026-12-21T06:00:00.000Z', why: 'answer 503' };
    const daily = (hour: string, account: object = {}, schedules: object = {}) =>
      sweepMessages(
        [
          workspace('acme', {
            schedules: { ...DEFAULTS, ...schedules },
            accounts: [{ customerId: '111', enabled: true, lastCheckAt: null, timeZone: 'UTC', second, ...account }],
          }),
        ],
        at(hour),
      )
        .map(({ message }) => message)
        .filter(({ kinds }) => kinds.includes('daily'));

    it('is a message of its hour that names the hour of the first one', () => {
      const [message, ...more] = daily('2026-12-21T09:00:00Z');
      expect(message).toEqual({
        v: 1,
        workspaceId: 'acme',
        customerId: '111',
        hour: '2026-12-21T09:00:00.000Z',
        kinds: ['daily'],
        after: second.of,
      });
      expect(sweepMessageSchema.parse(message)).toEqual(message);
      expect([more, daily('2026-12-21T08:00:00Z')]).toEqual([[], []]);
    });

    it('comes in a later hour when the cron missed its own one, until the day of the ad account is over', () => {
      expect(daily('2026-12-21T10:00:00Z')).toHaveLength(1);
      expect(daily('2026-12-21T23:00:00Z')).toHaveLength(1);
      expect(daily('2026-12-21T23:00:00Z', { timeZone: 'Europe/Madrid' })).toEqual([]);
      expect(daily('2026-12-22T00:00:00Z')).toEqual([]);
    });

    it('does not come beside the daily check of a new day, on an account that is off, or with the daily checks off', () => {
      const [planned, ...more] = daily('2026-12-22T06:00:00Z');
      expect([planned?.after, more]).toEqual([undefined, []]);
      // The hour of the daily check moved on the same day.
      expect(daily('2026-12-21T09:00:00Z', {}, { daily: '20 9 * * *' }).map(({ after }) => after)).toEqual([undefined]);
      expect(daily('2026-12-21T09:00:00Z', { enabled: false })).toEqual([]);
      expect(daily('2026-12-21T09:00:00Z', {}, { daily: null })).toEqual([]);
    });

    it('takes the first places again when it still waits from an hour before: the new daily checks come after it', () => {
      const hour = at('2026-12-21T10:00:00Z');
      const waits = (id: string) =>
        workspace(id, {
          accounts: [{ customerId: '111', enabled: true, lastCheckAt: at('2026-12-21T09:30:00Z'), timeZone: 'UTC', second }],
        });
      const fresh = (id: string) =>
        workspace(id, {
          schedules: { ...DEFAULTS, daily: '20 10 * * *' },
          accounts: [{ customerId: '111', enabled: true, lastCheckAt: null, timeZone: 'UTC' }],
        });
      const { messages } = planRound(sweepMessages([fresh('n1'), waits('w1'), fresh('n2'), waits('w2')], hour), { hour, now: hour });
      const daily = messages.filter(({ message }) => message.kinds.includes('daily')).sort((a, b) => a.delaySeconds - b.delaySeconds);
      expect(daily.map(({ message }) => message.workspaceId)).toEqual(['w1', 'w2', 'n1', 'n2']);
    });

    it('is planned after the hourly checks of the hour, as each daily one', () => {
      const hour = at('2026-12-21T09:00:00Z');
      const all = sweepMessages(
        Array.from({ length: 6 }, (_, index) =>
          workspace(`w${index}`, { accounts: [{ customerId: '111', enabled: true, lastCheckAt: null, timeZone: 'UTC', second }] }),
        ),
        hour,
      );
      const { messages, fits } = planRound(all, { hour, now: hour });
      const delays = (kind: string) =>
        messages.filter(({ message }) => message.kinds.some((one) => one === kind)).map((one) => one.delaySeconds);
      expect(Math.min(...delays('daily'))).toBeGreaterThan(Math.max(...delays('hourly')));
      expect(delays('daily').map((delay, index, list) => (index ? delay - list[index - 1]! : 35))).toEqual(Array(6).fill(35));
      expect(fits).toBe(true);
    });
  });
});

describe('planRound', () => {
  const hour = at('2026-12-21T05:00:00Z');
  const due = (workspaceId: string, lastCheckAt: Date | null, kinds: ('hourly' | 'daily' | 'weekly')[] = ['hourly']) => ({
    message: { v: 1 as const, workspaceId, customerId: '1', hour: hour.toISOString(), kinds },
    lastCheckAt,
  });
  const plan = (all: ReturnType<typeof due>[], now = hour, before?: number[]) =>
    planRound(all, { hour, now, before }).messages.map(({ message, delaySeconds }) => [message.workspaceId, delaySeconds] as const);
  const many = (count: number, kinds?: ('hourly' | 'daily' | 'weekly')[]) =>
    Array.from({ length: count }, (_, index) => due(`w${index}`, null, kinds));

  it('gives each hourly check its own delay, the longest wait first, and the daily ones after all of them', () => {
    const all = [
      due('a', at('2026-12-21T04:10:00Z')),
      due('b', at('2026-12-21T03:10:00Z'), ['daily', 'weekly']),
      due('b', at('2026-12-21T03:10:00Z')),
      due('c', null),
      due('d', at('2026-12-21T04:20:00Z'), ['daily']),
    ];
    expect(plan(all)).toEqual([
      ['c', 0],
      ['b', 10],
      ['a', 20],
      ['b', 30],
      // The daily and the weekly check of `b` take two places.
      ['d', 100],
    ]);
  });

  it('goes on with the daily checks in the hours after, each time after the hourly ones, and behind those of the hours before', () => {
    const daily = plan([...many(200), ...many(200, ['daily'])]).slice(200);
    const minutesOf = (delay: number) => Math.floor(delay / 60) % 60;
    // 200 hourly checks take the first 33 minutes of each hour.
    for (const [, delay] of daily) expect([minutesOf(delay) >= 33, minutesOf(delay) < 55]).toEqual([true, true]);
    expect(daily.at(-1)![1]).toBeLessThan(6 * 3600);
    for (let index = 1; index < daily.length; index += 1) expect(daily[index]![1] - daily[index - 1]![1]).toBeGreaterThanOrEqual(35);
    // An hour later the ones of a second time zone wait until the first ones are through.
    const second = plan([...many(200), ...many(3, ['daily'])], hour, [0, 200]).slice(200);
    expect(second[0]![1]).toBe(daily.at(-1)![1] + 35 - 3600);
    // What was due long before is through.
    expect(plan(many(1, ['daily']), hour, [90, 0, 0])).toEqual([['w0', 0]]);
  });

  it('holds no message back for longer than Cloudflare allows', () => {
    const daily = plan([...many(900), ...many(900, ['daily', 'weekly'])])
      .slice(900)
      .map(([, delay]) => delay);
    expect(Math.max(...daily)).toBeLessThanOrEqual(12 * 3600);
    // They share the hours: no more of them come at one moment.
    for (let index = 1; index < daily.length; index += 1) expect(daily[index]! - daily[index - 1]!).toBeGreaterThanOrEqual(40);
  });

  it('says when the daily checks of one hour need the place of the first checks', () => {
    const fits = (count: number) => planRound([...many(count), ...many(count, ['daily'])], { hour, now: hour }).fits;
    expect([fits(250), fits(260)]).toEqual([true, false]);
    // Also a few of them, after so many hourly ones that these leave no time.
    const few = (hourly: number) => planRound([...many(hourly), ...many(2, ['daily'])], { hour, now: hour }).fits;
    expect([few(288), few(290)]).toEqual([true, false]);
  });

  it('leaves about 20 seconds between two ad accounts of one workspace, and gives the place between to others', () => {
    expect(plan([due('a', null), due('a', null), due('b', null), due('a', null), due('c', null)])).toEqual([
      ['a', 0],
      ['b', 10],
      ['a', 20],
      ['c', 30],
      ['a', 40],
    ]);
  });

  it('leaves that space also at the end of the round, where the ad accounts of one workspace come last', () => {
    const waited = (id: string, index: number) => due(id, new Date(hour.getTime() - 3_600_000 + index));
    const all = [...many(250), ...Array.from({ length: 50 }, (_, index) => waited('big', index))];
    const times = plan(all).flatMap(([id, delay]) => (id === 'big' ? [delay] : []));
    expect(times.at(-1)).toBeLessThanOrEqual(55 * 60);
    for (let index = 1; index < times.length; index += 1) expect(times[index]! - times[index - 1]!).toBeGreaterThanOrEqual(20);
    // Each place has one check.
    expect(new Set(plan(all).map(([, delay]) => delay)).size).toBe(300);
    // More ad accounts than fit with this space: they share the hour.
    const alone = plan(Array.from({ length: 330 }, () => due('big', null))).map(([, delay]) => delay);
    expect(new Set(alone).size).toBe(330);
    expect(Math.max(...alone)).toBeLessThanOrEqual(55 * 60);
  });

  it('ends 55 minutes after the start of the hour, also when it begins late', () => {
    const last = (now?: Date) => Math.max(...plan(many(1000), now).map(([, delay]) => Number(delay)));
    expect(last()).toBeLessThanOrEqual(55 * 60);
    expect(last(at('2026-12-21T05:10:00Z'))).toBeLessThanOrEqual(45 * 60);
    expect(last(at('2026-12-21T06:10:00Z'))).toBe(0);
    // The daily checks keep their time too, also in the hours after: a cron that is ten minutes late takes ten minutes off each delay.
    const daily = (now?: Date) => plan([...many(200), ...many(200, ['daily'])], now).slice(200);
    const late = daily(at('2026-12-21T05:10:00Z'));
    expect(late).toEqual(daily().map(([id, delay]) => [id, delay - 600]));
  });
});

describe('dispatchSweeps', () => {
  const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
  /** The two reads of a database with these workspaces. */
  const reads = (all: CloudWorkspace[]) => ({
    listIds: async () => all.map(({ id }) => id),
    readPage: async (ids: readonly string[]) => all.filter(({ id }) => ids.includes(id)),
  });

  it('sends the messages in batches of 100 at most', async () => {
    const many = Array.from({ length: 120 }, (_, index) => workspace(`w${index}`));
    const batches: PlannedMessage[][] = [];
    const result = await dispatchSweeps({
      ...reads(many),
      queue: { sendBatch: async (messages) => void batches.push([...messages]) },
      now: at('2026-12-21T05:07:02Z'),
      logger: logger(),
    });
    expect(batches.map((batch) => batch.length)).toEqual([100, 100, 40]);
    expect(result).toEqual({ sent: 240, failed: 0 });
    expect(new Set(batches.flat().map(({ message }) => message.hour))).toEqual(new Set(['2026-12-21T05:00:00.000Z']));
  });

  it('says in one line that the hour is too short for the round, and only then', async () => {
    const warned = async (accounts: number) => {
      const log = logger();
      const all = Array.from({ length: accounts / 2 }, (_, index) => workspace(`w${index}`));
      const { sent } = await dispatchSweeps({
        ...reads(all),
        queue: { sendBatch: async () => undefined },
        now: at('2026-12-21T05:00:00Z'),
        logger: log,
      });
      expect(sent).toBe(accounts);
      return log.warn.mock.calls;
    };
    expect(await warned(330)).toEqual([]);
    expect(await warned(332)).toEqual([
      [expect.stringContaining('The hour is too short'), { hour: '2026-12-21T05:00:00.000Z', hourly: 332, daily: 0 }],
    ]);
  });

  it('tries a refused batch three times, then logs it and still sends the next one', async () => {
    const log = logger();
    const sleep = vi.fn(async () => undefined);
    const tries: number[] = [];
    const result = await dispatchSweeps({
      ...reads(Array.from({ length: 60 }, (_, index) => workspace(`w${index}`))),
      queue: {
        sendBatch: async (messages) => {
          tries.push(messages.length);
          if (messages.length === 100) throw new Error('Too Many Requests');
        },
      },
      now: at('2026-12-21T05:07:00Z'),
      logger: log,
      sleep,
    });
    expect(tries).toEqual([100, 100, 100, 20]);
    expect(sleep.mock.calls).toEqual([[1_000], [5_000]]);
    expect(result).toEqual({ sent: 20, failed: 100 });
    expect(log.error).toHaveBeenCalledWith(
      'Sweep messages not queued',
      expect.objectContaining({ messages: 100, error: 'Too Many Requests' }),
    );
  });

  it('sends a batch that a second try takes', async () => {
    let call = 0;
    const result = await dispatchSweeps({
      ...reads([workspace('acme')]),
      queue: {
        sendBatch: async () => {
          call += 1;
          if (call === 1) throw new Error('Too Many Requests');
        },
      },
      now: at('2026-12-21T05:07:00Z'),
      logger: logger(),
      sleep: async () => undefined,
    });
    expect(result).toEqual({ sent: 2, failed: 0 });
  });

  it.each(['listIds', 'readPage'] as const)('reads again when %s fails, and throws when it still fails', async (name) => {
    const good = reads([workspace('acme')]);
    const flaky = vi.fn().mockRejectedValueOnce(new Error('connection refused')).mockImplementation(good[name]);
    const queue = { sendBatch: vi.fn(async () => undefined) };
    const common = { ...good, queue, now: at('2026-12-21T05:07:00Z'), logger: logger(), sleep: async () => undefined };
    expect(await dispatchSweeps({ ...common, [name]: flaky })).toEqual({ sent: 2, failed: 0 });
    const down = vi.fn(async () => Promise.reject(new Error('connection refused')));
    await expect(dispatchSweeps({ ...common, [name]: down })).rejects.toThrow('connection refused');
    expect(down).toHaveBeenCalledTimes(3);
  });

  describe('with many workspaces', () => {
    const many = Array.from({ length: 250 }, (_, index) => workspace(`w${String(index).padStart(3, '0')}`));
    const run = (more: Partial<Parameters<typeof dispatchSweeps>[0]>) => {
      const log = logger();
      const steps: string[] = [];
      const base = reads(many);
      const result = dispatchSweeps({
        listIds: base.listIds,
        readPage: async (ids) => {
          steps.push(`read ${ids.length}`);
          return base.readPage(ids);
        },
        queue: { sendBatch: async (messages) => void steps.push(`sent ${messages.length}`) },
        now: at('2026-12-21T05:07:00Z'),
        logger: log,
        sleep: async () => undefined,
        ...more,
      });
      return { result, steps, log };
    };

    it('reads all pages before it sends the first message: the order of the round needs all of them', async () => {
      const { result, steps } = run({});
      expect(await result).toEqual({ sent: 500, failed: 0 });
      expect(steps).toEqual(['read 100', 'read 100', 'read 50', ...Array(5).fill('sent 100')]);
    });

    it('queues the other pages when one cannot be read, and then fails', async () => {
      const base = reads(many);
      const readPage = async (ids: readonly string[]) => {
        if (ids.includes('w000')) throw new Error('a row that does not open');
        return base.readPage(ids);
      };
      const { result, steps, log } = run({ readPage });
      await expect(result).rejects.toThrow('a row that does not open');
      expect(steps).toEqual(['sent 100', 'sent 100', 'sent 100']);
      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('could not be read'), expect.objectContaining({ workspaces: 100 }));
      const [, { workspaceIds }] = log.error.mock.calls.find(([, about]) => 'workspaceIds' in about)!;
      expect([workspaceIds.length, workspaceIds[0]]).toEqual([100, 'w000']);
    });

    it('begins no page after ten minutes, says how many are left, and fails', async () => {
      let time = 0;
      const base = reads(many);
      const readPage = async (ids: readonly string[]) => {
        time += 6 * 60_000;
        return base.readPage(ids);
      };
      const { result, steps, log } = run({ readPage, clock: () => time });
      await expect(result).rejects.toThrow('The time for the read');
      expect(steps).toEqual(['sent 100', 'sent 100', 'sent 100', 'sent 100']);
      expect(log.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ workspaces: 50 }));
    });
  });
});
