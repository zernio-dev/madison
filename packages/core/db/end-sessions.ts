/**
 * Signs one person out of the web app in every browser, for example when they leave (apps/web/README.md › End all sessions
 * of one person). Run it with the database's env file, as db/roles.ts:
 *
 *   node --env-file <env file> packages/core/db/end-sessions.ts <email>
 *
 * It does not stop the person from signing in again: the staff check does that (apps/web/libs/auth/staff.ts).
 */
import pg from 'pg';
import { nodePostgresUrl } from './connection-string.ts';

export const END_SESSIONS_SQL =
  'DELETE FROM madison_auth_sessions WHERE user_id IN (SELECT id FROM madison_auth_users WHERE email = lower($1))';

async function main(): Promise<void> {
  const email = process.argv[2]?.trim();
  if (!email) throw new Error('Pass the email of the person: end-sessions.ts <email>');
  const url = process.env.MADISON_MIGRATIONS_URL;
  if (!url) throw new Error('MADISON_MIGRATIONS_URL is not set: pass the env file with --env-file');

  const client = new pg.Client({ connectionString: nodePostgresUrl(url) });
  await client.connect();
  try {
    const { rowCount: users } = await client.query('SELECT 1 FROM madison_auth_users WHERE email = lower($1)', [email]);
    if (!users) throw new Error(`No user has the email ${email}: nothing ended. Madison holds the email of the person's last login.`);
    const { rowCount } = await client.query(END_SESSIONS_SQL, [email]);
    console.log(`${email}: ${rowCount} sessions ended`);
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error((error as Error).message);
    process.exitCode = 1;
  });
}
