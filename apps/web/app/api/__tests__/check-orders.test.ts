import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// "Run now" in the cloud, with the real statements on the real migrations: one order per kind, ad account and hour.

const h = vi.hoisted(() => ({ db: null as unknown, workspace: 'w1' }));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => h.db }));
vi.mock('@madison/core/madison/active-workspace', () => ({
  activeCompanyConfig: () => ({
    accounts: [
      { platform: 'google', customerId: '1' },
      { platform: 'meta', customerId: '2' },
    ],
  }),
  activeWorkspaceId: () => h.workspace,
}));
vi.mock('@madison/core/madison/setup/read-setup', () => ({ readModelLogin: async () => ({ claude: { state: 'ok' } }) }));

import { madisonSweeps } from '@madison/core/db/schema/madison-sweeps';
import { nextSweepPlace } from '@madison/core/madison/repositories/ended-sweeps';
import { queueSweep, setCloudSweepQueue } from '@madison/core/madison/services/sweep-queue';
import type { MadisonDb } from '@madison/core/madison/types';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const NOW = new Date('2026-12-21T14:20:00Z');
const sent: string[] = [];
const press = (input: Partial<Parameters<typeof queueSweep>[0]> = {}) => queueSweep({ kind: 'hourly', now: NOW, ...input });

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../../../packages/core/drizzle', import.meta.url)) });
  h.db = db;
}, 60_000);
beforeEach(async () => {
  await pg.execute(sql`delete from madison_state`);
  await pg.execute(sql`delete from madison_sweeps`);
  h.workspace = 'w1';
  sent.length = 0;
  setCloudSweepQueue(async (orders) => void sent.push(...orders.map((one) => `${one.workspaceId} ${one.kinds[0]} ${one.customerId}`)));
});
afterAll(() => setCloudSweepQueue(null));

it('takes one order an hour for each kind and ad account of a workspace, whatever the number of presses', async () => {
  const presses = await Promise.allSettled([press(), press(), press()]);
  expect(presses.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
  expect([...sent].sort()).toEqual(['w1 hourly 1', 'w1 hourly 2']);
  await expect(press({ platform: 'google' })).rejects.toMatchObject({ status: 409 });
  sent.length = 0;
  await press({ kind: 'daily', platform: 'google' });
  await press({ now: new Date('2026-12-21T15:00:00Z') });
  h.workspace = 'w2';
  await press({ platform: 'meta' });
  expect(sent).toEqual(['w1 daily 1', 'w1 hourly 1', 'w1 hourly 2', 'w2 hourly 2']);
});

it('starts a daily or weekly check by hand while fewer than two ran in the last 20 hours, and always leaves a place for the planned one', async () => {
  const of = { workspaceId: 'w1', customerId: '1', kind: 'daily' as const };
  const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
  const ran = async (hours: number, more: Partial<typeof madisonSweeps.$inferInsert> = {}) =>
    db.insert(madisonSweeps).values({ ...of, trigger: 'cron', status: 'ok', startedAt: ago(hours), ...more });
  const daily = () => press({ kind: 'daily', platform: 'google' });

  // The planned one of yesterday, and what does not count: another kind, account or workspace, and one that died.
  await ran(23);
  await ran(1, { kind: 'weekly' });
  await ran(1, { customerId: '2' });
  await ran(1, { workspaceId: 'w2' });
  await ran(1, { status: 'failed', error: 'abandoned: closed after 20 minutes' });
  await ran(15);
  await daily();
  expect(sent).toEqual(['w1 daily 1']);

  await pg.execute(sql`delete from madison_state`);
  // A check that ran and failed takes a place too.
  await ran(5, { status: 'failed', error: 'Zernio 500' });
  const refused = (time: string) => ({
    status: 409,
    message: `The daily check ran at least twice in the last 20 hours. You can start one again at ${time} UTC, if no planned one runs before then.`,
  });
  await expect(daily()).rejects.toMatchObject(refused('2026-12-21 19:21'));
  expect(sent).toHaveLength(1);
  // The person can start one at that minute, and not a minute before.
  await expect(press({ kind: 'daily', platform: 'google', now: new Date('2026-12-21T19:20:00Z') })).rejects.toMatchObject({ status: 409 });
  await press({ kind: 'daily', platform: 'google', now: new Date('2026-12-21T19:21:00Z') });
  expect(sent).toHaveLength(2);

  // The planned one has the third place; after it, the next one waits until the first of the three is 20 hours old.
  const place = (more = {}) => nextSweepPlace(db, { ...of, now: NOW, ...more });
  expect(await place()).toBeNull();
  await ran(2);
  expect(await place()).toEqual(new Date('2026-12-21T19:21:00Z'));
  expect(await place({ now: new Date('2026-12-21T19:21:00Z') })).toBeNull();
  expect(await place({ kind: 'weekly' })).toBeNull();
  // The hourly check has no such limit.
  for (const hours of [2, 3, 4, 5]) await ran(hours, { kind: 'hourly' });
  expect(await place({ kind: 'hourly' })).toBeNull();
  await press({ platform: 'google' });
  expect(sent).toEqual(['w1 daily 1', 'w1 daily 1', 'w1 hourly 1']);

  // Not in the hour of the last one either.
  await pg.execute(sql`delete from madison_sweeps`);
  await ran(20 - 1 / 6);
  await ran(1 / 6);
  await expect(daily()).rejects.toMatchObject(refused('2026-12-21 15:00'));
});

it('gives back only the orders that the queue did not take', async () => {
  await press({ kind: 'daily' });
  setCloudSweepQueue(async () => {
    throw new Error('queue down');
  });
  await expect(press()).rejects.toThrow('queue down');
  setCloudSweepQueue(async (orders) => void sent.push(...orders.map(({ customerId }) => customerId)));
  sent.length = 0;
  await press();
  expect(sent).toEqual(['1', '2']);
  await expect(press({ kind: 'daily' })).rejects.toMatchObject({ status: 409 });
});

it('gives the first order back when the second one could not be stored', async () => {
  let inserts = 0;
  h.db = new Proxy(db, {
    get(target, name) {
      if (name === 'insert' && ++inserts === 2) throw new Error('connection lost');
      const value = Reflect.get(target, name) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  try {
    await expect(press()).rejects.toThrow('connection lost');
  } finally {
    h.db = db;
  }
  expect(sent).toEqual([]);
  await press();
  expect([...sent].sort()).toEqual(['w1 hourly 1', 'w1 hourly 2']);
});
