import { sql } from 'drizzle-orm';
import { pgPolicy, text, timestamp } from 'drizzle-orm/pg-core';
import { TENANT_ROLE, WORKSPACE_POLICY, WORKSPACE_SETTING } from './workspace-setting.ts';

/**
 * Spread last into every Madison table: whose row it is. No default, on purpose: every insert names the caller's
 * workspace, so a row never lands in another one by accident (the insert types require the field). Every primary key and
 * unique index made of natural columns starts with it, and every read filters on it. The 24-character `id` keys stay
 * alone: a generated id is unique in the whole database, and reads by id still filter on the workspace.
 * To copy rows from older madison_* tables, which have no workspace, give each row its `workspace_id` in the copy
 * (for example `INSERT INTO ... SELECT 'acme', ...`); a plain `pg_dump --data-only` load now fails the NOT NULL.
 */
export function workspaceColumn() {
  return { workspaceId: text().notNull() };
}

/**
 * Auto-managed NOT NULL `createdAt` / `updatedAt` columns, copied from Zernio's app.
 * Both are $defaultFn/$onUpdateFn (driver-side) rather than .defaultNow() (a DDL DEFAULT), as in Zernio.
 */
export function requiredTimestamps() {
  return {
    createdAt: timestamp()
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: timestamp()
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdateFn(() => new Date()),
  };
}

/**
 * Row-level security for a workspace table, in its extra config next to the keys. It holds only a login that is a member
 * of `madison_tenant`, which only a hosted Madison with many workspaces makes (db/roles.ts with MADISON_MODE=cloud): such
 * a login reads and writes only the rows of the workspace the transaction set, and with none set (no setting, or the empty
 * text a pooled connection keeps after one) it sees no row and writes none. Every other login sees every row, as before:
 * a self-hosted install, the login roles of a database without `madison_tenant`, the tables' owner and a superuser.
 * The login (`session_user`) counts as well as the current role, so `SET ROLE` to a role that is no member gets no rows
 * either. `(select ...)` makes Postgres check the membership once per query, not once per row.
 */
export function workspaceRowSecurity() {
  const own = sql.raw(
    `(select not exists (select 1 from pg_roles r where r.rolname = '${TENANT_ROLE}' and (pg_has_role(session_user, r.oid, 'member') or pg_has_role(current_user, r.oid, 'member')))) ` +
      `or workspace_id = nullif(current_setting('${WORKSPACE_SETTING}', true), '')`,
  );
  return pgPolicy(WORKSPACE_POLICY, { as: 'permissive', for: 'all', to: 'public', using: own, withCheck: own });
}
