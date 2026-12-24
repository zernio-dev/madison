import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Database } from '@madison/core/db';
import { readCaps } from '@madison/core/limits/policy';
import { isDisposableEmail } from '@madison/core/madison/cloud/disposable';
import { isMemberOf } from '@madison/core/madison/cloud/sign-up';
import { readWorkspaceKey } from '@madison/core/madison/secrets/workspace-key';
import { readWorkspaceModelChoice } from '@madison/core/madison/secrets/workspace-model-choice';
import { isAppOpen } from '@madison/core/madison/setup/setup-gate';

import { cloudRefusal, createCloudAuth } from '@/libs/auth/cloud-auth';
import type { CloudAuthConfig } from '@/libs/auth/config';
import { createTestDatabase, MADISON } from '@/libs/auth/__tests__/sign-in-harness';

import {
  closeSmokeSessions,
  GEMINI_ID,
  MADE_UP_GEMINI_KEY,
  MADE_UP_KEY,
  MADE_UP_OPENAI_KEY,
  OPENAI_ID,
  openSmokeSession,
  type OpenCommand,
  type Query,
  SMOKE_EMAIL,
  SMOKE_SESSION_MS,
  SMOKE_USER_ID,
  SMOKE_WORKSPACE_ID,
  SmokeRefusal,
  TURNS_ID,
} from '../cloud-smoke-session';

// The app's own read of the gate, on the test database: the workspace is the one named here.
const gate = vi.hoisted(() => ({ db: null as unknown, workspaceId: '' }));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => gate.db }));
vi.mock('@madison/core/madison/active-workspace', async (original) => ({
  ...(await original<object>()),
  activeWorkspaceId: () => gate.workspaceId,
}));

const config: CloudAuthConfig = {
  mode: 'cloud',
  signIn: 'google',
  zernio: null,
  secret: 'a-test-secret-that-is-long-enough-for-better-auth-0123456789',
  baseUrl: MADISON,
  googleClientId: 'google-client',
  googleClientSecret: 'google-secret',
  turnstileSecretKey: 'turnstile-secret',
  turnstileSiteKey: 'turnstile-site',
  caps: readCaps({}),
};

let migrated: PGlite;
let db: Database;
let query: Query;

beforeAll(async () => {
  migrated = ((await createTestDatabase()) as unknown as { $client: PGlite }).$client;
});
// Each test has a database of its own: a copy of the migrated one, which nothing writes to. A copy takes 0.2 seconds, the migrations a whole one.
beforeEach(async () => {
  const client = (await migrated.clone()) as PGlite;
  db = drizzle(client, { casing: 'snake_case' }) as unknown as Database;
  query = async (text, values) => ({ rows: (await client.query<Record<string, unknown>>(text, values)).rows });
});

const open = (now?: Date) => openSmokeSession(query, { secret: config.secret, baseUrl: MADISON, now });
/** The session that the app's own login finds for a cookie, with the cloud's better-auth and its options. */
const sessionOf = (cookie: { name: string; value: string }) =>
  createCloudAuth(config, db).api.getSession({ headers: new Headers({ cookie: `${cookie.name}=${cookie.value}` }) });
const rows = async (text: string, values: unknown[] = []) => (await query(text, values)).rows;

describe('the session of the cloud smoke test', () => {
  it('opens a session that the cloud login reads as the test person in the test workspace, and the gate lets in', async () => {
    const now = new Date();
    const cookie = await open(now);
    expect(cookie.name).toBe('better-auth.session_token');
    expect(cookie.expiresAt).toBe(new Date(now.getTime() + SMOKE_SESSION_MS).toISOString());
    const found = await sessionOf(cookie);
    if (!found) throw new Error('the cloud login found no session');
    expect(found.user).toMatchObject({ id: SMOKE_USER_ID, email: SMOKE_EMAIL, emailVerified: true });
    expect((found.session as { activeOrganizationId?: string }).activeOrganizationId).toBe(SMOKE_WORKSPACE_ID);
    // The gate of every request (libs/auth/index.ts › cloudMember): an address that may log in, and a member.
    expect(cloudRefusal(found.user)).toBeNull();
    expect(isDisposableEmail(SMOKE_EMAIL)).toBe(false);
    expect(await isMemberOf(db, SMOKE_USER_ID, SMOKE_WORKSPACE_ID)).toBe(true);
    // A workspace with no ad account and no key: it gets no sweep and no job.
    expect(await rows('select settings from madison_workspace_settings where workspace_id = $1', [SMOKE_WORKSPACE_ID])).toEqual([
      { settings: { workspace: { id: SMOKE_WORKSPACE_ID, name: 'Cloud smoke test' }, accounts: [] } },
    ]);
    expect(await rows('select action, actor_user_id from madison_audit where workspace_id = $1', [SMOKE_WORKSPACE_ID])).toEqual([
      { action: 'workspace.created', actor_user_id: SMOKE_USER_ID },
    ]);
    expect(await rows('select 1 from madison_auth_accounts')).toEqual([]);
    // Read as written, in UTC, and a request does not move the end (madison-auth.ts: no session refresh).
    expect(found.session.expiresAt.toISOString()).toBe(cookie.expiresAt);
    expect((await sessionOf(cookie))?.session.expiresAt.toISOString()).toBe(cookie.expiresAt);
  });

  it("names the cookie as better-auth does at the app's https address", async () => {
    const cookie = await openSmokeSession(query, { secret: config.secret, baseUrl: 'https://app.example.org' });
    expect(cookie.name).toBe('__Secure-better-auth.session_token');
  });

  it('refuses a cookie signed with another secret, and one whose session has ended', async () => {
    const cookie = await open();
    const forged = await openSmokeSession(query, { secret: 'another-secret-that-is-long-enough-0123456789abcdef', baseUrl: MADISON });
    expect(await sessionOf(forged)).toBeNull();
    // The second open ended the first session.
    expect(await sessionOf(cookie)).toBeNull();
    const old = await open(new Date(Date.now() - SMOKE_SESSION_MS - 1000));
    expect(await sessionOf(old)).toBeNull();
  });

  it('makes the person and the workspace once, and keeps one session at a time', async () => {
    await open();
    const cookie = await open();
    expect(await sessionOf(cookie)).not.toBeNull();
    expect(await rows('select id from madison_workspaces')).toEqual([{ id: SMOKE_WORKSPACE_ID }]);
    expect(await rows('select user_id from madison_members')).toEqual([{ user_id: SMOKE_USER_ID }]);
    expect(await rows('select user_id from madison_auth_sessions')).toEqual([{ user_id: SMOKE_USER_ID }]);
    expect(await rows('select 1 from madison_audit')).toHaveLength(1);
  });

  it('closes every session of the test person, and no other', async () => {
    const cookie = await open();
    await query(
      `insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values ('u2', 'Ana', 'ana@example.org', true, now(), now())`,
    );
    await query(
      `insert into madison_auth_sessions (id, token, user_id, expires_at, created_at, updated_at) values ('s2', 't2', 'u2', now() + interval '1 hour', now(), now())`,
    );
    expect(await closeSmokeSessions(query)).toBe(1);
    expect(await sessionOf(cookie)).toBeNull();
    expect(await rows('select user_id from madison_auth_sessions')).toEqual([{ user_id: 'u2' }]);
  });

  describe('the second test workspace, for the chat turns', () => {
    const secretKey = 'ab'.repeat(32);
    const openTurns = (key = secretKey) =>
      openSmokeSession(query, { secret: config.secret, baseUrl: MADISON, command: 'open-turns', secretKey: key });
    const keyWith = (MADISON_SECRET_KEY: string, workspaceId = TURNS_ID) =>
      readWorkspaceKey(db as never, workspaceId, 'anthropic-api-key', { MADISON_SECRET_KEY });

    it('has a person of its own and the made-up key, which the Worker reads as any key', async () => {
      const first = await open();
      const cookie = await openTurns();
      const found = await sessionOf(cookie);
      expect(found?.user).toMatchObject({ id: TURNS_ID, email: 'cloud-smoke-turns@madison.invalid', emailVerified: true });
      expect((found!.session as { activeOrganizationId?: string }).activeOrganizationId).toBe(TURNS_ID);
      expect(cloudRefusal(found!.user)).toBeNull();
      expect(await keyWith(secretKey)).toBe(MADE_UP_KEY);
      // The first workspace still has no key, and its session goes on.
      expect(await rows('select workspace_id, name from madison_secrets')).toEqual([{ workspace_id: TURNS_ID, name: 'anthropic-api-key' }]);
      expect(await sessionOf(first)).not.toBeNull();
      expect(await isMemberOf(db, SMOKE_USER_ID, TURNS_ID)).toBe(false);
      expect(await closeSmokeSessions(query)).toBe(2);
      expect(await rows('select 1 from madison_auth_sessions')).toEqual([]);
    });

    it('seals the key again at each open, so a new MADISON_SECRET_KEY opens it', async () => {
      await openTurns();
      await openTurns('cd'.repeat(32));
      expect(await keyWith('cd'.repeat(32))).toBe(MADE_UP_KEY);
      expect(await rows('select 1 from madison_secrets')).toHaveLength(1);
    });

    it.each([
      { command: 'open-gemini', id: GEMINI_ID, name: 'gemini-api-key', key: MADE_UP_GEMINI_KEY, provider: 'gemini' },
      { command: 'open-openai', id: OPENAI_ID, name: 'openai-api-key', key: MADE_UP_OPENAI_KEY, provider: 'codex' },
    ] as const)('$command: the workspace has $provider as its model, and its made-up key', async ({ command, id, name, key, provider }) => {
      await openTurns();
      const open = () => openSmokeSession(query, { secret: config.secret, baseUrl: MADISON, command, secretKey });
      await open();
      const found = await sessionOf(await open());
      expect((found!.session as { activeOrganizationId?: string }).activeOrganizationId).toBe(id);
      const env = { MADISON_SECRET_KEY: secretKey };
      expect(await readWorkspaceKey(db as never, id, name, env)).toBe(key);
      expect(await readWorkspaceModelChoice(db as never, id, env)).toEqual({ provider, model: null });
      expect(await readWorkspaceModelChoice(db as never, TURNS_ID, env)).toBeNull();
      expect(await closeSmokeSessions(query)).toBe(2);
      // Another tester's made-up key is not this one's.
      await query(`update madison_secrets set name = 'anthropic-api-key', last4 = $1 where workspace_id = $2 and name = $3`, [
        MADE_UP_KEY.slice(-4),
        id,
        name,
      ]);
      await expect(open()).rejects.toThrow(/holds a key/);
    });

    it('refuses with no MADISON_SECRET_KEY, and with any key that is not the made-up one', async () => {
      await expect(openTurns('')).rejects.toThrow(/MADISON_SECRET_KEY is not set/);
      await openTurns();
      await query('delete from madison_auth_sessions');
      await query(`update madison_secrets set last4 = 'real'`);
      await expect(openTurns()).rejects.toThrow(/holds a key/);
      await query(`update madison_secrets set last4 = $1, name = 'openai-api-key'`, [MADE_UP_KEY.slice(-4)]);
      await expect(openTurns()).rejects.toThrow(/holds a key/);
      expect(await rows('select 1 from madison_auth_sessions')).toEqual([]);
    });
  });

  describe('the kept chat, with which a test workspace counts as used', () => {
    const secretKey = 'ab'.repeat(32);
    const openAs = (command: OpenCommand, now?: Date) =>
      openSmokeSession(query, { secret: config.secret, baseUrl: MADISON, command, secretKey, now });
    const COMMANDS = ['open', 'open-turns', 'open-gemini', 'open-openai'] as const;
    const chats = () => rows('select * from madison_chat_sessions order by id');

    it('is in the three test workspaces that have a made-up key, by their fixed ids, and in no other one', async () => {
      await query(`insert into madison_workspaces (id, name, slug, created_at, updated_at) values ('acme', 'Acme', 'acme', now(), now())`);
      for (const command of COMMANDS) await openAs(command);
      expect((await chats()).map(({ id, workspace_id, user_email }) => [id, workspace_id, user_email])).toEqual([
        ['000000000000000000005101', 'cloud-smoke-turns', 'cloud-smoke-turns@madison.invalid'],
        ['000000000000000000005102', 'cloud-smoke-gemini', 'cloud-smoke-gemini@madison.invalid'],
        ['000000000000000000005103', 'cloud-smoke-openai', 'cloud-smoke-openai@madison.invalid'],
      ]);
    });

    it('is the only row that this adds', async () => {
      const tables = (await rows(`select tablename from pg_tables where schemaname = 'public' order by 1`)).map(
        ({ tablename }) => tablename,
      );
      const added = async () =>
        Object.fromEntries(
          await Promise.all(tables.map(async (table) => [table, (await rows(`select count(*)::int as n from "${String(table)}"`))[0]?.n])),
        );
      const none = await added();
      await openAs('open-turns');
      const some = await added();
      expect(Object.fromEntries(Object.entries(some).filter(([table, n]) => n !== none[table]))).toEqual({
        madison_auth_users: 1,
        madison_auth_sessions: 1,
        madison_workspaces: 1,
        madison_workspace_settings: 1,
        madison_members: 1,
        madison_audit: 1,
        madison_secrets: 1,
        madison_chat_sessions: 1,
      });
    });

    it('is added once: a second open adds nothing and changes nothing, also after a person renamed the chat', async () => {
      for (const command of COMMANDS) await openAs(command, new Date('2026-12-22T10:00:00Z'));
      await query(`update madison_chat_sessions set title = 'Renamed' where workspace_id = $1`, [TURNS_ID]);
      const before = await chats();
      for (const command of COMMANDS) await openAs(command, new Date('2026-12-23T10:00:00Z'));
      expect(await chats()).toEqual(before);
      expect(before).toHaveLength(3);
    });

    it('opens the app of these three, and leaves the first test workspace in the set-up', async () => {
      for (const command of COMMANDS) await openAs(command);
      gate.db = db;
      const opened: Record<string, boolean> = {};
      for (const workspaceId of [SMOKE_WORKSPACE_ID, TURNS_ID, GEMINI_ID, OPENAI_ID]) {
        gate.workspaceId = workspaceId;
        opened[workspaceId] = await isAppOpen({});
      }
      expect(opened).toEqual({ [SMOKE_WORKSPACE_ID]: false, [TURNS_ID]: true, [GEMINI_ID]: true, [OPENAI_ID]: true });
    });
  });

  describe('refuses, and makes no session', () => {
    const refused = async (reason: RegExp) => {
      await expect(open()).rejects.toThrow(SmokeRefusal);
      await expect(open()).rejects.toThrow(reason);
      expect(await rows('select 1 from madison_auth_sessions where user_id = $1', [SMOKE_USER_ID])).toEqual([]);
    };

    it('while the check of an adopted workspace is due, and opens once it passed', async () => {
      await query(`insert into madison_workspaces (id, name, slug, created_at, updated_at) values ('acme', 'Acme', 'acme', now(), now())`);
      await query(
        `insert into madison_audit (id, workspace_id, action, created_at, updated_at) values ('a00000000000000000000001', 'acme', 'workspace.adopted', now(), now())`,
      );
      await refused(/adopted workspace is still due/);
      await query(
        'create table madison_cloud_setup (setup_id text primary key, created_at timestamptz not null default now(), adopt_checked_at timestamptz)',
      );
      await query(`insert into madison_cloud_setup (setup_id) values ('production')`);
      await refused(/adopted workspace is still due/);
      await query(`update madison_cloud_setup set adopt_checked_at = now()`);
      expect(await sessionOf(await open())).not.toBeNull();
    });

    it('when the test person has a linked account, or another user has its address', async () => {
      await open();
      await query(
        `insert into madison_auth_accounts (id, account_id, provider_id, user_id, created_at, updated_at) values ('x1', 'g-1', 'google', $1, now(), now())`,
        [SMOKE_USER_ID],
      );
      await query('delete from madison_auth_sessions');
      await refused(/linked account/);
      await query('delete from madison_auth_users');
      await query(
        `insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values ('u9', 'X', $1, true, now(), now())`,
        [SMOKE_EMAIL],
      );
      await refused(/another user has the address/);
    });

    it('when the test person is in another workspace, or the test workspace has someone else', async () => {
      await open();
      await query('delete from madison_auth_sessions');
      await query(`insert into madison_workspaces (id, name, slug, created_at, updated_at) values ('acme', 'Acme', 'acme', now(), now())`);
      await query(
        `insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values ('m9', 'acme', $1, 'member', now(), now())`,
        [SMOKE_USER_ID],
      );
      await refused(/a member of nothing else/);
      await query(`delete from madison_members where id = 'm9'`);
      await query(
        `insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values ('u2', 'Ana', 'ana@example.org', true, now(), now())`,
      );
      await query(
        `insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values ('m8', $1, 'u2', 'member', now(), now())`,
        [SMOKE_WORKSPACE_ID],
      );
      await refused(/has other members/);
    });

    it('when the test workspace has an ad account, a key, is being deleted, or is an adopted one', async () => {
      await open();
      await query('delete from madison_auth_sessions');
      await query(`update madison_workspace_settings set settings = jsonb_set(settings, '{accounts}', '[{"id": "act_1"}]')`);
      await refused(/no ad account/);
      await query(`update madison_workspace_settings set settings = jsonb_set(settings, '{accounts}', '[]')`);
      await query(
        `insert into madison_secrets (workspace_id, name, sealed, last4, created_at, updated_at) values ($1, 'zernio-api-key', 'sealed', 'abcd', now(), now())`,
        [SMOKE_WORKSPACE_ID],
      );
      await refused(/holds a key/);
      await query('delete from madison_secrets');
      await query(`update madison_workspaces set status = 'deleting'`);
      await refused(/is not active/);
      await query(`update madison_workspaces set status = 'active'`);
      await query(
        `insert into madison_audit (id, workspace_id, action, created_at, updated_at) values ('a00000000000000000000002', $1, 'workspace.adopted', now(), now())`,
        [SMOKE_WORKSPACE_ID],
      );
      await refused(/adopted/);
    });
  });
});
