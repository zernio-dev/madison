import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { createTestDatabase } from '../auth/__tests__/sign-in-harness';

/** The value that `verdict_source` held for the classifier before 0009 (ZERNIO-4825). */
const OLD = 'jev';
const CHECK = 'madison_keyword_audit_items_verdict_source_check';
const MIGRATION = readFileSync(
  fileURLToPath(new URL('../../../../packages/core/drizzle/0009_classifier-verdict-source.sql', import.meta.url)),
  'utf8',
);

type Db = Awaited<ReturnType<typeof createTestDatabase>>;
type Rows = { rows: Record<string, unknown>[] };
const run = async (db: Db, query: string): Promise<Record<string, unknown>[]> =>
  ((await db.execute(sql.raw(query))) as unknown as Rows).rows;

/** Runs the file as the migrator does: statement by statement, in one transaction. */
const migrate = (db: Db) =>
  db.transaction(async (tx) => {
    for (const statement of MIGRATION.split('--> statement-breakpoint')) await tx.execute(sql.raw(statement));
  });

/** A database as it was before 0009: every migration ran, then the check is put back as 0008 left it. */
async function databaseBefore(): Promise<Db> {
  const db = await createTestDatabase();
  await run(db, `alter table madison_keyword_audit_items drop constraint ${CHECK}`);
  await run(db, `alter table madison_keyword_audit_items add constraint ${CHECK} check (verdict_source in ('${OLD}','madison'))`);
  return db;
}

let counter = 0;
/** Inserts one row whose other required columns hold any fitting value, read from the table itself. `set` names the columns that matter. */
async function insert(db: Db, table: string, set: Record<string, string>): Promise<void> {
  const columns = (await run(
    db,
    `select column_name, data_type from information_schema.columns where table_name = '${table}' and is_nullable = 'NO' and column_default is null`,
  )) as { column_name: string; data_type: string }[];
  const values: Record<string, string> = {};
  for (const { column_name, data_type } of columns) {
    const n = ++counter;
    values[column_name] = data_type.startsWith('timestamp')
      ? 'now()'
      : data_type === 'date'
        ? 'current_date'
        : data_type === 'jsonb'
          ? "'{}'::jsonb"
          : data_type === 'boolean'
            ? 'false'
            : ['integer', 'numeric', 'bigint', 'double precision', 'real'].includes(data_type)
              ? String(n)
              : `'v${n}'`;
  }
  Object.assign(values, set);
  const names = Object.keys(values);
  await run(db, `insert into ${table} (${names.join(', ')}) values (${names.map((name) => values[name]).join(', ')})`);
}

async function addItems(db: Db, sources: (string | null)[]): Promise<void> {
  await insert(db, 'madison_keyword_audits', { id: "'audit-1'" });
  for (const [index, source] of sources.entries())
    await insert(db, 'madison_keyword_audit_items', {
      audit_id: "'audit-1'",
      kind: "'keyword'",
      text: `'text ${index}'`,
      verdict: source ? "'mistake'" : 'null',
      verdict_source: source ? `'${source}'` : 'null',
    });
}

const sources = async (db: Db) =>
  (await run(db, 'select verdict_source from madison_keyword_audit_items order by text')).map((row) => row.verdict_source);

describe('migration 0009: the classifier verdict source has a general name', () => {
  it('renames the old value to classifier, and keeps madison and an item with no verdict', async () => {
    const db = await databaseBefore();
    await addItems(db, [OLD, 'madison', null, OLD]);
    await migrate(db);
    expect(await sources(db)).toEqual(['classifier', 'madison', null, 'classifier']);
  });

  it('refuses the old value afterwards, and allows classifier and madison', async () => {
    const db = await databaseBefore();
    await addItems(db, ['madison']);
    await migrate(db);
    await expect(run(db, `update madison_keyword_audit_items set verdict_source = '${OLD}'`)).rejects.toThrow();
    await run(db, "update madison_keyword_audit_items set verdict_source = 'classifier'");
    expect(await sources(db)).toEqual(['classifier']);
  });

  it('leaves the newest schema as a fresh database gets it', async () => {
    const db = await createTestDatabase();
    const [row] = await run(db, `select pg_get_constraintdef(oid) as definition from pg_constraint where conname = '${CHECK}'`);
    expect(String(row.definition)).toContain("'classifier'");
    expect(String(row.definition)).not.toContain(OLD);
  });
});
