import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { createTestDatabase } from './sign-in-harness';

const OLD = 'owner@madison.local';
const NEW = 'local-owner';

/** Every column that holds "who did this" as text, and the two JSON columns that can hold it inside (`0008_owner-placeholder.sql`). */
const TEXT_COLUMNS: [table: string, column: string][] = [
  ['madison_auth_users', 'email'],
  ['madison_chat_sessions', 'user_email'],
  ['madison_chat_routines', 'user_email'],
  ['madison_chat_reports', 'created_by_email'],
  ['madison_agent_approvals', 'approved_by'],
  ['madison_campaign_notes', 'staff_note_by'],
  ['madison_findings', 'acked_by'],
  ['madison_feed_items', 'feedback_by'],
  ['madison_feed_items', 'dismissed_by'],
  ['madison_proposals', 'decided_by'],
  ['madison_events', 'actor'],
];
/**
 * Columns that hold "who did this" too, in tables made by a migration after 0008. They never held the old id: since 0008 the owner
 * is `local-owner` everywhere, and 0008 cannot name them, because on a fresh install it runs before their table exists.
 */
const LATER_TEXT_COLUMNS: [table: string, column: string][] = [
  ['madison_rule_suggestion_denials', 'denied_by'],
  ['madison_rule_follows', 'changed_by'],
  ['madison_invites', 'email'],
  // The Google address of a hosted Madison's sign-up; a self-hosted owner never logs in with Google.
  ['madison_signups', 'email'],
  // The address of a user of an adopted older database (0021), for its one Google link; a self-hosted owner has no row.
  ['madison_adopted_users', 'email'],
];
const JSON_COLUMNS: [table: string, column: string][] = [
  ['madison_events', 'details'],
  ['madison_chat_events', 'payload'],
];

const MIGRATION = readFileSync(
  fileURLToPath(new URL('../../../../../packages/core/drizzle/0008_owner-placeholder.sql', import.meta.url)),
  'utf8',
);

type Db = Awaited<ReturnType<typeof createTestDatabase>>;
type Rows = { rows: Record<string, unknown>[] };
const run = async (db: Db, query: string): Promise<Record<string, unknown>[]> =>
  ((await db.execute(sql.raw(query))) as unknown as Rows).rows;

/** A value that the CHECK of a table allows, for the columns that have one. */
const ALLOWED: Record<string, Record<string, string>> = {
  madison_events: { type: 'opened' },
  madison_findings: { severity: 'info', lifecycle: 'condition' },
  madison_feed_items: { kind: 'alert', importance: 'normal' },
  madison_proposals: { kind: 'keywords', priority: 'low' },
};

let counter = 0;
/**
 * Inserts one row whose other required columns hold any fitting value, read from the table itself, so that a new required column
 * in a later migration does not break this test. `set` names the columns that matter.
 */
async function insert(db: Db, table: string, set: Record<string, string>): Promise<void> {
  const columns = await run(
    db,
    `select column_name, data_type, character_maximum_length from information_schema.columns where table_name = '${table}' and is_nullable = 'NO' and column_default is null`,
  );
  const values: Record<string, string> = {};
  for (const { column_name, data_type, character_maximum_length } of columns as {
    column_name: string;
    data_type: string;
    character_maximum_length: number | null;
  }[]) {
    const n = String(++counter);
    values[column_name] = data_type.startsWith('timestamp')
      ? 'now()'
      : data_type === 'jsonb'
        ? "'{}'::jsonb"
        : data_type === 'integer'
          ? n
          : data_type === 'boolean'
            ? 'false'
            : `'${character_maximum_length ? n.padStart(character_maximum_length, 'x') : `v${n}`}'`;
  }
  for (const [column, value] of Object.entries(ALLOWED[table] ?? {})) if (column in values) values[column] = `'${value}'`;
  for (const [column, value] of Object.entries(set)) values[column] = value;
  const names = Object.keys(values);
  await run(db, `insert into ${table} (${names.join(', ')}) values (${names.map((name) => values[name]).join(', ')})`);
}

/** Runs the file as the migrator does: statement by statement, in one transaction. */
const migrate = (db: Db) =>
  db.transaction(async (tx) => {
    for (const statement of MIGRATION.split('--> statement-breakpoint')) await tx.execute(sql.raw(statement));
  });

describe('migration 0008: the internal id of the owner is no email address', () => {
  it('renames the old id in every column that holds who did something, and leaves any other person as they are', async () => {
    const db = await createTestDatabase();
    // A report belongs to a chat.
    const SESSION = 's'.repeat(24);
    await insert(db, 'madison_chat_sessions', { id: `'${SESSION}'`, user_email: "'ana@example.com'" });
    for (const [table, column] of TEXT_COLUMNS) {
      // The old id and a real person: two rows, so that a unique index on the column is kept too.
      const parent: Record<string, string> = table === 'madison_chat_reports' ? { session_id: `'${SESSION}'` } : {};
      await insert(db, table, { ...parent, [column]: `'${OLD}'` });
      await insert(db, table, { ...parent, [column]: "'ana@example.com'" });
    }
    await migrate(db);
    for (const [table, column] of TEXT_COLUMNS) {
      const values = (await run(db, `select ${column} as who from ${table} where ${column} is not null order by ${column}`)).map(
        (row) => row.who,
      );
      // The chat that the report belongs to also holds Ana.
      expect({ table, column, values }).toEqual({
        table,
        column,
        values:
          table === 'madison_chat_sessions' && column === 'user_email'
            ? ['ana@example.com', 'ana@example.com', NEW]
            : ['ana@example.com', NEW],
      });
    }
  });

  it('renames it inside the JSON of events and chat events, and keeps the rest of that JSON', async () => {
    const db = await createTestDatabase();
    for (const [table, column] of JSON_COLUMNS) {
      await insert(db, table, { [column]: `'{"approvedBy":"${OLD}","files":["a.md"],"by":"ana@example.com"}'::jsonb` });
    }
    await migrate(db);
    for (const [table, column] of JSON_COLUMNS) {
      const [row] = await run(db, `select ${column} as value from ${table}`);
      expect({ table, value: row.value }).toEqual({ table, value: { approvedBy: NEW, files: ['a.md'], by: 'ana@example.com' } });
    }
  });

  it('changes nothing in a database that never had the old id (a hosted one), and can run twice', async () => {
    const db = await createTestDatabase();
    await insert(db, 'madison_auth_users', { email: "'ana@example.com'" });
    await insert(db, 'madison_chat_sessions', { user_email: "'ana@example.com'" });
    await migrate(db);
    await migrate(db);
    expect((await run(db, 'select email from madison_auth_users')).map((row) => row.email)).toEqual(['ana@example.com']);
    expect((await run(db, 'select user_email from madison_chat_sessions')).map((row) => row.user_email)).toEqual(['ana@example.com']);
  });

  it('is complete: no text column that is named for a person is left out of the list', async () => {
    const db = await createTestDatabase();
    const named = await run(
      db,
      "select table_name, column_name from information_schema.columns where table_schema = 'public' and data_type in ('text', 'character varying') and (column_name like '%\\_by' escape '\\' or column_name like '%email%' or column_name = 'actor')",
    );
    const found = named.map((row) => `${row.table_name}.${row.column_name}`).sort();
    expect(found).toEqual([...TEXT_COLUMNS, ...LATER_TEXT_COLUMNS].map(([table, column]) => `${table}.${column}`).sort());
  });
});
