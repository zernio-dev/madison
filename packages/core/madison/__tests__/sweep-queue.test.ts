import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  accounts: [] as { platform: string; customerId: string; enabled?: boolean }[],
  latest: {} as Record<string, Record<string, unknown>>,
  model: { claude: { state: 'ok' } } as object,
  orders: {} as Record<string, string>,
  stopped: null as Error | null,
  schedules: { timeZone: 'UTC', hourly: '7 * * * *' as string | null, daily: '20 6 * * *', weekly: '40 6 * * 1' },
  requireModel: vi.fn(async () => {}),
}));
/** The orders of the hour, as the one row of `madison_state` keeps them: a second one of the same key is not taken. */
vi.mock('@madison/core/db', () => ({
  getDb: () => ({
    insert: () => ({
      values: ({ pendingFindings }: { pendingFindings: Record<string, string> }) => ({
        onConflictDoUpdate: () => ({
          returning: async () => {
            const [[key, order]] = Object.entries(pendingFindings) as [[string, string]];
            if (h.orders[key] === order) return [];
            h.orders[key] = order;
            return [{ id: 'x' }];
          },
        }),
      }),
    }),
    update: () => ({ set: () => ({ where: async () => void (h.orders = {}) }) }),
    select: () => ({ from: () => ({ where: async () => [{ orders: { ...h.orders } }] }) }),
  }),
}));
vi.mock('@madison/core/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../active-workspace', () => ({
  activeCompanyConfig: () => ({ accounts: h.accounts, schedules: h.schedules }),
  activeWorkspaceId: () => 'w1',
}));
vi.mock('../repositories/sweeps.repository', () => ({
  findLatestSweepsPerKind: async (_db: unknown, { customerId }: { customerId: string }) => ({ latest: h.latest[customerId] ?? {} }),
}));
// The places of a daily or weekly check: apps/web/app/api/__tests__/check-orders.test.ts has them, with a database.
vi.mock('../repositories/ended-sweeps', () => ({ nextSweepByHand: async () => null }));
vi.mock('../workspace-active', () => ({
  requireActiveWorkspace: async () => {
    if (h.stopped) throw h.stopped;
  },
}));
vi.mock('../services/require-model', () => ({ requireModel: h.requireModel }));
vi.mock('../setup/read-setup', () => ({ readModelLogin: async () => h.model }));

import { queueSweep, setCloudSweepQueue, type SweepOrder } from '../services/sweep-queue';

const NOW = new Date('2026-12-21T14:20:00Z');
/** From when on the page looks for the run of an order: the order's hour, so one that began a moment before the press counts too. */
const HOUR = '2026-12-21T14:00:00.000Z';
const sent: SweepOrder[] = [];
const ran = (at: string, over = {}) => ({ hourly: { status: 'ok', startedAt: new Date(at), error: null, ...over } });
const order = (customerId: string, kind = 'hourly') => ({
  v: 1,
  workspaceId: 'w1',
  customerId,
  hour: '2026-12-21T14:00:00.000Z',
  kinds: [kind],
});
const queue = (input: Partial<Parameters<typeof queueSweep>[0]> = {}) => queueSweep({ kind: 'hourly', now: NOW, ...input });

beforeEach(() => {
  sent.length = 0;
  h.accounts = [
    { platform: 'google', customerId: '1' },
    { platform: 'meta', customerId: '2' },
  ];
  h.latest = {};
  h.orders = {};
  h.stopped = null;
  h.schedules.hourly = '7 * * * *';
  vi.stubEnv('MADISON_MODE', 'cloud');
  h.model = { claude: { state: 'ok' } };
  setCloudSweepQueue(async (orders) => void sent.push(...orders));
});
afterEach(() => {
  setCloudSweepQueue(null);
  vi.unstubAllEnvs();
});

describe('a check by hand in the cloud', () => {
  it('puts one order per ad account on the queue, or of the platform in view, and says from when on the page looks for the runs', async () => {
    expect(await queue()).toEqual({ since: { google: HOUR, meta: HOUR } });
    expect(sent).toEqual([order('1'), order('2')]);
    sent.length = 0;
    await queue({ platform: 'meta', kind: 'daily' });
    expect(sent).toEqual([order('2', 'daily')]);
  });

  it('answers with the check that ended in this hour, and queues nothing: the consumer runs a kind once an hour', async () => {
    h.latest = { 1: ran('2026-12-21T14:08:00Z'), 2: ran('2026-12-21T14:09:00Z') };
    expect(await queue()).toEqual({ since: { google: '2026-12-21T14:08:00.000Z', meta: '2026-12-21T14:09:00.000Z' } });
    expect(sent).toEqual([]);
    expect(h.orders).toEqual({});
    // The other ad account did not have it yet.
    h.latest = { 1: ran('2026-12-21T14:08:00Z'), 2: ran('2026-12-21T13:09:00Z') };
    // The page waits for the platforms that got an order, and for no other.
    expect(await queue()).toEqual({ since: { meta: HOUR } });
    expect(sent).toEqual([order('2')]);
  });

  it('puts one order an hour on the queue that all workspaces share, whatever the number of presses', async () => {
    const presses = await Promise.allSettled([queue(), queue(), queue()]);
    expect(presses.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    expect(sent).toHaveLength(2);
    // The order that waits is the answer: the run that it starts, whenever that is.
    const waiting = { since: { google: '2026-12-21T14:00:00.000Z', meta: '2026-12-21T14:00:00.000Z' } };
    expect(await queue({ now: new Date('2026-12-21T14:40:00Z') })).toEqual(waiting);
    expect(sent).toHaveLength(2);
    // It can still wait early in the next hour. After that, and for another kind, there is another order.
    await queue({ now: new Date('2026-12-21T15:14:00Z') });
    expect(sent).toHaveLength(2);
    await queue({ now: new Date('2026-12-21T15:15:00Z') });
    await queue({ kind: 'daily' });
    expect(sent).toHaveLength(6);
  });

  it('orders nothing for a workspace that staff stopped, and says so', async () => {
    h.stopped = new Error('This workspace is suspended');
    await expect(queue()).rejects.toThrow('This workspace is suspended');
    expect(sent).toEqual([]);
    expect(h.orders).toEqual({});
  });

  it('lets the person try again when the queue did not take it', async () => {
    setCloudSweepQueue(async () => {
      throw new Error('queue down');
    });
    await expect(queue()).rejects.toThrow('queue down');
    setCloudSweepQueue(async (orders) => void sent.push(...orders));
    await queue();
    expect(sent).toHaveLength(2);
  });

  it('answers with the check that runs, and queues nothing', async () => {
    h.latest = { 1: ran('2026-12-21T14:19:00Z', { status: 'running' }) };
    expect(await queue({ platform: 'google' })).toEqual({ since: { google: '2026-12-21T14:19:00.000Z' } });
    expect(sent).toEqual([]);
    // Two ad accounts of which one is free: that one gets its check.
    expect(await queue()).toEqual({ since: { meta: HOUR } });
    expect(sent).toEqual([order('2')]);
  });

  it('starts one more after a check that died in this hour, also when that one was ordered by hand, and no second one', async () => {
    await queue({ platform: 'google', now: new Date('2026-12-21T14:07:00Z') });
    h.latest = { 1: ran('2026-12-21T14:08:00Z', { status: 'failed', error: 'abandoned: no end' }) };
    const presses = await Promise.all([queue({ platform: 'google' }), queue({ platform: 'google' })]);
    expect(sent).toEqual([order('1'), order('1')]);
    // Neither page takes the dead one for the answer.
    for (const { since } of presses) expect(since.google! > '2026-12-21T14:08:00.000Z').toBe(true);
    await queue({ platform: 'google' });
    expect(sent).toHaveLength(2);
  });

  it('asks for the model key before a daily or a weekly check, and never for an hourly one', async () => {
    h.model = { claude: { state: 'needed' } };
    for (const kind of ['daily', 'weekly'] as const)
      await expect(queue({ kind })).rejects.toMatchObject({
        status: 409,
        message: `The ${kind} check needs an AI key: Madison writes a review with it.`,
        details: { reason: 'no-key' },
      });
    expect(sent).toEqual([]);
    await queue();
    expect(sent).toHaveLength(2);
  });

  it('orders no daily or weekly check with no model, and the page can ask for one', async () => {
    const none = new Error('Madison needs a model first.');
    h.requireModel.mockRejectedValue(none);
    for (const kind of ['daily', 'weekly'] as const) await expect(queue({ kind })).rejects.toBe(none);
    expect(sent).toEqual([]);
    await queue();
    expect(sent).toHaveLength(2);
    h.requireModel.mockResolvedValue(undefined);
  });

  it('refuses with no ad account, with none switched on, and with no queue', async () => {
    h.accounts = [{ platform: 'google', customerId: '1', enabled: false }];
    await expect(queue()).rejects.toMatchObject({ status: 409, message: 'All your ad accounts are switched off in Madison.' });
    await expect(queue({ platform: 'google' })).rejects.toMatchObject({ message: 'Your Google Ads account is switched off in Madison.' });
    const none = { status: 409, details: { reason: 'no-account' } };
    await expect(queue({ platform: 'meta' })).rejects.toMatchObject({
      ...none,
      message: 'Madison has no Meta Ads account to check. Choose one.',
    });
    h.accounts = [];
    await expect(queue()).rejects.toMatchObject({ ...none, message: 'Madison has no ad account to check. Choose one.' });
  });

  it('says when the next check starts by itself with no queue, and nothing of it while the schedule is off', async () => {
    setCloudSweepQueue(null);
    const ours = 'Madison could not start this check. This is on our side.';
    const refused = () => queue().catch(({ status, message }) => [status, message.replace(/\(Error ID: [A-Z0-9]{8}\)$/, 'ID')]);
    expect(await refused()).toEqual([503, `${ours} The next one starts by itself at 2026-12-21 15:00 UTC. ID`]);
    h.schedules.hourly = null;
    expect(await refused()).toEqual([503, `${ours} ID`]);
  });
});
