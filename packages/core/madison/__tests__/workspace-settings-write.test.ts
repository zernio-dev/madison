import { getTableName, type Table } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runInWorkspaceContext } from '../workspace-context-store';
import type { WorkspaceContext } from '../workspace-context';

// The writes of a workspace's company settings in cloud mode: its row of madison_workspace_settings, the same changes as the
// agent service makes in madison.yaml of a self-hosted install.

const ACCOUNT = { customerId: '1111111111', socialAccountId: 'a'.repeat(24), profileId: 'b'.repeat(24), currency: 'USD', timeZone: 'UTC' };
const META = {
  customerId: 'act_22',
  socialAccountId: 'c'.repeat(24),
  profileId: 'd'.repeat(24),
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
};

const db = vi.hoisted(() => ({
  rows: {} as Record<string, Record<string, unknown>>,
  audit: [] as Record<string, unknown>[],
  scopes: [] as string[],
  locked: 0,
  workspaceLocks: [] as string[],
}));

vi.mock('../../db/client', () => {
  // Each workspace's handle sees and writes only its own row, as row-level security makes it.
  const handle = (workspaceId: string): Record<string, unknown> => ({
    transaction: (run: (tx: unknown) => Promise<unknown>) => run(handle(workspaceId)),
    execute: async (query: { queryChunks?: unknown[] }) => {
      const text = JSON.stringify(query.queryChunks ?? query);
      if (text.includes('pg_advisory_xact_lock') && text.includes('madison_settings')) db.workspaceLocks.push(workspaceId);
      return { rows: [] };
    },
    select: () => ({
      from: () => ({
        where: () => ({
          for: (mode: string) => {
            if (mode === 'update') db.locked++;
            return { limit: async () => (db.rows[workspaceId] ? [{ settings: db.rows[workspaceId] }] : []) };
          },
        }),
      }),
    }),
    insert: (table: Table) => ({
      values: (row: Record<string, unknown>) => {
        if (getTableName(table) === 'madison_audit') {
          db.audit.push(row);
          return Promise.resolve();
        }
        if (row.workspaceId !== workspaceId) throw new Error('row-level security: another workspace');
        return { onConflictDoUpdate: async () => void (db.rows[workspaceId] = row.settings as Record<string, unknown>) };
      },
    }),
  });
  return {
    withWorkspace: (workspaceId: string, run: (db: unknown) => Promise<unknown>) => {
      db.scopes.push(workspaceId);
      return run(handle(workspaceId));
    },
  };
});

const write = () => import('../workspace-settings-write');

/** Runs `run` as a request of workspace `id` with these settings. */
async function inWorkspace<T>(id: string, run: (context: WorkspaceContext) => Promise<T>, userId?: string): Promise<T> {
  const { parseCompanyConfig } = await import('../company-schema');
  const context: WorkspaceContext = {
    workspaceId: id,
    company: parseCompanyConfig({ raw: db.rows[id] ?? {}, source: 'test' }),
    zernioKey: null,
    ...(userId ? { userId } : {}),
  };
  return runInWorkspaceContext(context, () => run(context));
}

beforeEach(() => {
  db.rows = {};
  db.audit = [];
  db.scopes = [];
  db.locked = 0;
  db.workspaceLocks = [];
});
afterEach(() => vi.resetModules());

describe('the changes, as madison.yaml gets them', () => {
  it('adds an account, keeps the limits of the same account, and starts another account with the defaults', async () => {
    const { withSettingsAdAccount } = await write();
    const first = withSettingsAdAccount({}, 'google', ACCOUNT);
    expect(first.accounts).toEqual([{ platform: 'google', ...ACCOUNT }]);
    const tuned = { accounts: [{ platform: 'google', ...ACCOUNT, dailySpend: 40 }] };
    expect(withSettingsAdAccount(tuned, 'google', { ...ACCOUNT, profileId: 'e'.repeat(24) }).accounts).toEqual([
      { platform: 'google', ...ACCOUNT, profileId: 'e'.repeat(24), dailySpend: 40 },
    ]);
    expect(withSettingsAdAccount(tuned, 'google', { ...ACCOUNT, customerId: '2222222222' }).accounts).toEqual([
      { platform: 'google', ...ACCOUNT, customerId: '2222222222' },
    ]);
    expect(withSettingsAdAccount(tuned, 'meta', META).accounts).toHaveLength(2);
  });

  it('removes an account, but never the last one, and refuses a platform with none', async () => {
    const { withoutSettingsAdAccount } = await write();
    const both = {
      accounts: [
        { platform: 'google', ...ACCOUNT },
        { platform: 'meta', ...META },
      ],
    };
    expect(withoutSettingsAdAccount(both, 'meta').accounts).toEqual([{ platform: 'google', ...ACCOUNT }]);
    expect(() => withoutSettingsAdAccount({ accounts: [{ platform: 'google', ...ACCOUNT }] }, 'google')).toThrow(
      'Madison needs one ad account',
    );
    expect(() => withoutSettingsAdAccount({ accounts: [{ platform: 'google', ...ACCOUNT }] }, 'meta')).toThrow(
      'does not work on an ad account of this platform',
    );
  });

  it('sets the name and keeps the rest of the workspace', async () => {
    const { withSettingsName } = await write();
    expect(withSettingsName({ workspace: { id: 'acme', name: 'Old' }, accounts: [] }, 'Acme Bikes')).toEqual({
      workspace: { id: 'acme', name: 'Acme Bikes' },
      accounts: [],
    });
  });
});

describe('changeWorkspaceSettings', () => {
  it("stores the change in the request's workspace only, under a lock, with an audit row, and the request reads it", async () => {
    const { changeWorkspaceSettings, withSettingsAdAccount } = await write();
    db.rows.bikes = { workspace: { id: 'bikes', name: 'Bikes' }, accounts: [] };
    const seen = await inWorkspace(
      'acme',
      async (context) => {
        await changeWorkspaceSettings('ad-account:google', (settings) => withSettingsAdAccount(settings, 'google', ACCOUNT));
        return (context.company.accounts ?? []).map((account) => account.customerId);
      },
      'user-1',
    );
    expect(seen).toEqual(['1111111111']);
    expect(db.rows.acme).toEqual({ accounts: [{ platform: 'google', ...ACCOUNT }], workspace: { id: 'acme' } });
    expect(db.rows.bikes).toEqual({ workspace: { id: 'bikes', name: 'Bikes' }, accounts: [] });
    expect(db.scopes).toEqual(['acme']);
    expect(db.locked).toBe(1);
    // The workspace's own lock too: FOR UPDATE locks nothing before the first row.
    expect(db.workspaceLocks).toEqual(['acme']);
    expect(db.audit).toEqual([
      expect.objectContaining({
        workspaceId: 'acme',
        action: 'settings.changed',
        actorUserId: 'user-1',
        detail: { what: 'ad-account:google' },
      }),
    ]);
  });

  it("keeps the workspace's own id, whatever the change or the old row names", async () => {
    const { changeWorkspaceSettings } = await write();
    db.rows.acme = { workspace: { id: 'bikes' }, accounts: [] };
    const company = await inWorkspace('acme', () =>
      changeWorkspaceSettings('name', (settings) => ({ ...settings, workspace: { id: 'bikes', name: 'Taken' } })),
    );
    expect(company.workspace.id).toBe('acme');
    expect(db.rows.acme).toEqual({ workspace: { id: 'acme', name: 'Taken' }, accounts: [] });
  });

  it('stores nothing when the result is no valid settings, and leaves the request on the old ones', async () => {
    const { changeWorkspaceSettings } = await write();
    db.rows.acme = { workspace: { id: 'acme', name: 'Acme' }, accounts: [] };
    await inWorkspace('acme', async (context) => {
      await expect(changeWorkspaceSettings('bad', (settings) => ({ ...settings, accounts: [{ platform: 'nope' }] }))).rejects.toThrow(
        'Wrong company settings',
      );
      expect(context.company.workspace.name).toBe('Acme');
    });
    expect(db.rows.acme).toEqual({ workspace: { id: 'acme', name: 'Acme' }, accounts: [] });
    expect(db.audit).toEqual([]);
  });

  it('names a new workspace, which has no row yet: no ad account', async () => {
    const { changeWorkspaceSettings, withSettingsName } = await write();
    const company = await inWorkspace('fresh', () => changeWorkspaceSettings('name', (settings) => withSettingsName(settings, 'Fresh Co')));
    expect(company.workspace).toMatchObject({ id: 'fresh', name: 'Fresh Co' });
    expect(db.rows.fresh).toEqual({ workspace: { id: 'fresh', name: 'Fresh Co' }, accounts: [] });
  });

  it('throws outside a workspace', async () => {
    const { changeWorkspaceSettings } = await write();
    await expect(changeWorkspaceSettings('name', (settings) => settings)).rejects.toThrow('runs for no workspace');
    expect(db.scopes).toEqual([]);
  });
});
