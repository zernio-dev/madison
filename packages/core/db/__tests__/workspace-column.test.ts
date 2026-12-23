import { getTableColumns, getTableName, is } from 'drizzle-orm';
import { getTableConfig, PgDialect, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as db from '../index';

const allTables = Object.values(db as Record<string, unknown>).filter((value): value is PgTable => is(value, PgTable));
// better-auth's tables hold people, not a workspace's data (schema/madison-auth.ts). Named one by one, so a new table
// without a workspace fails here until someone adds it on purpose.
const AUTH_TABLES = ['madison_auth_accounts', 'madison_auth_sessions', 'madison_auth_users', 'madison_auth_verifications'];
// better-auth's organization tables (schema/madison-tenancy.ts): the workspaces themselves, and who belongs to them. They are
// read before a workspace is chosen. Members and invites name their workspace as `organizationId`, column workspace_id.
const TENANCY_TABLES = ['madison_invites', 'madison_members', 'madison_workspaces'];
// The cloud sign-up's abuse filter (madison/cloud/sign-up.ts): one row per Google account, read before any workspace exists.
const SIGNUP_TABLES = ['madison_signups'];
// The users of an older Madison that a hosted one took over (madison/cloud/adopt.ts): read at login, before a workspace.
const ADOPTED_TABLES = ['madison_adopted_users'];
const GLOBAL_TABLES = [...AUTH_TABLES, ...TENANCY_TABLES, ...SIGNUP_TABLES, ...ADOPTED_TABLES];
const tables = allTables.filter((table) => !GLOBAL_TABLES.includes(getTableName(table)));

describe('Madison tables', () => {
  it('are the 28 madison_* tables of a workspace, the 4 of login, the 3 of workspaces and members and the 1 of sign-ups', () => {
    expect(tables).toHaveLength(28);
    expect(allTables).toHaveLength(28 + GLOBAL_TABLES.length);
    expect(allTables.every((table) => getTableName(table).startsWith('madison_'))).toBe(true);
  });

  it('each carry a required workspace_id with no default, as their last column', () => {
    for (const table of tables) {
      // The key: `casing: 'snake_case'` names it workspace_id in SQL.
      const [key, workspace] = Object.entries(getTableColumns(table)).at(-1)!;
      expect({ table: getTableName(table), key, notNull: workspace.notNull, hasDefault: workspace.hasDefault }).toEqual({
        table: getTableName(table),
        key: 'workspaceId',
        notNull: true,
        hasDefault: false,
      });
    }
  });

  it('start every primary key and unique index of natural columns with workspace_id', () => {
    for (const table of tables) {
      const config = getTableConfig(table);
      const keys = [
        ...config.primaryKeys.map((key) => ({ name: key.getName(), first: key.columns[0].name })),
        ...config.indexes
          .filter((index) => index.config.unique)
          .map((index) => ({ name: index.config.name, first: (index.config.columns[0] as { name: string }).name })),
      ];
      // Column names are the schema keys here; `casing: 'snake_case'` makes them workspace_id in SQL.
      for (const key of keys) expect({ table: config.name, ...key }).toEqual({ table: config.name, name: key.name, first: 'workspaceId' });
      // A one-column primary key is only ever the generated 24-character id, unique in the whole database.
      const alone = config.columns.filter((column) => column.primary).map((column) => column.name);
      expect({ table: config.name, alone }).toEqual({ table: config.name, alone: alone.length > 0 ? ['id'] : [] });
    }
  });

  it('lead every index with workspace_id, so each read by workspace can use it', () => {
    // The staff reads across all workspaces, by the staff login: the kill switch sums one day (limits/pg.ts › PgSpendLedger).
    const acrossWorkspaces = ['madison_usage_day_index'];
    for (const table of tables) {
      const config = getTableConfig(table);
      for (const index of config.indexes.filter((index) => !acrossWorkspaces.includes(index.config.name ?? ''))) {
        expect({ table: config.name, index: index.config.name, first: (index.config.columns[0] as { name: string }).name }).toEqual({
          table: config.name,
          index: index.config.name,
          first: 'workspaceId',
        });
      }
    }
  });
});

describe('row-level security', () => {
  const policyOf = (table: PgTable) =>
    getTableConfig(table).policies.map((policy) => ({
      name: policy.name,
      as: policy.as,
      for: policy.for,
      to: policy.to,
      using: new PgDialect().sqlToQuery(policy.using!).sql,
      withCheck: new PgDialect().sqlToQuery(policy.withCheck!).sql,
    }));

  it('holds every workspace table to the workspace that the transaction set, for members of madison_tenant only', () => {
    const own =
      "(select not exists (select 1 from pg_roles r where r.rolname = 'madison_tenant' and (pg_has_role(session_user, r.oid, 'member') or pg_has_role(current_user, r.oid, 'member')))) " +
      "or workspace_id = nullif(current_setting('app.workspace_id', true), '')";
    for (const table of tables)
      expect({ table: getTableName(table), policies: policyOf(table) }).toEqual({
        table: getTableName(table),
        policies: [{ name: 'madison_own_workspace', as: 'permissive', for: 'all', to: 'public', using: own, withCheck: own }],
      });
  });

  it('leaves no table with a workspace_id column without its policy, the members and the invites too: client.ts checks it', () => {
    const unheld = allTables
      .filter((table) => getTableConfig(table).columns.some((column) => ['workspaceId', 'workspace_id'].includes(column.name)))
      .filter((table) => getTableConfig(table).policies.length === 0)
      .map((table) => getTableName(table))
      .sort();
    expect(unheld).toEqual([]);
  });

  it('leaves the tables read before a workspace is chosen (login, workspaces, sign-ups) without it: not the members and invites', () => {
    const unheld = GLOBAL_TABLES.filter((name) => !['madison_invites', 'madison_members'].includes(name));
    for (const table of allTables.filter((table) => unheld.includes(getTableName(table))))
      expect({ table: getTableName(table), policies: getTableConfig(table).policies }).toEqual({
        table: getTableName(table),
        policies: [],
      });
  });
});

describe('the tables of workspaces and members', () => {
  it('go when their workspace or their person goes, and nothing else does', () => {
    const keysOf = (name: string) =>
      getTableConfig(allTables.find((table) => getTableName(table) === name)!).foreignKeys.map((key) => ({
        column: key.reference().columns[0].name,
        to: getTableName(key.reference().foreignTable),
        onDelete: key.onDelete,
      }));
    expect(keysOf('madison_members')).toEqual([
      { column: 'workspace_id', to: 'madison_workspaces', onDelete: 'cascade' },
      { column: 'userId', to: 'madison_auth_users', onDelete: 'cascade' },
    ]);
    expect(keysOf('madison_invites')).toEqual([
      { column: 'workspace_id', to: 'madison_workspaces', onDelete: 'cascade' },
      { column: 'inviterId', to: 'madison_auth_users', onDelete: 'cascade' },
    ]);
    // No data table points at madison_workspaces: a self-hosted install has no row there.
    for (const table of tables)
      expect(getTableConfig(table).foreignKeys.map((key) => getTableName(key.reference().foreignTable))).not.toContain(
        'madison_workspaces',
      );
  });
});
