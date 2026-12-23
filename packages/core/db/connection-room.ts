// The deploy's look at the database's connections (cloud-deploy.yml, before the Hyperdrive limits and the migrations):
//
//   node packages/core/db/connection-room.ts <output file> [--sessions]
//
// Reads MADISON_MIGRATIONS_URL. Writes `max_connections=<n>` and `reserved=<n>` (the slots that only a superuser or a
// pg_use_reserved_connections role may take) to the output file (GITHUB_OUTPUT), and prints them. With --sessions (only
// when the log is private), it also prints the open sessions by login and state, so that a
// full database shows who holds it. Names and numbers only: no address, no query.
import { appendFileSync } from 'node:fs';
import pg from 'pg';
import { connectWhenFree } from './connect-when-free.ts';
import { nodePostgresUrl } from './connection-string.ts';

const CONNECT_TIMEOUT_MS = 10_000;

export type ConnectionRoom = { maxConnections: number; reserved: number; sessions: { login: string; state: string; count: number }[] };

type Query = (text: string) => Promise<{ rows: Record<string, unknown>[] }>;

/** The database's limits and its open sessions, by login and state (null states, of other logins' sessions, as `?`). */
export async function readConnectionRoom(query: Query): Promise<ConnectionRoom> {
  const [limits] = (
    await query(`select current_setting('max_connections')::int as max_connections,
                        current_setting('superuser_reserved_connections')::int
                          + coalesce(nullif(current_setting('reserved_connections', true), ''), '0')::int as reserved`)
  ).rows;
  const sessions = (
    await query(`select coalesce(usename, '?') as login, coalesce(state, '?') as state, count(*)::int as count
                   from pg_stat_activity where backend_type = 'client backend' group by 1, 2 order by 3 desc, 1, 2`)
  ).rows;
  return {
    maxConnections: Number(limits?.max_connections),
    reserved: Number(limits?.reserved),
    sessions: sessions.map((row) => ({ login: String(row.login), state: String(row.state), count: Number(row.count) })),
  };
}

async function main(output: string | undefined, flag: string | undefined): Promise<void> {
  if (!output || (flag !== undefined && flag !== '--sessions'))
    throw new Error('Usage: node packages/core/db/connection-room.ts <output file> [--sessions]');
  const url = process.env.MADISON_MIGRATIONS_URL;
  if (!url) throw new Error('MADISON_MIGRATIONS_URL is not set');
  const client = await connectWhenFree(
    () =>
      new pg.Client({
        connectionString: nodePostgresUrl(url),
        connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
        application_name: 'madison-deploy-room',
      }),
  );
  try {
    const room = await readConnectionRoom((text) => client.query(text));
    if (!Number.isInteger(room.maxConnections) || !Number.isInteger(room.reserved)) throw new Error('max_connections could not be read');
    const open = room.sessions.reduce((sum, row) => sum + row.count, 0);
    console.log(`max_connections: ${room.maxConnections}, reserved: ${room.reserved}, open sessions: ${open}`);
    if (flag === '--sessions') for (const row of room.sessions) console.log(`  ${row.login} ${row.state}: ${row.count}`);
    appendFileSync(output, `max_connections=${room.maxConnections}\nreserved=${room.reserved}\n`);
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  main(process.argv[2], process.argv[3]).catch((error: unknown) => {
    // Only the message: a connection error can name the host and the login, never the password.
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
