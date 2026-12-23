import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import {
  analyticsEngineSink,
  type CounterStore,
  MemoryCounterStore,
  SqlCounterStore,
  type SqlStorageLike,
  windowEnd,
  windowKey,
} from '../counters';

/** A Durable Object's `ctx.storage.sql`, on Node's own SQLite. */
function doSql(): SqlStorageLike & { db: DatabaseSync } {
  const db = new DatabaseSync(':memory:');
  return {
    db,
    exec(query, ...bindings) {
      const statement = db.prepare(query);
      if (/^\s*select/i.test(query)) {
        const rows = statement.all(...bindings) as Record<string, unknown>[];
        return { toArray: () => rows };
      }
      statement.run(...bindings);
      return { toArray: () => [] };
    },
  };
}

const AT = new Date('2026-12-21T14:20:00.000Z');

describe('windows', () => {
  it('are UTC hours, days and months', () => {
    expect(windowKey('hour', AT)).toBe('2026-12-21T14');
    expect(windowKey('day', AT)).toBe('2026-12-21');
    expect(windowKey('month', AT)).toBe('2026-12');
    expect(windowEnd('hour', AT)).toEqual(new Date('2026-12-21T15:00:00.000Z'));
    expect(windowEnd('day', AT)).toEqual(new Date('2026-12-22T00:00:00.000Z'));
    expect(windowEnd('month', AT)).toEqual(new Date('2027-01-01T00:00:00.000Z'));
    expect(windowEnd('day', new Date('2026-12-31T23:59:59.999Z'))).toEqual(new Date('2027-01-01T00:00:00.000Z'));
  });
});

describe.each<[string, () => CounterStore]>([
  ['in memory', () => new MemoryCounterStore()],
  ['in Durable Object SQLite', () => new SqlCounterStore(doSql())],
])('the counter store %s', (_name, make) => {
  it('adds to the hour, the day and the month at once, per workspace and metric', async () => {
    const store = make();
    await store.add('acme', 'turns', 1, AT);
    await store.add('acme', 'turns', 2, new Date('2026-12-21T15:05:00.000Z'));
    await store.add('acme', 'turns', 4, new Date('2026-12-02T08:00:00.000Z'));
    await store.add('other', 'turns', 100, AT);
    await store.add('acme', 'emails', 50, AT);
    expect(await store.get('acme', 'turns', 'hour', AT)).toBe(1);
    expect(await store.get('acme', 'turns', 'day', AT)).toBe(3);
    expect(await store.get('acme', 'turns', 'month', AT)).toBe(7);
    expect(await store.get('acme', 'turns', 'month', new Date('2027-01-01T00:00:00.000Z'))).toBe(0);
    expect(await store.get('other', 'turns', 'day', AT)).toBe(100);
    expect(await store.get('acme', 'jobs', 'day', AT)).toBe(0);
  });

  it('keeps fractions (dollars)', async () => {
    const store = make();
    await store.add('acme', 'infraUsd', 0.25, AT);
    await store.add('acme', 'infraUsd', 0.5, AT);
    expect(await store.get('acme', 'infraUsd', 'month', AT)).toBeCloseTo(0.75, 10);
  });
});

describe('the SQLite store', () => {
  it('keeps its counts when the Durable Object starts again on the same storage', async () => {
    const sql = doSql();
    await new SqlCounterStore(sql).add('acme', 'jobs', 3, AT);
    expect(await new SqlCounterStore(sql).get('acme', 'jobs', 'day', AT)).toBe(3);
  });

  it('prunes old hours, days and months and keeps the ones still read', async () => {
    const sql = doSql();
    const store = new SqlCounterStore(sql);
    await store.add('acme', 'turns', 1, new Date('2025-10-01T10:00:00.000Z'));
    await store.add('acme', 'turns', 1, new Date('2026-11-01T10:00:00.000Z'));
    await store.add('acme', 'turns', 1, new Date('2026-12-18T10:00:00.000Z'));
    await store.add('acme', 'turns', 1, AT);
    store.prune(AT);
    const keys = sql.db
      .prepare('SELECT window_key FROM madison_limit_counters ORDER BY window_key')
      .all()
      .map((row) => row.window_key);
    expect(keys).toEqual(['2026-11', '2026-12', '2026-12-18', '2026-12-21', '2026-12-21T14']);
  });
});

describe('the Analytics Engine mirror', () => {
  it('writes one point: the workspace as index, the metric as blob, the amount as double', () => {
    const writeDataPoint = vi.fn();
    analyticsEngineSink({ writeDataPoint }).record({ workspaceId: 'acme', metric: 'turns', amount: 1, at: AT });
    expect(writeDataPoint).toHaveBeenCalledWith({ indexes: ['acme'], blobs: ['turns'], doubles: [1] });
  });
});
