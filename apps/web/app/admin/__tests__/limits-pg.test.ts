import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { Database } from '@madison/core/db';
import { madisonAudit, madisonUsage, madisonWorkspaces } from '@madison/core/db';
import { clearFlag, flagWorkspace, GLOBAL_AUDIT_SCOPE, setUserCaps, setWorkspaceCaps, suspendWorkspace } from '@madison/core/limits/admin';
import { MemoryCounterStore } from '@madison/core/limits/counters';
import { WorkspaceLimits } from '@madison/core/limits/enforce';
import { checkKillSwitch } from '@madison/core/limits/kill-switch';
import {
  countSignUpsToday,
  listAdminWorkspaces,
  listLimitsAudit,
  loadWorkspaceLimits,
  getStaffDb,
  PgAuditLog,
  PgLimitsRepository,
  PgSpendLedger,
  pgUsageSink,
  recordStaffAlert,
  workspaceCost,
} from '@madison/core/limits/pg';
import { readCaps } from '@madison/core/limits/policy';
import type { StaffAlert } from '@madison/core/limits/staff-alert';

import { createTestDatabase } from '@/libs/auth/__tests__/sign-in-harness';

const NOW = new Date('2026-12-21T14:20:00.000Z');
let db: Database;

async function workspace(id: string, name: string, status: 'active' | 'suspended' | 'deleting' = 'active', createdAt = NOW) {
  await db.insert(madisonWorkspaces).values({ id, name, slug: id, status, createdAt, updatedAt: createdAt });
}

beforeAll(async () => {
  db = await createTestDatabase();
  await workspace('acme', 'Acme');
  await workspace('beta', 'Beta Co');
  await workspace('gone', 'Gone', 'deleting');
  await workspace('old', 'Old one', 'active', new Date('2026-12-20T23:59:59.000Z'));
}, 30_000);

describe('the Postgres side of the limits', () => {
  it('mirrors turns, jobs and dollars into the day row, adding up, and sums the day for the kill switch', async () => {
    const limits = new WorkspaceLimits({
      workspaceId: 'acme',
      caps: readCaps({}),
      status: 'active',
      store: new MemoryCounterStore(),
      sinks: [pgUsageSink(db)],
      now: () => NOW,
    });
    await limits.startTurn();
    await limits.startTurn();
    await limits.startJob();
    await limits.recordUsage({ sandboxSeconds: 3600, cpuSeconds: 225 });
    await limits.recordTokens(500);
    const rows = await db
      .select()
      .from(madisonUsage)
      .where(sql`${madisonUsage.workspaceId} = 'acme'`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ day: '2026-12-21', turns: 2, jobs: 1 });
    expect(rows[0]!.costUsd).toBeCloseTo(0.0145, 4);
    await pgUsageSink(db).record({ workspaceId: 'beta', metric: 'infraUsd', amount: 1.5, at: NOW });
    await pgUsageSink(db).record({ workspaceId: 'beta', metric: 'infraUsd', amount: 9, at: new Date('2026-12-20T10:00:00Z') });
    expect(await new PgSpendLedger(db).totalUsdOn('2026-12-21')).toBeCloseTo(1.5145, 4);
    expect(await new PgSpendLedger(db).totalUsdOn('2026-01-01')).toBe(0);
  });

  it('counts the workspaces made since 00:00 UTC', async () => {
    expect(await countSignUpsToday(db, NOW)).toBe(3);
  });

  it('writes each staff change and its audit row together, and a refused one writes neither', async () => {
    const repo = new PgLimitsRepository(db);
    await setWorkspaceCaps(repo, { workspaceId: 'beta', actorUserId: 'staff-1', caps: { turnsPerHour: '90' } });
    await suspendWorkspace(repo, { workspaceId: 'beta', actorUserId: 'staff-1', reason: 'abuse' });
    await flagWorkspace(repo, { workspaceId: 'acme', actorUserId: null, reason: 'cpu', at: NOW });
    expect(await repo.read('beta')).toEqual({
      workspaceId: 'beta',
      status: 'suspended',
      overrides: { turnsPerHour: 90 },
      flaggedAt: null,
      flagReason: null,
    });
    expect(await repo.read('acme')).toMatchObject({ status: 'active', flaggedAt: NOW, flagReason: 'cpu' });
    expect(await repo.read('nobody')).toBeNull();

    // A workspace that is being deleted takes no other limits, and no audit row stays.
    const before = (await db.select().from(madisonAudit)).length;
    await expect(setWorkspaceCaps(repo, { workspaceId: 'gone', actorUserId: 'staff-1', caps: { turnsPerHour: 1 } })).rejects.toThrow(
      'being deleted',
    );
    expect((await db.select().from(madisonAudit)).length).toBe(before);
    // Staff suspend it all the same: it stays `deleting`, and the log says it.
    await suspendWorkspace(repo, { workspaceId: 'gone', actorUserId: 'staff-1', reason: 'abuse' });
    expect((await repo.read('gone'))?.status).toBe('deleting');

    await clearFlag(repo, { workspaceId: 'acme', actorUserId: 'staff-2' });
    expect((await repo.read('acme'))?.flaggedAt).toBeNull();
    const log = await listLimitsAudit(db);
    expect(log.map((row) => [row.workspaceId, row.action, row.actorUserId])).toEqual(
      expect.arrayContaining([
        ['beta', 'limits.caps_set', 'staff-1'],
        ['beta', 'limits.suspended', 'staff-1'],
        ['gone', 'limits.suspended', 'staff-1'],
        ['acme', 'limits.flagged', null],
        ['acme', 'limits.flag_cleared', 'staff-2'],
      ]),
    );
    expect(log).toHaveLength(5);
  });

  it("gives a Durable Object the workspace's status and caps", async () => {
    const base = readCaps({});
    expect(await loadWorkspaceLimits(db, 'beta', base)).toEqual({
      status: 'suspended',
      caps: { ...base, turnsPerHour: 90 },
      overrides: { turnsPerHour: 90 },
    });
    expect(await loadWorkspaceLimits(db, 'nobody', base)).toBeNull();
  });

  it('lists workspaces for the admin page: flagged first, then by spend this month; search by id or name', async () => {
    await flagWorkspace(new PgLimitsRepository(db), { workspaceId: 'old', actorUserId: null, reason: 'cpu', at: NOW });
    const all = await listAdminWorkspaces(db, { now: NOW });
    expect(all.map((row) => row.id)).toEqual(['old', 'beta', 'acme', 'gone']);
    expect(all.find((row) => row.id === 'beta')).toMatchObject({ monthUsd: 10.5, status: 'suspended', overrides: { turnsPerHour: 90 } });
    expect(all.find((row) => row.id === 'acme')).toMatchObject({ monthTurns: 2, monthJobs: 1 });
    expect((await listAdminWorkspaces(db, { now: NOW, search: 'beta co' })).map((row) => row.id)).toEqual(['beta']);
    expect((await listAdminWorkspaces(db, { now: NOW, search: '%' })).map((row) => row.id)).toEqual([]);
    // Next month starts from nothing.
    expect((await listAdminWorkspaces(db, { now: new Date('2027-01-02T00:00:00Z') })).every((row) => row.monthUsd === 0)).toBe(true);
  });

  it('a staff alert is one row, and stays seven days on the workspace, which comes before the ones that cost more', async () => {
    const alert: StaffAlert = {
      workspaceId: 'gone',
      stage: 'high',
      cap: 'modelTokensPerDay',
      window: '2026-12-21',
      used: 21_000_000,
      max: 200_000_000,
      costUsd: await workspaceCost('beta', NOW, db),
    };
    expect(alert.costUsd).toEqual({ today: 1.5, month: 10.5 });
    expect(await recordStaffAlert(alert, NOW, db)).toBe(true);
    expect(await recordStaffAlert({ ...alert, used: 22_000_000 }, NOW, db)).toBe(false);
    const later = new Date(NOW.getTime() + 60_000);
    expect(await recordStaffAlert({ ...alert, stage: 'reached', used: 200_000_000 }, later, db)).toBe(true);
    // A change that found no room, and then the real use: each has its own mark.
    const storage = { ...alert, cap: 'storageMb', max: 500 } as const;
    expect(await recordStaffAlert({ ...storage, stage: 'reached', used: 600, refused: true }, NOW, db)).toBe(true);
    expect(await recordStaffAlert({ ...storage, window: '2026-12', used: 260 }, later, db)).toBe(true);
    const list = await listAdminWorkspaces(db, { now: later });
    expect(list.map((row) => row.id)).toEqual(['old', 'gone', 'beta', 'acme']);
    expect(list[1]!.alerts).toHaveLength(3);
    expect(list[1]!.alerts).toEqual(
      expect.arrayContaining([
        { stage: 'reached', cap: 'modelTokensPerDay', window: '2026-12-21', used: 200_000_000, max: 200_000_000, refused: false },
        { stage: 'high', cap: 'storageMb', window: '2026-12', used: 260, max: 500, refused: false },
        { stage: 'reached', cap: 'storageMb', window: '2026-12-21', used: 600, max: 500, refused: true },
      ]),
    );
    expect(list[2]!.alerts).toEqual([]);
    const row = (await listLimitsAudit(db)).find(({ action, detail }) => action === 'limits.high_use' && detail?.cap === alert.cap);
    expect(row).toMatchObject({ workspaceId: 'gone', actorUserId: null });
    expect(row!.detail).toEqual({
      cap: 'modelTokensPerDay',
      window: '2026-12-21',
      used: 21_000_000,
      max: 200_000_000,
      costTodayUsd: 1.5,
      costMonthUsd: 10.5,
    });
    const nextWeek = await listAdminWorkspaces(db, { now: new Date(later.getTime() + 8 * 86_400_000) });
    expect(nextWeek.every(({ alerts }) => alerts.length === 0)).toBe(true);
  });

  it('the kill switch pages once a day through the audit log', async () => {
    const audit = new PgAuditLog(db);
    const pages: string[] = [];
    const run = (now: Date) =>
      checkKillSwitch({
        ledger: { totalUsdOn: async () => 250 },
        caps: readCaps({}),
        alerts: { page: async (subject) => void pages.push(subject) },
        audit,
        now,
      });
    expect((await run(NOW)).paged).toBe(true);
    expect((await run(new Date('2026-12-21T20:00:00Z'))).paged).toBe(false);
    expect(pages).toHaveLength(1);
    expect(await audit.recordedSince(GLOBAL_AUDIT_SCOPE, 'limits.kill_switch_on', new Date('2026-12-21T00:00:00Z'))).toBe(true);
  });

  it("merges a person's token cap into staff's caps inside the transaction, with before and after in the audit row", async () => {
    const repo = new PgLimitsRepository(db);
    await setWorkspaceCaps(repo, { workspaceId: 'acme', actorUserId: 'staff-1', caps: { turnsPerHour: 70 } });
    await setUserCaps(repo, { workspaceId: 'acme', actorUserId: 'user-1', caps: { modelTokensPerDay: 3_000_000 } });
    expect((await repo.read('acme'))?.overrides).toEqual({ turnsPerHour: 70, modelTokensPerDay: 3_000_000 });
    const last = (await listLimitsAudit(db)).find((row) => row.actorUserId === 'user-1');
    expect(last).toMatchObject({
      workspaceId: 'acme',
      actorUserId: 'user-1',
      detail: { before: { turnsPerHour: 70 }, after: { turnsPerHour: 70, modelTokensPerDay: 3_000_000 } },
    });
    // Nothing lands on a workspace that is being deleted, not even a flag.
    await expect(flagWorkspace(repo, { workspaceId: 'gone', actorUserId: null, reason: 'cpu' })).rejects.toThrow('being deleted');
  });

  it('the staff login must be set before any staff read', async () => {
    vi.stubEnv('MADISON_STAFF_DATABASE_URL', '');
    await expect(getStaffDb()).rejects.toThrow('MADISON_STAFF_DATABASE_URL is not set');
    vi.unstubAllEnvs();
  });
});
