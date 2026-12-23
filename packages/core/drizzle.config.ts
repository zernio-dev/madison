import { defineConfig } from 'drizzle-kit';
import { nodePostgresUrl } from './db/connection-string.ts';

// drizzle/ is generated output, never hand-edited: the schema under db/schema is the source of truth.
// `generate` needs no database. `migrate` and `check` against a database use MADISON_MIGRATIONS_URL, the `postgres`
// (default role) connection of that database, never an app role: only `postgres` may own and alter the tables
// (db/README.md).
export default defineConfig({
  dialect: 'postgresql',
  casing: 'snake_case',
  schema: './db/schema',
  out: './drizzle',
  dbCredentials: {
    url: nodePostgresUrl(process.env.MADISON_MIGRATIONS_URL ?? ''),
  },
});
