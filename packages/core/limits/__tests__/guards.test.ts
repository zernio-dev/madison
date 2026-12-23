import { describe, expect, it, vi } from 'vitest';
import {
  type AuditEntry,
  type AuditLog,
  clearFlag,
  flagWorkspace,
  GLOBAL_AUDIT_SCOPE,
  type LimitsChange,
  LimitsActionError,
  nextOverrides,
  type LimitsRepository,
  resumeWorkspace,
  setUserCaps,
  setWorkspaceCaps,
  suspendWorkspace,
  type WorkspaceLimitsRecord,
} from '../admin';
import { CpuGuard } from '../cpu-guard';
import { checkKillSwitch, readKillSwitch } from '../kill-switch';
import { CapConfigError, readCaps } from '../policy';

const minutes = (n: number) => new Date(Date.UTC(2026, 11, 21, 14, 0) + n * 60_000);

describe('the CPU guard (80% for 5 minutes, no turn or job)', () => {
  const guard = () => new CpuGuard(readCaps({}));

  it('stops at 5 minutes of high CPU with nothing running, not one sample before', () => {
    const cpu = guard();
    for (let minute = 0; minute < 5; minute++) expect(cpu.sample({ at: minutes(minute), cpu: 0.95, working: false })).toBe('ok');
    expect(cpu.sample({ at: minutes(5), cpu: 0.95, working: false })).toBe('stop');
  });

  it('does not count exactly 80%, nor time while a turn or job runs', () => {
    const at80 = guard();
    for (let minute = 0; minute <= 10; minute++) expect(at80.sample({ at: minutes(minute), cpu: 0.8, working: false })).toBe('ok');
    const busy = guard();
    for (let minute = 0; minute <= 10; minute++) expect(busy.sample({ at: minutes(minute), cpu: 1, working: true })).toBe('ok');
  });

  it('starts again after a quiet sample, a turn, a gap in the samples, or a reset', () => {
    const cpu = guard();
    for (let minute = 0; minute < 4; minute++) cpu.sample({ at: minutes(minute), cpu: 0.9, working: false });
    cpu.sample({ at: minutes(4), cpu: 0.1, working: false });
    expect(cpu.sample({ at: minutes(8), cpu: 0.9, working: false })).toBe('ok');
    for (let minute = 9; minute < 13; minute++) expect(cpu.sample({ at: minutes(minute), cpu: 0.9, working: false })).toBe('ok');
    expect(cpu.sample({ at: minutes(13), cpu: 0.9, working: false })).toBe('stop');

    const gap = guard();
    gap.sample({ at: minutes(0), cpu: 0.9, working: false });
    // Ten minutes with no sample: the guard does not guess.
    expect(gap.sample({ at: minutes(10), cpu: 0.9, working: false })).toBe('ok');
    expect(gap.sample({ at: minutes(11), cpu: 0.9, working: false })).toBe('ok');

    const reset = guard();
    for (let minute = 0; minute < 5; minute++) reset.sample({ at: minutes(minute), cpu: 0.9, working: false });
    reset.reset();
    expect(reset.sample({ at: minutes(5), cpu: 0.9, working: false })).toBe('ok');
  });

  it('follows the caps of the install', () => {
    const cpu = new CpuGuard({ cpuGuardPercent: 50, cpuGuardMinutes: 1 });
    cpu.sample({ at: minutes(0), cpu: 0.6, working: false });
    expect(cpu.sample({ at: minutes(1), cpu: 0.6, working: false })).toBe('stop');
  });
});

class MemoryAudit implements AuditLog {
  rows: (AuditEntry & { at: Date })[] = [];
  constructor(private readonly now: () => Date = () => new Date()) {}
  async record(entry: AuditEntry) {
    this.rows.push({ ...entry, at: this.now() });
  }
  async recordedSince(workspaceId: string, action: string, since: Date) {
    return this.rows.some((row) => row.workspaceId === workspaceId && row.action === action && row.at >= since);
  }
}

describe('the kill switch (daily infra ceiling for all workspaces)', () => {
  const caps = readCaps({});
  const at = new Date('2026-12-21T14:20:00.000Z');

  it('is off just under the ceiling and on at it', async () => {
    expect(await readKillSwitch({ totalUsdOn: async () => 99.99 }, caps, at)).toEqual({
      on: false,
      day: '2026-12-21',
      totalUsd: 99.99,
      ceilingUsd: 100,
    });
    expect((await readKillSwitch({ totalUsdOn: async () => 100 }, caps, at)).on).toBe(true);
  });

  it('reads the total of the UTC day', async () => {
    const totalUsdOn = vi.fn(async () => 0);
    await readKillSwitch({ totalUsdOn }, caps, at);
    expect(totalUsdOn).toHaveBeenCalledWith('2026-12-21');
  });

  it('pages staff once a day, with an audit row, and not while off', async () => {
    let now = at;
    const audit = new MemoryAudit(() => now);
    const page = vi.fn(async () => {});
    const run = (total: number) => checkKillSwitch({ ledger: { totalUsdOn: async () => total }, caps, alerts: { page }, audit, now });
    expect((await run(50)).paged).toBe(false);
    expect((await run(150)).paged).toBe(true);
    now = new Date('2026-12-21T15:20:00.000Z');
    expect((await run(160)).paged).toBe(false);
    expect(page).toHaveBeenCalledTimes(1);
    expect(audit.rows).toMatchObject([{ workspaceId: GLOBAL_AUDIT_SCOPE, action: 'limits.kill_switch_on', actorUserId: null }]);
    now = new Date('2026-12-22T01:00:00.000Z');
    expect((await run(120)).paged).toBe(true);
    expect(page).toHaveBeenCalledTimes(2);
  });

  it('tries the page again at the next run when it failed', async () => {
    const audit = new MemoryAudit(() => at);
    const page = vi.fn().mockRejectedValueOnce(new Error('mail down')).mockResolvedValue(undefined);
    const run = () => checkKillSwitch({ ledger: { totalUsdOn: async () => 500 }, caps, alerts: { page }, audit, now: at });
    await expect(run()).rejects.toThrow('mail down');
    expect(audit.rows).toHaveLength(0);
    expect((await run()).paged).toBe(true);
  });
});

/** A repository in memory: each `apply` lands its change and its audit row together, as the Postgres one does in a transaction. */
class MemoryRepo implements LimitsRepository {
  audit = new MemoryAudit();
  records = new Map<string, WorkspaceLimitsRecord>();
  constructor(...ids: [string, WorkspaceLimitsRecord['status']][]) {
    for (const [id, status] of ids) this.records.set(id, { workspaceId: id, status, overrides: {}, flaggedAt: null, flagReason: null });
  }
  async read(id: string) {
    const record = this.records.get(id);
    return record ? { ...record, overrides: { ...record.overrides } } : null;
  }
  async apply(id: string, change: LimitsChange, entry: AuditEntry) {
    const record = this.records.get(id)!;
    const deleting = record.status === 'deleting';
    if (deleting && change.kind !== 'status') throw new LimitsActionError('deleting', 'The workspace is being deleted');
    if (change.kind === 'status' && !deleting) record.status = change.status;
    if (change.kind === 'caps') {
      const before = record.overrides;
      record.overrides = nextOverrides(before, change);
      entry = { ...entry, detail: { ...entry.detail, before, after: record.overrides } };
    }
    if (change.kind === 'flag') {
      record.flaggedAt = change.flag?.at ?? null;
      record.flagReason = change.flag?.reason ?? null;
    }
    await this.audit.record(entry);
  }
}

describe('staff actions', () => {
  const staff = { actorUserId: 'staff-1' };

  it('suspend and resume a workspace, each with an audit row', async () => {
    const repo = new MemoryRepo(['acme', 'active']);
    await suspendWorkspace(repo, { workspaceId: 'acme', ...staff, reason: '  mining  ' });
    expect(repo.records.get('acme')?.status).toBe('suspended');
    // Twice is once: no second row.
    await suspendWorkspace(repo, { workspaceId: 'acme', ...staff });
    await resumeWorkspace(repo, { workspaceId: 'acme', ...staff });
    expect(repo.records.get('acme')?.status).toBe('active');
    expect(repo.audit.rows.map(({ action, actorUserId, detail }) => ({ action, actorUserId, detail }))).toEqual([
      { action: 'limits.suspended', actorUserId: 'staff-1', detail: { reason: 'mining' } },
      { action: 'limits.resumed', actorUserId: 'staff-1', detail: { reason: undefined } },
    ]);
  });

  it('suspend and resume a workspace that is being deleted in the log only, and change nothing else of it', async () => {
    const repo = new MemoryRepo(['gone', 'deleting']);
    await suspendWorkspace(repo, { workspaceId: 'gone', ...staff });
    await resumeWorkspace(repo, { workspaceId: 'gone', ...staff });
    await expect(setWorkspaceCaps(repo, { workspaceId: 'gone', ...staff, caps: { turnsPerHour: 1 } })).rejects.toThrow('being deleted');
    expect(repo.records.get('gone')).toMatchObject({ status: 'deleting', overrides: {} });
    expect(repo.audit.rows.map((row) => row.action)).toEqual(['limits.suspended', 'limits.resumed']);
  });

  it('do nothing for a workspace that does not exist', async () => {
    const repo = new MemoryRepo();
    await expect(suspendWorkspace(repo, { workspaceId: 'nobody', ...staff })).rejects.toThrow('No such workspace');
    expect(repo.audit.rows).toHaveLength(0);
  });

  it('raise caps: only the caps sent change, a cleared one goes back, before and after in the log', async () => {
    const repo = new MemoryRepo(['acme', 'active']);
    await setWorkspaceCaps(repo, { workspaceId: 'acme', ...staff, caps: { turnsPerHour: '120', infraUsdPerMonth: 5 } });
    // A person's own token cap lands between staff's page load and staff's save: the save keeps it.
    await setUserCaps(repo, { workspaceId: 'acme', actorUserId: 'user-1', caps: { modelTokensPerDay: 9 } });
    await setWorkspaceCaps(repo, {
      workspaceId: 'acme',
      ...staff,
      caps: { infraUsdPerMonth: 6 },
      clear: ['turnsPerHour'],
      reason: 'pilot',
    });
    expect(repo.records.get('acme')?.overrides).toEqual({ infraUsdPerMonth: 6, modelTokensPerDay: 9 });
    expect(repo.audit.rows.at(-1)).toMatchObject({
      action: 'limits.caps_set',
      detail: {
        before: { turnsPerHour: 120, infraUsdPerMonth: 5, modelTokensPerDay: 9 },
        after: { infraUsdPerMonth: 6, modelTokensPerDay: 9 },
        reason: 'pilot',
      },
    });
    await expect(setWorkspaceCaps(repo, { workspaceId: 'acme', ...staff, caps: { signUpsPerDay: 1000 } })).rejects.toThrow(CapConfigError);
    await expect(setWorkspaceCaps(repo, { workspaceId: 'acme', ...staff, caps: {}, clear: ['signUpsPerDay'] })).rejects.toThrow(
      LimitsActionError,
    );
    expect(repo.audit.rows).toHaveLength(3);
  });

  it("a workspace's person sets the token cap only, and keeps staff's other caps", async () => {
    const repo = new MemoryRepo(['acme', 'active']);
    await setWorkspaceCaps(repo, { workspaceId: 'acme', ...staff, caps: { turnsPerHour: 100 } });
    await setUserCaps(repo, { workspaceId: 'acme', actorUserId: 'user-1', caps: { modelTokensPerDay: 500_000 } });
    expect(repo.records.get('acme')?.overrides).toEqual({ turnsPerHour: 100, modelTokensPerDay: 500_000 });
    await setUserCaps(repo, { workspaceId: 'acme', actorUserId: 'user-1', caps: { modelTokensPerDay: null } });
    expect(repo.records.get('acme')?.overrides).toEqual({ turnsPerHour: 100 });
    await expect(setUserCaps(repo, { workspaceId: 'acme', actorUserId: 'user-1', caps: { turnsPerHour: 1000 } })).rejects.toThrow(
      CapConfigError,
    );
    await expect(setUserCaps(repo, { workspaceId: 'acme', actorUserId: 'user-1', caps: { turnsPerHour: null } })).rejects.toThrow(
      LimitsActionError,
    );
    expect(repo.audit.rows.filter((row) => row.actorUserId === 'user-1')).toHaveLength(2);
  });

  it('merge caps into what is stored when the change lands, not when it was read', async () => {
    const before = { turnsPerHour: 100 };
    // A person's token change keeps a staff cap that landed after the person read the page.
    expect(
      nextOverrides({ ...before, infraUsdPerMonth: 5 }, { kind: 'caps', set: { modelTokensPerDay: 9 }, clear: [], replace: false }),
    ).toEqual({
      turnsPerHour: 100,
      infraUsdPerMonth: 5,
      modelTokensPerDay: 9,
    });
    expect(
      nextOverrides({ ...before, modelTokensPerDay: 9 }, { kind: 'caps', set: {}, clear: ['modelTokensPerDay'], replace: false }),
    ).toEqual(before);
    expect(nextOverrides(before, { kind: 'caps', set: { jobMinutes: 30 }, clear: [], replace: true })).toEqual({ jobMinutes: 30 });
  });

  it('flag (the CPU guard, as Madison) and clear the flag', async () => {
    const repo = new MemoryRepo(['acme', 'active']);
    const at = new Date('2026-12-21T14:25:00.000Z');
    await flagWorkspace(repo, { workspaceId: 'acme', actorUserId: null, reason: 'cpu: 95% for 5 min with no turn or job', at });
    expect(repo.records.get('acme')).toMatchObject({
      flaggedAt: at,
      flagReason: 'cpu: 95% for 5 min with no turn or job',
      status: 'active',
    });
    await clearFlag(repo, { workspaceId: 'acme', ...staff, reason: 'a big import' });
    await clearFlag(repo, { workspaceId: 'acme', ...staff });
    expect(repo.records.get('acme')?.flaggedAt).toBeNull();
    expect(repo.audit.rows.map((row) => [row.action, row.actorUserId])).toEqual([
      ['limits.flagged', null],
      ['limits.flag_cleared', 'staff-1'],
    ]);
  });
});
