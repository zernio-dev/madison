import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, beforeEach, expect, it } from 'vitest';

import {
  claimCheckSave,
  endCheckSave,
  holdCheckSave,
  markAlertsBehind,
  noteAlertWrites,
  noteMadeAlerts,
  noteSpend,
  noteSpendWaits,
  readCheckSave,
} from '@madison/core/madison/repositories/check-save.repository';
import type { MadisonDb } from '@madison/core/madison/types';

// The row of a save of the check settings, with the real statements on the real migrations.

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const NOW = new Date('2026-12-22T04:00:00.000Z');
const later = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
const claim = (now = NOW, workspaceId = 'w1') => claimCheckSave(db, { workspaceId, now, holdMs: 90_000 });

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);
beforeEach(() => pg.execute(sql`delete from madison_state`));

it('lets one save at a time hold a workspace, and lets it go at its end or at its time', async () => {
  const claims = await Promise.all([claim(), claim(), claim()]);
  expect(claims.filter(Boolean)).toEqual(['2026-12-22T04:01:30.000Z']);
  expect(await claim(NOW, 'w2')).not.toBeNull();
  expect(await claim(later(60))).toBeNull();
  const until = (await holdCheckSave(db, { workspaceId: 'w1', until: claims.find(Boolean)!, now: later(60), holdMs: 90_000 }))!;
  expect(until).toBe('2026-12-22T04:02:30.000Z');
  expect(await claim(later(100))).toBeNull();
  await endCheckSave(db, { workspaceId: 'w1', until, written: {} });
  expect(await claim(later(101))).not.toBeNull();
  // Its process stopped: the next save takes the row, and the old one can hold or end nothing.
  const next = (await claim(later(400)))!;
  expect(await holdCheckSave(db, { workspaceId: 'w1', until, now: later(401), holdMs: 90_000 })).toBeNull();
  await endCheckSave(db, { workspaceId: 'w1', until, written: {} });
  expect(await claim(later(402))).toBeNull();
  expect(next).toBe(later(490).toISOString());
});

it('keeps what Madison wrote, and that the alerts are behind until a save is done', async () => {
  expect(await readCheckSave(db, 'w1')).toEqual({ behind: false, written: {}, spend: {} });
  const first = (await claim())!;
  expect(await noteAlertWrites(db, { workspaceId: 'w1', until: first, written: { r1: ['a', 'b'], r2: ['c', 'd'] } })).toBe(true);
  await endCheckSave(db, { workspaceId: 'w1', until: first, written: null });
  // It let the row go: it can note nothing any more.
  expect(await noteAlertWrites(db, { workspaceId: 'w1', until: first, written: { r1: ['x'] } })).toBe(false);
  expect(await readCheckSave(db, 'w1')).toEqual({ behind: true, written: { r1: ['a', 'b'], r2: ['c', 'd'] }, spend: {} });
  const second = (await claim())!;
  await noteAlertWrites(db, { workspaceId: 'w1', until: second, written: { r1: ['b', 'e'] } });
  await endCheckSave(db, { workspaceId: 'w1', until: second, written: { r1: ['e'] } });
  expect(await readCheckSave(db, 'w1')).toEqual({ behind: false, written: { r1: ['e'], r2: ['c', 'd'] }, spend: {} });
  // What it made an alert from: an alert that has marks keeps them.
  await noteMadeAlerts(db, 'w1', { r1: ['z'], r3: ['f'] });
  expect((await readCheckSave(db, 'w1')).written).toEqual({ r1: ['e'], r2: ['c', 'd'], r3: ['f'] });
  // An alert that a person changed has no mark, until Madison notes again what it made it from.
  const third = (await claim())!;
  await endCheckSave(db, { workspaceId: 'w1', until: third, written: { r2: [] } });
  expect((await readCheckSave(db, 'w1')).written.r2!.filter(Boolean)).toEqual([]);
  await noteMadeAlerts(db, 'w1', { r1: ['z'], r2: ['h'] });
  expect((await readCheckSave(db, 'w1')).written).toEqual({ r1: ['e'], r2: ['h'], r3: ['f'] });
  await noteMadeAlerts(db, 'w4', { r4: ['g'] });
  expect(await readCheckSave(db, 'w4')).toEqual({ behind: false, written: { r4: ['g'] }, spend: {} });
  await markAlertsBehind(db, 'w1');
  await markAlertsBehind(db, 'w3');
  expect((await readCheckSave(db, 'w1')).written.r2).toEqual(['h']);
  expect((await readCheckSave(db, 'w3')).behind).toBe(true);
  expect((await readCheckSave(db, 'w2')).behind).toBe(false);
});

it("keeps Madison's own number of the usual spend of each ad account, also through a save", async () => {
  const note = { amount: 250, before: null, at: NOW, waits: true };
  await noteSpend(db, 'w1', '111', note);
  const until = (await claim())!;
  await noteSpend(db, 'w1', '222', { ...note, amount: 40, before: 100 });
  await noteSpend(db, 'w1', '111', { ...note, waits: false });
  await endCheckSave(db, { workspaceId: 'w1', until, written: { r1: ['a'] } });
  expect(await readCheckSave(db, 'w1')).toEqual({
    behind: false,
    written: { r1: ['a'] },
    spend: { '111': { ...note, waits: false }, '222': { ...note, amount: 40, before: 100 } },
  });
  // A note that cannot be read is none: the number in the settings then counts as a person's, and stays.
  await pg.execute(sql`update madison_state set pending_findings = pending_findings || '{"spend:111": "{"}'::jsonb`);
  expect(Object.keys((await readCheckSave(db, 'w1')).spend)).toEqual(['222']);
  expect((await readCheckSave(db, 'w2')).spend).toEqual({});
});

it('notes what Madison is about to write by itself, without asking an owner to bring the alerts together', async () => {
  const until = (await claim())!;
  expect(await noteAlertWrites(db, { workspaceId: 'w1', until, written: { r1: ['a', 'b'] }, behind: false })).toBe(true);
  await endCheckSave(db, { workspaceId: 'w1', until, written: null });
  expect(await readCheckSave(db, 'w1')).toEqual({ behind: false, written: { r1: ['a', 'b'] }, spend: {} });
});

it('lets go without the mark of another save that alerts are behind', async () => {
  const until = (await claim())!;
  await markAlertsBehind(db, 'w1');
  await endCheckSave(db, { workspaceId: 'w1', until, written: { r1: ['b'] }, keepsBehind: true });
  expect(await readCheckSave(db, 'w1')).toEqual({ behind: true, written: { r1: ['b'] }, spend: {} });
  expect(await claim()).not.toBeNull();
});

it('notes that alerts wait for the usual spend, and changes nothing else of the note', async () => {
  await noteSpendWaits(db, 'w1', '123');
  expect((await readCheckSave(db, 'w1')).spend).toEqual({});
  const at = new Date('2026-12-22T06:00:00.000Z');
  const until = (await claim())!;
  await noteSpend(db, 'w1', '123', { amount: 250.5, before: null, at, waits: false });
  await noteSpend(db, 'w1', '456', { amount: 90, before: 100, at, waits: false });
  await noteSpendWaits(db, 'w1', '123');
  await noteSpendWaits(db, 'w1', '789');
  expect((await readCheckSave(db, 'w1')).spend).toEqual({
    '123': { amount: 250.5, before: null, at, waits: true },
    '456': { amount: 90, before: 100, at, waits: false },
  });
  // No empty note for an ad account that has none.
  const [row] = (await pg.execute(sql`select pending_findings as values from madison_state`)).rows as { values: object }[];
  expect(Object.keys(row!.values)).not.toContain('spend:789');
  // The save that holds the row goes on.
  expect(await holdCheckSave(db, { workspaceId: 'w1', until, now: new Date(), holdMs: 1000 })).not.toBeNull();
});
