/**
 * The sign-in of the cloud smoke test (.github/workflows/cloud-deploy.yml, e2e/cloud-smoke): a short session of a test
 * person in a test workspace of their own, made by the deploy with the database's own login. No sign-in page or route is
 * added: the session is a row of `madison_auth_sessions`, as a Google sign-in makes one, and its cookie is signed with
 * BETTER_AUTH_SECRET by better-auth's own code. The cloud gate then checks it as any other (libs/auth/index.ts ›
 * cloudMember): a verified address that may sign in, and a member of the session's workspace.
 *
 *   node apps/web/scripts/cloud-smoke-session.ts open <cookie file> <app address> [--github-mask]
 *       the person, the workspace and one session; writes the cookie to the file (mode 600). The app's address is its
 *       BETTER_AUTH_URL, which names the cookie. With --github-mask it first prints GitHub's ::add-mask:: lines of the cookie.
 *   node apps/web/scripts/cloud-smoke-session.ts open-turns <cookie file> <app address> [--github-mask]
 *       the same for a second test person, in a second test workspace of their own, which holds a made-up Anthropic key: the
 *       provider refuses it, so a chat there starts its sandbox and gets a refusal for an answer, at no cost
 *   node apps/web/scripts/cloud-smoke-session.ts open-gemini <cookie file> <app address> [--github-mask]
 *       the same for a third one, whose workspace has Gemini as its model and holds a made-up Gemini key
 *   node apps/web/scripts/cloud-smoke-session.ts open-openai <cookie file> <app address> [--github-mask]
 *       the same for a fourth one, with OpenAI (Codex) and a made-up OpenAI key
 *   node apps/web/scripts/cloud-smoke-session.ts close <cookie file>...
 *       deletes every session of the test persons, and the files
 *
 * All read MADISON_MIGRATIONS_URL (the `postgres` connection); the opens also BETTER_AUTH_SECRET, and `open-turns`, `open-gemini`
 * and `open-openai` MADISON_SECRET_KEY, which seals the made-up key as the settings page does. Each runs in one transaction with row-level security off, so a
 * row that this login could not see fails the run instead of reading as missing.
 *
 * The app of a workspace opens only after its set-up (packages/core/madison/setup/setup-gate.ts), which needs a Zernio login that no
 * test person has. So the first test workspace stays in the set-up, and shows that the app is closed there. The other three count as
 * used from before: each holds its made-up key and one kept chat with no messages, which the open adds once, before anyone opens a page.
 *
 * What it refuses (nothing changes):
 * - while a check of an adopted workspace is still due (cloud-db-setup's adopt mode): its check wants only the adopted
 *   workspace's rows and people;
 * - a test person that a Google sign-in could reach (any linked account), or whose address another user has;
 * - a test person in any other workspace, a test workspace with anyone else in it, or one that is the adopted one, is not
 *   active, has an ad account or holds a key (the others: any but the made-up one). The test workspaces never get
 *   an ad account, so they get no sweep and no job.
 */
import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

import { getCookies } from 'better-auth/cookies';
import { makeSignature } from 'better-auth/crypto';
import pg from 'pg';

// A relative path with its extension: node runs this file as it is, with no bundler.
import { nodePostgresUrl } from '../../../packages/core/db/connection-string.ts';
import { connectWhenFree } from '../../../packages/core/db/connect-when-free.ts';
import { seal, sealKeys } from '../../../packages/core/madison/secrets/seal.ts';
import { SMOKE_WORKSPACE_ID, TURNS_WORKSPACE_ID } from '../libs/cloud-smoke.ts';

/** The test person: `.invalid` is a name no mail or Google account can have. */
export const SMOKE_USER_ID = 'cloud-smoke';
export const SMOKE_EMAIL = 'cloud-smoke@madison.invalid';
/** The test workspace: a fixed id that passes `madison_workspaces.id`'s rule (libs/cloud-smoke.ts, which the app reads too). */
export { SMOKE_WORKSPACE_ID };
/** No real keys: the provider refuses each. In parts, so that a secret scan does not take one for a key. */
export const MADE_UP_KEY = `${['sk', 'ant'].join('-')}-api03-made-up-for-the-cloud-smoke-test-0000`;
export const MADE_UP_GEMINI_KEY = `${['AI', 'za'].join('')}-made-up-for-the-cloud-smoke-test-0000`;
export const MADE_UP_OPENAI_KEY = `${['sk', 'proj'].join('-')}-made-up-for-the-cloud-smoke-test-0000`;
/** A row of `madison_secrets` that a test workspace holds, as the settings page writes it (packages/core/madison/secrets). */
type MadeUpRow = { name: string; text: string; last4: string };
const keyRow = (name: string, key: string): MadeUpRow => ({ name, text: key, last4: key.slice(-4) });
/**
 * A test person and the test workspace that is theirs alone. `rows`: all the secrets that the workspace may hold, each made up. `chatId`:
 * its one kept chat, with which it counts as used; null for the one that stays in the set-up.
 */
type Tester = { userId: string; email: string; workspaceId: string; name: string; rows: readonly MadeUpRow[]; chatId: string | null };
const SMOKE: Tester = {
  userId: SMOKE_USER_ID,
  email: SMOKE_EMAIL,
  workspaceId: SMOKE_WORKSPACE_ID,
  name: 'Cloud smoke test',
  rows: [],
  chatId: null,
};
/** The second one, for the chat turns that start a sandbox. */
export const TURNS_ID = TURNS_WORKSPACE_ID;
const TURNS: Tester = {
  userId: TURNS_ID,
  email: `${TURNS_ID}@madison.invalid`,
  workspaceId: TURNS_ID,
  name: 'Cloud smoke test of chat turns',
  rows: [keyRow('anthropic-api-key', MADE_UP_KEY)],
  chatId: '000000000000000000005101',
};
/** The third one, for a chat turn with Gemini. */
export const GEMINI_ID = 'cloud-smoke-gemini';
const GEMINI: Tester = {
  userId: GEMINI_ID,
  email: `${GEMINI_ID}@madison.invalid`,
  workspaceId: GEMINI_ID,
  name: 'Cloud smoke test of Gemini',
  rows: [
    keyRow('gemini-api-key', MADE_UP_GEMINI_KEY),
    { name: 'model-choice', text: JSON.stringify({ provider: 'gemini', model: null, endpointUrl: null }), last4: '' },
  ],
  chatId: '000000000000000000005102',
};
/** The fourth one, for a chat turn with OpenAI (Codex). */
export const OPENAI_ID = 'cloud-smoke-openai';
const OPENAI: Tester = {
  userId: OPENAI_ID,
  email: `${OPENAI_ID}@madison.invalid`,
  workspaceId: OPENAI_ID,
  name: 'Cloud smoke test of OpenAI',
  rows: [
    keyRow('openai-api-key', MADE_UP_OPENAI_KEY),
    { name: 'model-choice', text: JSON.stringify({ provider: 'codex', model: null, endpointUrl: null }), last4: '' },
  ],
  chatId: '000000000000000000005103',
};
/** The tester of each command that opens a session. */
const TESTERS = { open: SMOKE, 'open-turns': TURNS, 'open-gemini': GEMINI, 'open-openai': OPENAI } as const;
export type OpenCommand = keyof typeof TESTERS;
const isOpen = (command: string): command is OpenCommand => Object.hasOwn(TESTERS, command);
/** Long enough for the test, short enough that a leaked cookie soon opens nothing. */
export const SMOKE_SESSION_MS = 15 * 60_000;
/** The setup id of the hosted database (cloud-db-setup.yml, cloud-deploy.yml's CLOUD_SETUP_ID). */
const SETUP_ID = 'production';
const CONNECT_TIMEOUT_MS = 10_000;

/**
 * A time for a `timestamp` column (no time zone), which holds UTC as drizzle reads it. A Date would go as the machine's
 * local time, and Postgres drops the offset: wrong off a UTC machine.
 */
const utc = (date: Date): string => date.toISOString();

export type Query = (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

export class SmokeRefusal extends Error {
  override name = 'SmokeRefusal';
}

const refuse = (reason: string): never => {
  throw new SmokeRefusal(`Refused, nothing changed: ${reason}`);
};

const count = async (query: Query, text: string, values: unknown[] = []): Promise<number> =>
  Number((await query(`select count(*)::int as n from (${text}) as rows`, values)).rows[0]?.n ?? 0);

/**
 * As apps/scheduler/src/cloud-adopt.ts › adoptChecksDue: an adopted workspace whose check has not passed yet. Its check
 * wants the adopted workspace's people and rows only, so a test person or workspace made before it would fail it.
 */
async function adoptCheckDue(query: Query): Promise<boolean> {
  if ((await count(query, `select 1 from public.madison_audit where action = 'workspace.adopted'`)) === 0) return false;
  const { rows } = await query(`select to_regclass('public.madison_cloud_setup') is not null as present`);
  if (rows[0]?.present !== true) return true;
  const marks = await query('select adopt_checked_at is not null as checked from public.madison_cloud_setup where setup_id = $1', [
    SETUP_ID,
  ]);
  return marks.rows.length !== 1 || marks.rows[0]?.checked !== true;
}

/** The test person, made if missing; refused when a sign-in could reach it or another user has its address. */
async function ensurePerson(query: Query, tester: Tester, now: Date): Promise<void> {
  if ((await count(query, 'select 1 from public.madison_auth_users where email = $1 and id <> $2', [tester.email, tester.userId])) > 0)
    refuse(`another user has the address ${tester.email}`);
  await query(
    `insert into public.madison_auth_users (id, name, email, email_verified, created_at, updated_at)
       values ($1, $2, $3, true, $4, $4) on conflict (id) do nothing`,
    [tester.userId, tester.name, tester.email, utc(now)],
  );
  const { rows } = await query('select email, email_verified from public.madison_auth_users where id = $1', [tester.userId]);
  if (rows[0]?.email !== tester.email || rows[0]?.email_verified !== true) refuse(`the user ${tester.userId} is not the test person`);
  // No account row: no Google sign-in signs in as this person, and no link can add one (cloud-auth.ts › mayAddAccount).
  if ((await count(query, 'select 1 from public.madison_auth_accounts where user_id = $1', [tester.userId])) > 0)
    refuse(`the user ${tester.userId} has a linked account`);
}

/** The test workspace, made if missing with the person as its one owner; refused when it is anything else. */
async function ensureWorkspace(query: Query, tester: Tester, now: Date): Promise<void> {
  if (
    (await count(query, `select 1 from public.madison_audit where action = 'workspace.adopted' and workspace_id = $1`, [
      tester.workspaceId,
    ])) > 0
  )
    refuse(`${tester.workspaceId} is an adopted workspace`);
  const made = await query(
    `insert into public.madison_workspaces (id, name, slug, created_at, updated_at) values ($1, $2, $1, $3, $3)
       on conflict (id) do nothing returning id`,
    [tester.workspaceId, tester.name, utc(now)],
  );
  if (made.rows.length > 0) {
    await query(
      `insert into public.madison_workspace_settings (workspace_id, settings, created_at, updated_at) values ($1, $2::jsonb, $3, $3)`,
      [tester.workspaceId, JSON.stringify({ workspace: { id: tester.workspaceId, name: tester.name }, accounts: [] }), utc(now)],
    );
    await query(
      `insert into public.madison_members (id, workspace_id, user_id, role, created_at, updated_at) values ($1, $2, $3, 'owner', $4, $4)`,
      [randomBytes(12).toString('hex'), tester.workspaceId, tester.userId, utc(now)],
    );
    // So that /admin shows where it came from.
    await query(
      `insert into public.madison_audit (id, workspace_id, action, actor_user_id, detail, created_at, updated_at)
         values ($1, $2, 'workspace.created', $3, $4::jsonb, $5, $5)`,
      [randomBytes(12).toString('hex'), tester.workspaceId, tester.userId, JSON.stringify({ by: 'cloud-smoke' }), utc(now)],
    );
  }
  const [workspace] = (await query('select status from public.madison_workspaces where id = $1', [tester.workspaceId])).rows;
  if (workspace?.status !== 'active') refuse(`the workspace ${tester.workspaceId} is not active`);
  // The person's memberships in every workspace, as a sign-in reads them (madison_memberships_of).
  const memberships = (await query('select workspace_id, role from public.madison_memberships_of($1)', [tester.userId])).rows;
  if (memberships.length !== 1 || memberships[0]?.workspace_id !== tester.workspaceId || memberships[0]?.role !== 'owner')
    refuse(`the user ${tester.userId} must be the owner of ${tester.workspaceId} and a member of nothing else`);
  if (
    (await count(query, 'select 1 from public.madison_members where workspace_id = $1 and user_id <> $2', [
      tester.workspaceId,
      tester.userId,
    ])) > 0
  )
    refuse(`the workspace ${tester.workspaceId} has other members`);
  if ((await count(query, 'select 1 from public.madison_invites where workspace_id = $1', [tester.workspaceId])) > 0)
    refuse(`the workspace ${tester.workspaceId} has invites`);
  const [settings] = (await query('select settings from public.madison_workspace_settings where workspace_id = $1', [tester.workspaceId]))
    .rows;
  const accounts = (settings?.settings as { accounts?: unknown } | undefined)?.accounts;
  if (!settings || !Array.isArray(accounts) || accounts.length > 0) refuse(`the workspace ${tester.workspaceId} must have no ad account`);
  // The made-up rows from its last run, by name and last 4 characters, and nothing else.
  const secrets = (await query('select name, last4 from public.madison_secrets where workspace_id = $1', [tester.workspaceId])).rows;
  const isMadeUp = (row: Record<string, unknown>) => tester.rows.some(({ name, last4 }) => row.name === name && row.last4 === last4);
  if (!secrets.every(isMadeUp)) refuse(`the workspace ${tester.workspaceId} holds a key`);
}

/**
 * The made-up rows of a test workspace, sealed as the settings page seals typed ones. Again at each open, so they open also after
 * a rotation of MADISON_SECRET_KEY. Not through the settings route: that asks the provider first, which refuses the key.
 */
async function putMadeUpRows(query: Query, { workspaceId, rows }: Tester, secretKey: string, now: Date): Promise<void> {
  if (rows.length === 0) return;
  const keys = sealKeys({ MADISON_SECRET_KEY: secretKey }) ?? refuse('MADISON_SECRET_KEY is not set');
  for (const { name, text, last4 } of rows)
    await query(
      `insert into public.madison_secrets (workspace_id, name, sealed, last4, created_at, updated_at) values ($1, $2, $3, $4, $5, $5)
         on conflict (workspace_id, name) do update set sealed = excluded.sealed, last4 = excluded.last4, updated_at = excluded.updated_at`,
      [workspaceId, name, seal(text, { keys, purpose: `${workspaceId}/${name}` }), last4, utc(now)],
    );
}

/** The one kept chat of a test workspace, by its fixed id: a later open adds nothing. */
async function putKeptChat(query: Query, { workspaceId, email, chatId }: Tester, now: Date): Promise<void> {
  if (!chatId) return;
  await query(
    `insert into public.madison_chat_sessions (id, workspace_id, user_email, title, created_at, updated_at)
       values ($1, $2, $3, 'Cloud smoke test', $4, $4) on conflict (id) do nothing`,
    [chatId, workspaceId, email, utc(now)],
  );
}

export type SmokeCookie = { name: string; value: string; expiresAt: string };

/**
 * Checks, makes what is missing, and opens one session of the test person in the test workspace, `SMOKE_SESSION_MS` long.
 * The person's earlier sessions go. Run it in one transaction. The cookie is better-auth's: the session token and its
 * signature with `secret`, under the name that better-auth gives the session cookie at `baseUrl`. `command` says which test
 * person and workspace; the made-up rows of that workspace are sealed with `secretKey`.
 */
export async function openSmokeSession(
  query: Query,
  {
    secret,
    baseUrl,
    now = new Date(),
    command = 'open',
    secretKey = '',
  }: { secret: string; baseUrl: string; now?: Date; command?: OpenCommand; secretKey?: string },
): Promise<SmokeCookie> {
  const tester = TESTERS[command];
  if (!secret) refuse('BETTER_AUTH_SECRET is not set');
  if (!URL.canParse(baseUrl)) refuse("the app's address is not an address");
  if (await adoptCheckDue(query)) refuse('the check of an adopted workspace is still due: run cloud-db-setup first');
  await ensurePerson(query, tester, now);
  await ensureWorkspace(query, tester, now);
  await putMadeUpRows(query, tester, secretKey, now);
  await putKeptChat(query, tester, now);
  await query('delete from public.madison_auth_sessions where user_id = $1', [tester.userId]);
  const token = randomBytes(24).toString('hex');
  const expiresAt = new Date(now.getTime() + SMOKE_SESSION_MS);
  await query(
    `insert into public.madison_auth_sessions (id, token, user_id, expires_at, user_agent, active_organization_id, created_at, updated_at)
       values ($1, $2, $3, $4, 'madison-cloud-smoke', $5, $6, $6)`,
    [randomBytes(12).toString('hex'), token, tester.userId, utc(expiresAt), tester.workspaceId, utc(now)],
  );
  // better-call's signCookieValue, which better-auth's setSignedCookie runs: `<token>.<HMAC-SHA256, base64>`, URL-encoded.
  const value = encodeURIComponent(`${token}.${await makeSignature(token, secret)}`);
  const { name } = getCookies({ baseURL: baseUrl }).sessionToken;
  return { name, value, expiresAt: expiresAt.toISOString() };
}

/** Ends every session of the test persons. */
export async function closeSmokeSessions(query: Query): Promise<number> {
  return (
    await query('delete from public.madison_auth_sessions where user_id = any($1) returning id', [
      Object.values(TESTERS).map(({ userId }) => userId),
    ])
  ).rows.length;
}

async function inTransaction<T>(url: string, run: (query: Query) => Promise<T>): Promise<T> {
  const client = await connectWhenFree(
    () =>
      new pg.Client({
        connectionString: nodePostgresUrl(url),
        connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
        application_name: 'madison-cloud-smoke',
      }),
  );
  try {
    await client.query('BEGIN');
    // Off for the transaction: a table whose rows this login cannot see makes the read fail, not look empty.
    await client.query('set local row_security = off');
    await client.query('set local search_path = pg_catalog, public');
    const result = await run((text, values) => client.query(text, values));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

async function main(command: string | undefined, file: string | undefined, ...rest: string[]): Promise<void> {
  if (!command || !(command === 'close' || isOpen(command)) || !file)
    throw new Error(
      'Usage: node apps/web/scripts/cloud-smoke-session.ts open|open-turns|open-gemini|open-openai <cookie file> <app address> [--github-mask], or close <cookie file>...',
    );
  const url = process.env.MADISON_MIGRATIONS_URL;
  if (!url) throw new Error('MADISON_MIGRATIONS_URL is not set');
  if (command === 'close') {
    for (const cookieFile of [file, ...rest]) rmSync(cookieFile, { force: true });
    const ended = await inTransaction(url, closeSmokeSessions);
    console.log(`Ended ${ended} sessions of the smoke test`);
    return;
  }
  const [baseUrl = '', flag] = rest;
  const cookie = await inTransaction(url, (query) =>
    openSmokeSession(query, {
      secret: process.env.BETTER_AUTH_SECRET ?? '',
      baseUrl,
      command,
      secretKey: process.env.MADISON_SECRET_KEY ?? '',
    }),
  );
  // Masked in the run's log before the value is written anywhere: as it is, decoded, and the token alone.
  if (flag === '--github-mask') {
    console.log(`::add-mask::${cookie.value}`);
    console.log(`::add-mask::${decodeURIComponent(cookie.value)}`);
    console.log(`::add-mask::${decodeURIComponent(cookie.value).split('.')[0]}`);
  }
  writeFileSync(file, JSON.stringify(cookie), { mode: 0o600 });
  chmodSync(file, 0o600);
  console.log(`Opened a session of the smoke test in the workspace ${TESTERS[command].workspaceId}, until ${cookie.expiresAt}`);
}

if (import.meta.main) {
  main(process.argv[2], process.argv[3], ...process.argv.slice(4)).catch((error: unknown) => {
    // A refusal names only the test person and workspace: on the output, which every repository's log shows.
    if (error instanceof SmokeRefusal) console.log(error.message);
    // Any other error, only its message, on stderr (the deploy prints it in the private repository only): a connection
    // error can name the host and the login, never the password.
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
