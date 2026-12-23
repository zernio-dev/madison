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

  it('sends the messages in batches of 100 at most', async () => {
    const many = Array.from({ length: 120 }, (_, index) => workspace(`w${index}`));
    const batches: SweepMessage[][] = [];
    const result = await dispatchSweeps({
      workspaces: async () => many,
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
      workspaces: async () => Array.from({ length: 60 }, (_, index) => workspace(`w${index}`)),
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
      workspaces: async () => [workspace('acme')],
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

  it('reads the workspaces again when the read fails, and throws when it still fails', async () => {
    const flaky = vi
      .fn()
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValueOnce([workspace('acme')]);
    const queue = { sendBatch: vi.fn(async () => undefined) };
    const common = { queue, now: at('2026-12-21T05:07:00Z'), logger: logger(), sleep: async () => undefined };
    expect(await dispatchSweeps({ ...common, workspaces: flaky })).toEqual({ sent: 2, failed: 0 });
    const down = vi.fn(async () => Promise.reject(new Error('connection refused')));
    await expect(dispatchSweeps({ ...common, workspaces: down })).rejects.toThrow('connection refused');
    expect(down).toHaveBeenCalledTimes(3);
  });
});
