import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';

const CONNECT_TIMEOUT_MS = 10_000;
// A query that gets no answer fails after this, as in packages/core/db/client.ts, instead of holding its sweep forever.
const QUERY_TIMEOUT_MS = 60_000;

/** Runs `query` on a plain Postgres client opened for this call only, and ends the client after it. */
export async function withPgDb<T>(
  { connectionString, applicationName }: { connectionString: string; applicationName: string },
  query: (db: NodePgDatabase) => Promise<T>,
): Promise<T> {
  const client = new Client({
    connectionString,
    application_name: applicationName,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS,
  });
  // A session Postgres ends mid-run (a restart, a timeout) is otherwise an uncaught 'error' event that stops the
  // process; the query in flight still rejects on its own.
  client.on('error', (error) => console.warn('Postgres connection lost', { applicationName, error: error.message }));
  try {
    // Inside the try, so a connect that fails or times out still ends the client.
    await client.connect();
    // Same casing as packages/core/db/client.ts: tables that name no columns take them from this option.
    return await query(drizzle(client, { casing: 'snake_case' }));
  } finally {
    await client.end();
  }
}
