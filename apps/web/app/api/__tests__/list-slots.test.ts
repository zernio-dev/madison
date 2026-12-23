import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// The lists of ad accounts of one workspace, with the real statements on the real migrations: at most three calls to Zernio at a time.

const h = vi.hoisted(() => ({ db: null as unknown, workspace: 'w1' }));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => h.db }));
vi.mock('@madison/core/madison/active-workspace', async (original) => ({
  ...(await original<object>()),
  activeWorkspaceId: () => h.workspace,
}));

import { readAdAccountList } from '@madison/core/madison/setup/connect-ads';
import { takeListSlot, waitForListSlot } from '@madison/core/madison/setup/list-slots';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const NOW = new Date('2026-12-21T14:20:00Z');
const later = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
const CONNECTIONS = ['a', 'b', 'c', 'd', 'e'].map((letter) => letter.repeat(24));

const zernio = { now: 0, most: 0, asked: [] as string[] };
beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../../../packages/core/drizzle', import.meta.url)) });
  h.db = pg;
}, 60_000);
beforeEach(async () => {
  await pg.execute(sql`delete from madison_state`);
  h.workspace = 'w1';
  Object.assign(zernio, { now: 0, most: 0, asked: [] });
  vi.stubEnv('ZERNIO_API_KEY', 'sk_fake_key');
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = new URL(String(input));
    zernio.now += 1;
    zernio.most = Math.max(zernio.most, zernio.now);
    await new Promise((resolve) => setTimeout(resolve, 15));
    zernio.now -= 1;
    const connection = url.searchParams.get('connectionId');
    if (connection) zernio.asked.push(connection);
    const data = connection
      ? [{ platformAdAccountId: String(CONNECTIONS.indexOf(connection)), name: null, businessName: null, currency: 'EUR', timezone: 'UTC' }]
      : CONNECTIONS.map((id) => ({ id, platform: 'googleads', profileId: 'p', needsReconnect: false }));
    return Response.json({ data, pagination: { nextCursor: null } });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('gives three slots to a workspace, also to calls at the same time, and one more when one is given back or ends', async () => {
  const taken = await Promise.all(Array.from({ length: 6 }, () => takeListSlot(NOW)));
  const free = taken.filter((slot) => slot !== null);
  expect(free).toHaveLength(3);
  h.workspace = 'w2';
  expect(await takeListSlot(NOW)).not.toBeNull();
  h.workspace = 'w1';
  await free[0]!();
  expect(await takeListSlot(NOW)).not.toBeNull();
  expect(await takeListSlot(NOW)).toBeNull();
  // The slots of requests that stopped with no last word.
  expect(await takeListSlot(later(9))).toBeNull();
  expect(await takeListSlot(later(11))).not.toBeNull();
});

it('keeps a slot for as long as its holder works, and does not take it back after the end', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: NOW });
  const slotsNow = async () =>
    (await pg.execute<{ slots: Record<string, string> }>(sql`select pending_findings as slots from madison_state`)).rows[0]!.slots;
  try {
    const free = (await takeListSlot())!;
    await vi.advanceTimersByTimeAsync(6_000);
    await vi.waitFor(async () => expect(Object.values(await slotsNow())).toEqual([later(16).toISOString()]));
    await free();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await slotsNow()).toEqual({});
  } finally {
    vi.useRealTimers();
  }
});

it('asks Zernio at most three things at a time, however many pages and people of the workspace read their list', async () => {
  const lists = await Promise.all([
    readAdAccountList('google'),
    readAdAccountList('meta'),
    readAdAccountList('google'),
    readAdAccountList('google'),
  ]);
  expect(zernio.most).toBe(3);
  for (const { adAccounts, missing } of lists) {
    expect(adAccounts.map(({ connectionId }) => connectionId)).toEqual(CONNECTIONS);
    expect(missing).toBeNull();
  }
  expect(zernio.asked).toHaveLength(4 * CONNECTIONS.length);
  // Every slot was given back.
  expect(await Promise.all([takeListSlot(), takeListSlot(), takeListSlot()])).not.toContain(null);
});

it('says that it reads them already when no slot is free for too long', async () => {
  await Promise.all([takeListSlot(), takeListSlot(), takeListSlot()]);
  const busy = { status: 503, message: expect.stringContaining('Try again in a minute') };
  await expect(waitForListSlot(20)).rejects.toMatchObject(busy);
  // A database that does not answer gives no slot.
  h.db = null;
  try {
    await expect(waitForListSlot(20)).rejects.toMatchObject(busy);
  } finally {
    h.db = pg;
  }
});
