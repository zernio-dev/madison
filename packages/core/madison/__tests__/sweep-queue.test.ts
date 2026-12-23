import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  accounts: [] as { platform: string; customerId: string; enabled?: boolean }[],
  latest: {} as Record<string, Record<string, unknown>>,
  model: { claude: { state: 'ok' } } as object,
  orders: {} as Record<string, string>,
  stopped: null as Error | null,
}));
/** The orders of the hour, as the one row of `madison_state` keeps them: a second one of the same key is not taken. */
vi.mock('@madison/core/db', () => ({
  getDb: () => ({
    insert: () => ({
      values: ({ pendingFindings }: { pendingFindings: Record<string, string> }) => ({
        onConflictDoUpdate: () => ({
          returning: async () => {
            const [[key, hour]] = Object.entries(pendingFindings) as [[string, string]];
            if (h.orders[key] === hour) return [];
            h.orders[key] = hour;
            return [{ id: 'x' }];
          },
        }),
      }),
    }),
    update: () => ({ set: () => ({ where: async () => void (h.orders = {}) }) }),
  }),
}));
vi.mock('../active-workspace', () => ({ activeCompanyConfig: () => ({ accounts: h.accounts }), activeWorkspaceId: () => 'w1' }));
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
vi.mock('../setup/read-setup', () => ({ readModelLogin: async () => h.model }));

import { queueSweep, setCloudSweepQueue, type SweepOrder } from '../services/sweep-queue';

const NOW = new Date('2026-12-21T14:20:00Z');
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
  h.model = { claude: { state: 'ok' } };
  setCloudSweepQueue(async (orders) => void sent.push(...orders));
});
afterEach(() => setCloudSweepQueue(null));

describe('a check by hand in the cloud', () => {
  it('puts one order per ad account on the queue, or of the platform in view, and says when', async () => {
    expect(await queue()).toEqual({ queuedAt: NOW.toISOString(), platforms: ['google', 'meta'] });
    expect(sent).toEqual([order('1'), order('2')]);
    sent.length = 0;
    await queue({ platform: 'meta', kind: 'daily' });
    expect(sent).toEqual([order('2', 'daily')]);
  });

  it('says when it ran and when the next one can start, and queues nothing: the consumer runs a kind once an hour', async () => {
    h.latest = { 1: ran('2026-12-21T14:08:00Z'), 2: ran('2026-12-21T14:09:00Z') };
    await expect(queue()).rejects.toMatchObject({
      status: 409,
      message: 'The hourly check ran at 2026-12-21 14:09 UTC. The next one can start at 2026-12-21 15:00 UTC.',
    });
    expect(sent).toEqual([]);
    // The other ad account did not have it yet.
    h.latest = { 1: ran('2026-12-21T14:08:00Z'), 2: ran('2026-12-21T13:09:00Z') };
    // The page waits for the platforms that got an order, and for no other.
    expect(await queue()).toMatchObject({ platforms: ['meta'] });
    expect(sent).toEqual([order('2')]);
  });

  it('puts one order an hour on the queue that all workspaces share, whatever the number of presses', async () => {
    const presses = await Promise.allSettled([queue(), queue(), queue()]);
    expect(presses.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(sent).toHaveLength(2);
    await expect(queue()).rejects.toMatchObject({ status: 409, message: 'The hourly check already waits for its turn.' });
    // The next hour, and another kind, are other orders.
    await queue({ now: new Date('2026-12-21T15:01:00Z') });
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

  it('counts no run that died, and says that one runs', async () => {
    h.latest = { 1: ran('2026-12-21T14:08:00Z', { status: 'failed', error: 'abandoned: no end' }) };
    await queue({ platform: 'google' });
    expect(sent).toEqual([order('1')]);
    h.latest = { 1: ran('2026-12-21T14:19:00Z', { status: 'running' }) };
    await expect(queue({ platform: 'google' })).rejects.toMatchObject({ status: 409, message: 'The hourly check is already running.' });
  });

  it('asks for the model key before a daily or a weekly check, and never for an hourly one', async () => {
    h.model = { claude: { state: 'needed' } };
    for (const kind of ['daily', 'weekly'] as const)
      await expect(queue({ kind })).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('needs the API key of your model'),
      });
    expect(sent).toEqual([]);
    await queue();
    expect(sent).toHaveLength(2);
  });

  it('refuses with no ad account, with none switched on, and with no queue', async () => {
    h.accounts = [{ platform: 'google', customerId: '1', enabled: false }];
    await expect(queue()).rejects.toMatchObject({ status: 409, message: 'No ad account is switched on.' });
    await expect(queue({ platform: 'meta' })).rejects.toMatchObject({ status: 409, message: 'Choose an ad account first.' });
    setCloudSweepQueue(null);
    await expect(queue()).rejects.toMatchObject({ status: 503 });
  });
});
