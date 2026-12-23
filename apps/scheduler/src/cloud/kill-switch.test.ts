import { describe, expect, it, vi } from 'vitest';
import type { AuditEntry } from '@madison/core/limits/admin';
import { hourlyKillSwitch, type KillSwitchPorts } from './kill-switch';

/** An audit log in memory, and a ledger with the spend `usd` on every day. */
function ports(usd: number) {
  const rows: AuditEntry[] = [];
  const value: KillSwitchPorts = {
    ledger: { totalUsdOn: vi.fn(async () => usd) },
    audit: {
      record: vi.fn(async (entry: AuditEntry) => void rows.push(entry)),
      recordedSince: vi.fn(async (ws, action, since) =>
        rows.some((r) => r.workspaceId === ws && r.action === action && (r.at?.getTime() ?? 0) >= since.getTime()),
      ),
    },
  };
  return { value, rows };
}
const logger = () => ({ info: vi.fn(), error: vi.fn() });
const caps = () => ({ infraUsdPerDayTotal: 100 });

describe('the hourly kill switch', () => {
  it('under the ceiling: off, no page, no audit row', async () => {
    const p = ports(99.99);
    const log = logger();
    expect(await hourlyKillSwitch({ ports: async () => p.value, caps, logger: log, now: new Date('2026-12-21T10:00:00Z') })).toEqual({
      on: false,
      paged: false,
    });
    expect(p.rows).toEqual([]);
    expect(log.error).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith('Kill switch off', { day: '2026-12-21', totalUsd: '99.99', ceilingUsd: '100.00' });
  });

  it('on: staff are paged once a UTC day (one error line, then the audit row); the next day pages again', async () => {
    const p = ports(150);
    const log = logger();
    const at = (iso: string) => hourlyKillSwitch({ ports: async () => p.value, caps, logger: log, now: new Date(iso) });
    expect(await at('2026-12-21T10:00:00Z')).toEqual({ on: true, paged: true });
    expect(await at('2026-12-21T11:00:00Z')).toEqual({ on: true, paged: false });
    const pages = () => log.error.mock.calls.filter(([line]) => String(line).startsWith('PAGE STAFF:'));
    expect(pages()).toHaveLength(1);
    expect(pages()[0]![0]).toBe('PAGE STAFF: Madison cloud: kill switch on');
    expect(String((pages()[0]![1] as { text: string }).text)).toContain('$150.00, over the ceiling of $100.00');
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0]).toMatchObject({ workspaceId: '_global', action: 'limits.kill_switch_on', actorUserId: null });
    expect(await at('2026-12-22T00:00:00Z')).toEqual({ on: true, paged: true });
    expect(pages()).toHaveLength(2);
  });

  it('the look back at the day that ended says the switch is off again, and logs no error', async () => {
    const p = ports(150);
    const log = logger();
    const ended = await hourlyKillSwitch({
      ports: async () => p.value,
      caps,
      logger: log,
      now: new Date('2026-12-21T23:00:00Z'),
      dayEnded: true,
    });
    expect(ended).toEqual({ on: true, paged: true });
    const page = log.error.mock.calls.find(([line]) => String(line).startsWith('PAGE STAFF:'))!;
    expect(page[0]).toBe('PAGE STAFF: Madison cloud: kill switch was on');
    expect(String((page[1] as { text: string }).text)).toContain('off again since 00:00 UTC');
    expect(log.error.mock.calls.filter(([line]) => !String(line).startsWith('PAGE STAFF:'))).toEqual([]);
    expect(log.info).toHaveBeenCalledWith('Kill switch was on for the day that ended; it is off again', expect.anything());
    // Paged already that day: no second page.
    await hourlyKillSwitch({ ports: async () => p.value, caps, logger: log, now: new Date('2026-12-21T23:30:00Z'), dayEnded: true });
    expect(log.error.mock.calls.filter(([line]) => String(line).startsWith('PAGE STAFF:'))).toHaveLength(1);
  });

  it('a staff login that fails, or a bad cap, is logged and never thrown; nothing is written', async () => {
    const log = logger();
    const now = new Date('2026-12-21T10:00:00Z');
    const failing = async (): Promise<KillSwitchPorts> => {
      const error = new Error('The staff database login is held by row-level security');
      error.name = 'StaffDatabaseError';
      throw error;
    };
    expect(await hourlyKillSwitch({ ports: failing, caps, logger: log, now })).toBeNull();
    expect(log.error).toHaveBeenCalledWith('Kill switch not checked: the spend of all workspaces could not be read', {
      error: 'StaffDatabaseError: The staff database login is held by row-level security',
    });
    const p = ports(500);
    const badCap = () => {
      throw new Error('MADISON_CAP_INFRA_USD_PER_DAY_TOTAL is not a number');
    };
    expect(await hourlyKillSwitch({ ports: async () => p.value, caps: badCap, logger: log, now })).toBeNull();
    expect(p.rows).toEqual([]);
  });
});
