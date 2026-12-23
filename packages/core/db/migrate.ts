/**
 * Brings a self-hosted database to the newest schema: applies the migrations of packages/core/drizzle/ that it does not
 * have yet, in order, and records them in `drizzle.__drizzle_migrations` as drizzle-kit does. The local start runs it
 * before the scheduler (`pnpm start` in the repo root).
 *
 * drizzle applies only what is newer (`when` in drizzle/meta/_journal.json) than the newest one in the database, and says nothing of
 * the rest. So this fails, before it changes anything, when one that is missing is not newer; and after it, when one is still missing.
 *
 *   MADISON_MIGRATE_ON_START=1 DATABASE_URL=... node packages/core/db/migrate.ts
 *
 * It changes the database that DATABASE_URL names, so it refuses to run without MADISON_MIGRATE_ON_START=1, which only
 * the local start and the cloud deploy (.github/workflows/cloud-deploy.yml) set. Another hosted database is migrated by a
 * person (db/README.md › Changing the schema).
 */
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { type MigrationMeta, readMigrationFiles } from 'drizzle-orm/migrator';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { connectWhenFree } from './connect-when-free.ts';
import { nodePostgresUrl } from './connection-string.ts';

const MIGRATIONS_FOLDER = fileURLToPath(new URL('../drizzle', import.meta.url).href);
const CONNECT_TIMEOUT_MS = 10_000;
/** Any fixed number: two starts at the same time take turns on it. */
const MIGRATION_LOCK = 4_573_001;

type AppliedRow = { hash: string; created_at: string | number };

/** The migrations of the folder that the database does not have, neither by their time nor by their content. */
export function missingMigrations(files: readonly MigrationMeta[], applied: readonly AppliedRow[]): MigrationMeta[] {
  const times = new Set(applied.map((row) => Number(row.created_at)));
  const hashes = new Set(applied.map((row) => row.hash));
  return files.filter((file) => !times.has(file.folderMillis) && !hashes.has(file.hash));
}

/** The migrations of the database that the folder does not have: this version is older than one that ran here. */
export function unknownMigrations(files: readonly MigrationMeta[], applied: readonly AppliedRow[]): AppliedRow[] {
  const times = new Set(files.map((file) => file.folderMillis));
  const hashes = new Set(files.map((file) => file.hash));
  return applied.filter((row) => !times.has(Number(row.created_at)) && !hashes.has(row.hash));
}

const appliedRows = async (client: pg.Client): Promise<AppliedRow[]> => {
  const { rows } = await client.query<{ there: boolean }>("select to_regclass('drizzle.__drizzle_migrations') is not null as there");
  return rows[0]?.there ? (await client.query<AppliedRow>('select hash, created_at from drizzle.__drizzle_migrations')).rows : [];
};

/**
 * drizzle compares only times: with a later `when`, a database that has the migration already runs its SQL again. So the time of one that
 * was released never changes: a new migration takes its place in the folder.
 */
const skippedError = (files: readonly MigrationMeta[], missing: readonly MigrationMeta[], state: string) =>
  new Error(
    `Migrations skipped: number ${missing.map((file) => files.indexOf(file)).join(', ')} of drizzle/ is not in the database, and a newer one is. ${state} If no other database has it, make it again as the newest one. Else take it out of drizzle/ and add a newest one that does the same, and that also works where the old one ran`,
  );

/** Gives how many migrations it applied now, how many the folder has, and how many of the database the folder does not know (a newer version made them). */
export async function migrateDatabase(
  env: { MADISON_MIGRATE_ON_START?: string; DATABASE_URL?: string },
  // For tests only: an older copy of drizzle/, to make a database as an older Madison left it.
  migrationsFolder: string = MIGRATIONS_FOLDER,
  // Stops, with nothing changed, when the folder has a migration that the database does not have.
  { noNew = false }: { noNew?: boolean } = {},
): Promise<{ applied: number; total: number; unknown: number }> {
  if (env.MADISON_MIGRATE_ON_START !== '1')
    throw new Error('Not migrating: MADISON_MIGRATE_ON_START is not 1. Only a local start (pnpm start) and the cloud deploy set it');
  if (!env.DATABASE_URL)
    throw new Error('DATABASE_URL is not set. For the Postgres of compose.yaml it is postgres://madison:madison@127.0.0.1:5432/madison');
  const url = env.DATABASE_URL;
  // While the database has no free slot (the app's connections fill it after a deploy), it waits for one.
  const client = await connectWhenFree(
    () =>
      new pg.Client({
        connectionString: nodePostgresUrl(url),
        application_name: 'madison-migrate',
        connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      }),
  );
  try {
    // Held by the session, so ending the client releases it.
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
    // Only after the lock above, which may wait for another start: a migration that waits for a table's lock gives up
    // after 10 s and rolls back, instead of queuing every query of the running app behind it.
    await client.query("SET lock_timeout = '10s'");
    const files = readMigrationFiles({ migrationsFolder });
    const before = await appliedRows(client);
    const fresh = missingMigrations(files, before);
    if (noNew && fresh.length > 0)
      throw new Error(
        `Nothing was changed: ${fresh.length} migrations of this version are not in the database, and this run may not apply a new one`,
      );
    const newest = Math.max(...before.map((row) => Number(row.created_at)));
    const late = fresh.filter((file) => file.folderMillis <= newest);
    if (late.length > 0) throw skippedError(files, late, 'Nothing was changed.');
    await migrate(drizzle(client), { migrationsFolder });
    const now = await appliedRows(client);
    const missing = missingMigrations(files, now);
    if (missing.length > 0) throw skippedError(files, missing, 'The others were applied.');
    return { applied: now.length - before.length, total: files.length, unknown: unknownMigrations(files, now).length };
  } finally {
    await client.end();
  }
}

/** The error with what caused it: a failed query names its SQL and holds the reason in `cause`, and a refused connection can have no message of its own. */
export function describeMigrationError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const inner = error instanceof AggregateError ? error.errors : [];
  return (
    [error.message, ...[...inner, error.cause].filter(Boolean).map(describeMigrationError)].filter(Boolean).join('\nCaused by: ') ||
    error.name
  );
}

if (import.meta.main) {
  migrateDatabase(process.env, undefined, { noNew: process.argv.includes('--no-new') }).then(
    ({ applied, total, unknown }) =>
      console.log(
        unknown > 0
          ? `Migrations applied now: ${applied}. The database has all ${total} of this version, and ${unknown} of a newer one`
          : `Migrations applied now: ${applied}. The database has the newest schema (all ${total})`,
      ),
    (error: unknown) => {
      console.error(describeMigrationError(error));
      process.exitCode = 1;
    },
  );
}
