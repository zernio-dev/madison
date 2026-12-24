import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  statements: [] as Array<{ text: string; values: unknown[] }>,
  rows: [] as unknown[][],
  withWorkspace: vi.fn(),
}));
vi.mock('@madison/core/db/client', () => {
  const client = {
    query: async (statement: { text: string; values?: unknown[] }, params?: unknown[]) => {
      h.statements.push({ text: statement.text, values: statement.values ?? params ?? [] });
      return { rows: h.rows, rowCount: h.rows.length, fields: [] };
    },
  };
  const db = drizzle(client as unknown as Client, { casing: 'snake_case' });
  return {
    getDb: () => db,
    withWorkspace: h.withWorkspace.mockImplementation(async (_id: string, run: (db: unknown) => unknown) => run(db)),
  };
});

const { poolWorkspaceReads, readCloudWorkspaces } = await import('./workspaces');

const account = (platform: 'google' | 'meta', customerId: string | number, extra: Record<string, unknown> = {}) => ({
  platform,
  customerId,
  socialAccountId: 'sa1',
  profileId: 'p1',
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
  ...extra,
});

const found = (settings: unknown) => ({ settings, lastChecks: new Map<string, Date>(), secondChecks: new Map() });

describe('readCloudWorkspaces', () => {
  it("reads each active workspace's schedules and accounts, under its own id", async () => {
    const last = new Date('2026-12-21T09:10:00Z');
    const second = { hour: '2026-12-21T10:00:00.000Z', of: '2026-12-21T07:00:00.000Z', why: 'answer 503' };
    const readSettings = vi.fn(async () => ({
      settings: {
        workspace: { id: 'something-else', name: 'Acme' },
        accounts: [account('google', 1234567890), account('meta', 'act_1', { enabled: false })],
        schedules: { timeZone: 'Europe/Madrid', daily: '0 8 * * *', weekly: 'off' },
      },
      lastChecks: new Map([['1234567890', last]]),
      secondChecks: new Map([['1234567890', second]]),
    }));
    const warn = vi.fn();
    expect(await readCloudWorkspaces(['acme'], { warn }, { readSettings })).toEqual([
      {
        id: 'acme',
        schedules: { timeZone: 'Europe/Madrid', hourly: '7 * * * *', daily: '0 8 * * *', weekly: null },
        accounts: [
          { customerId: '1234567890', enabled: true, lastCheckAt: last, timeZone: 'Europe/Madrid', second },
          { customerId: 'act_1', enabled: false, lastCheckAt: null, timeZone: 'Europe/Madrid' },
        ],
      },
    ]);
    expect(readSettings).toHaveBeenCalledWith('acme');
    expect(warn).not.toHaveBeenCalled();
  });

  it('leaves out a workspace still in set-up without a word, and one whose settings are wrong with a warning', async () => {
    const settings: Record<string, unknown> = {
      'new-one': null,
      'no-accounts': { accounts: [] },
      wrong: { accounts: [account('google', '1')], schedules: { hourly: 'every hour' } },
      fine: { accounts: [account('google', '2')] },
    };
    const warn = vi.fn();
    const read = await readCloudWorkspaces(Object.keys(settings), { warn }, { readSettings: async (id) => found(settings[id]) });
    expect(read.map((workspace) => workspace.id)).toEqual(['fine']);
    expect(warn.mock.calls.map(([, context]) => context.workspaceId)).toEqual(['wrong']);
  });

  it('leaves out a workspace whose delete began after the list was read', async () => {
    const { WorkspaceDeletedError } = await import('@madison/core/db/workspace-deleted');
    const readSettings = async (id: string) => {
      if (id === 'gone') throw new WorkspaceDeletedError();
      return found({ accounts: [account('google', '2')] });
    };
    const read = await readCloudWorkspaces(['gone', 'fine'], { warn: vi.fn() }, { readSettings });
    expect(read.map((workspace) => workspace.id)).toEqual(['fine']);
  });

  it('throws when a read fails, so the dispatcher tries again and the cron shows it', async () => {
    const readSettings = vi.fn(async (id: string) => {
      if (id === 'b') throw new Error('withWorkspace: not held');
      return found({ accounts: [account('google', '2')] });
    });
    await expect(readCloudWorkspaces(['a', 'b', 'c'], { warn: vi.fn() }, { readSettings })).rejects.toThrow('not held');
  });
});

describe('poolWorkspaceReads', () => {
  beforeEach(() => {
    h.statements.length = 0;
    h.rows = [];
  });

  it('lists the active workspaces in order', async () => {
    h.rows = [['acme'], ['bikes']];
    expect(await poolWorkspaceReads({ MADISON_MODE: 'cloud' }).listIds()).toEqual(['acme', 'bikes']);
    const text = h.statements[0].text.replace(/\s+/g, ' ');
    expect(text).toContain('from "madison_workspaces" where "madison_workspaces"."status" = $1 order by "madison_workspaces"."id"');
    expect(h.statements[0].values).toEqual(['active']);
  });

  it('refuses settings that are not cloud mode, so a lost mode fails at once and not as an empty hour', () => {
    expect(() => poolWorkspaceReads({})).toThrow('MADISON_MODE=cloud');
    expect(() => poolWorkspaceReads({ MADISON_MODE: 'self-hosted' })).toThrow('MADISON_MODE=cloud');
  });

  it("reads one workspace's settings and its last checks in its own withWorkspace, with the entry's mode", async () => {
    const mode = { MADISON_MODE: 'cloud' };
    // Every statement gets this row: the settings, one ad account with no time, and one with no second try.
    h.rows = [[{ accounts: [] }, null]];
    expect(await poolWorkspaceReads(mode).readSettings('acme')).toEqual(found({ accounts: [] }));
    expect(h.withWorkspace).toHaveBeenCalledWith('acme', expect.any(Function), mode);
    const [settings, checks] = h.statements.map(({ text }) => text.replace(/\s+/g, ' '));
    expect(settings).toContain('from "madison_workspace_settings" where "madison_workspace_settings"."workspace_id" = $1 limit $2');
    expect(h.statements[0].values).toEqual(['acme', 1]);
    expect(checks).toContain('group by "madison_sweeps"."customer_id"');
    expect(h.statements[1].values.slice(0, 2)).toEqual(['acme', 'hourly']);
    expect(h.statements[2].values.slice(0, 2)).toEqual(['acme', 'daily']);
    h.rows = [];
    expect(await poolWorkspaceReads(mode).readSettings('new-one')).toEqual(found(null));
  });
});
