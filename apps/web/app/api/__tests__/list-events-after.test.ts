import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, expect, it } from 'vitest';

import { madisonEvents } from '@madison/core/db/schema/madison-events';
import { listEvents } from '@madison/core/madison/repositories/events.repository';
import type { MadisonDb } from '@madison/core/madison/types';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const NEWEST = Date.parse('2026-10-08T10:00:00.123Z');
const FILTER = { workspaceId: 'w1', customerId: '1', since: null };
const change = (n: number, at: number, workspaceId = 'w1') => ({
  id: n.toString(16).padStart(24, '0'),
  workspaceId,
  customerId: '1',
  type: 'change' as const,
  severity: 'info' as const,
  at: new Date(at),
  actor: `p${n}`,
});

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);

it('reads each event once from page to page, with many at one moment and new ones on top, and none of another workspace', async () => {
  // 230 events on 12 moments: each page of 20 ends inside a moment.
  const own = Array.from({ length: 230 }, (_, n) => change((n * 7919) % 100_003, NEWEST - (n % 12)));
  const other = Array.from({ length: 50 }, (_, n) => change(500_000 + n, NEWEST - (n % 12), 'w2'));
  await db.insert(madisonEvents).values([...own, ...other]);
  const all = (await listEvents(db, { ...FILTER, limit: 1000 })).map(({ id }) => id);
  expect(all).toHaveLength(230);

  const seen: string[] = [];
  let after: { at: Date; id: string } | undefined;
  for (let page = 0; page < 50; page++) {
    const read = await listEvents(db, { ...FILTER, limit: 20, after });
    seen.push(...read.map(({ id }) => id));
    await db.insert(madisonEvents).values(change(900_000 + page, NEWEST + 1000 + page));
    if (read.length < 20) break;
    const { at, id } = read.at(-1)!;
    after = { at, id };
  }
  expect(seen).toEqual(all);
});
