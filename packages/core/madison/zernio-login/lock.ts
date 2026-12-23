import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { NO_WORKSPACE_ID } from '../repositories/secrets.repository';
import type { MadisonDb } from '../types';

/** The workspace's rows in a transaction, which can also hold a lock (`withWorkspace` gives one in the cloud). */
export type LockingDb = MadisonDb & Pick<NodePgDatabase, 'execute'>;

/**
 * Runs `run` in a transaction of its own on the workspace's rows, and commits it. Never a longer transaction of the caller: its
 * rollback would lose a new pair of tokens that Zernio has given already. No call to Zernio is made inside one.
 */
export type LoginTransaction = <T>(run: (db: LockingDb) => Promise<T>) => Promise<T>;

/** Each holder only reads and writes one row, so a longer wait is a database in trouble. */
const LOCK_WAIT = '5s';
const LOCK = 'madison_zernio_login';
const HELD = 'madison.zernio_login_lock';

/**
 * Holds the lock of the workspace's login until the transaction ends. Every write of the login is made under it (login.ts), but for a
 * key rotation, which writes a row only if its sealed text did not change (secrets/rotate-keys.ts). It throws when the wait is too
 * long, and outside a transaction, where the lock would end with its own statement and guard nothing.
 */
export async function takeLoginLock(db: LockingDb, workspaceId: string): Promise<void> {
  await db.execute(sql`select set_config('lock_timeout', ${LOCK_WAIT}, true), set_config(${HELD}, ${workspaceId}, true)`);
  const { rows } = await db.execute<{ held: string | null }>(
    sql`select current_setting(${HELD}, true) as held, pg_advisory_xact_lock(hashtext(${LOCK}), hashtext(${workspaceId}))`,
  );
  if (rows[0]?.held !== workspaceId) throw new Error('takeLoginLock needs a transaction');
}

/**
 * The same for a write that a new owner of a self-hosted install depends on (install-switch.ts). scripts/new-owner knows only the
 * workspaces that have a row, and a first key makes the first one: so both also take the lock of no workspace, always last.
 */
export async function takeInstallLock(db: LockingDb, workspaceId: string): Promise<void> {
  await takeLoginLock(db, workspaceId);
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${LOCK}), hashtext(${NO_WORKSPACE_ID}))`);
}
