import { describe, expect, it, vi } from 'vitest';
import { dispatchSweeps, sweepMessages, type CloudWorkspace } from './dispatch';
import { sweepMessageSchema, type SweepMessage } from './queue';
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
    { customerId: '111', enabled: true },
    { customerId: 'act_222', enabled: true },
  ],
  ...overrides,
});

describe('sweepMessages', () => {
  it('makes one message per enabled ad account of each workspace with a sweep due, and each passes the check', () => {
    const messages = sweepMessages(
      [
        workspace('acme'),
        workspace('bikes', { accounts: [{ customerId: '333', enabled: false }] }),
        workspace('quiet', { schedules: { ...DEFAULTS, hourly: null, daily: null, weekly: null } }),
      ],
      at('2026-12-21T06:00:00Z'),
    );
    expect(messages).toEqual([
      { v: 1, workspaceId: 'acme', customerId: '111', hour: '2026-12-21T06:00:00.000Z', kinds: ['hourly', 'daily', 'weekly'] },
      { v: 1, workspaceId: 'acme', customerId: 'act_222', hour: '2026-12-21T06:00:00.000Z', kinds: ['hourly', 'daily', 'weekly'] },
    ]);
    for (const message of messages) expect(sweepMessageSchema.parse(message)).toEqual(message);
  });
});

describe('dispatchSweeps', () => {
  const logger = () => ({ info: vi.fn(), error: vi.fn() });
  /** The two reads of a database with these workspaces. */
  const reads = (all: CloudWorkspace[]) => ({
    listIds: async () => all.map(({ id }) => id),
    readPage: async (ids: readonly string[]) => all.filter(({ id }) => ids.includes(id)),
  });

  it('sends the messages in batches of 100 at most', async () => {
    const many = Array.from({ length: 120 }, (_, index) => workspace(`w${index}`));
    const batches: SweepMessage[][] = [];
    const result = await dispatchSweeps({
      ...reads(many),
      queue: { sendBatch: async (messages) => void batches.push([...messages]) },
      now: at('2026-12-21T05:07:02Z'),
      logger: logger(),
    });
    expect(batches.map((batch) => batch.length)).toEqual([100, 100, 40]);
    expect(result).toEqual({ sent: 240, failed: 0 });
    expect(new Set(batches.flat().map((message) => message.hour))).toEqual(new Set(['2026-12-21T05:00:00.000Z']));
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

    it('queues each page before it reads the next one', async () => {
      const { result, steps } = run({});
      expect(await result).toEqual({ sent: 500, failed: 0 });
      expect(steps).toEqual(['read 100', 'sent 100', 'sent 100', 'read 100', 'sent 100', 'sent 100', 'read 50', 'sent 100']);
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
