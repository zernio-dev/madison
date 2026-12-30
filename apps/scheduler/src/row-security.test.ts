import { randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrateDatabase } from '@madison/core/db/migrate';
import { MADISON_ROLES, ROLE_CHECK, type RoleCheckRow, roleProblems, roleStatements, tenantStatements } from '@madison/core/db/roles';
import { madisonState } from '@madison/core/db/schema/madison-state';
import { withPgDb } from './shared/pg-db';

/** A Postgres server this test may create a database and roles on. CI has one (the job scheduler of ci.yml); elsewhere the test is skipped. */
const SERVER_URL = process.env.MADISON_TEST_DATABASE_URL;

describe.skipIf(!SERVER_URL && !process.env.CI)('row-level security on a real Postgres', () => {
  const name = `madison_test_${randomUUID().replaceAll('-', '')}`;
  const suffix = randomBytes(6).toString('hex');
  const password = randomBytes(18).toString('hex');
  // The tables' owner, as the one login of a self-hosted install with its own Postgres: no superuser.
  const owner = `madison_owner_${suffix}`;
  // Two login roles made as db/roles.ts makes madison_web: one of a hosted Madison with many workspaces (a member of
  // madison_tenant), and one of any other install with a login per caller.
  const held = { ...MADISON_ROLES[0]!, name: `madison_held_${suffix}` };
  const plain = { ...MADISON_ROLES[0]!, name: `madison_plain_${suffix}` };
  // The staff login of a hosted Madison, made as db/roles.ts makes madison_staff: never held.
  const staff = { ...MADISON_ROLES.find((role) => role.name === 'madison_staff')!, name: `madison_staff_${suffix}` };
  const urlAs = (user?: string) =>
    Object.assign(new URL(SERVER_URL!), { pathname: `/${name}` }, user ? { username: user, password } : {}).href;
  const login = (user: string) => ({ connectionString: urlAs(user), applicationName: 'madison-test' });
  const onServer = async (statements: string[]) => {
    const client = new Client({ connectionString: SERVER_URL });
    await client.connect();
    try {
      for (const statement of statements) await client.query(statement);
    } finally {
      await client.end();
    }
  };
  const rows = async (user: string, statement: string) => withPgDb(login(user), async (db) => (await db.execute(statement)).rows);
  /** Runs the statements in one transaction of `user` that first names `workspace`; returns the last one's rows. */
  const inWorkspace = (user: string, workspace: string, statements: string[]) =>
    withPgDb(login(user), async (db) =>
      db.transaction(async (tx) => {
        await tx.execute(`select set_config('app.workspace_id', '${workspace}', true)`);
        let last: Record<string, unknown>[] = [];
        for (const statement of statements) last = (await tx.execute(statement)).rows;
        return last;
      }),
    );
  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => 'no error',
      (error: unknown) => String((error as Error).cause ?? error),
    );
  const cursors = (user: string) => rows(user, 'select workspace_id, change_event_cursor from madison_state order by workspace_id');
  const insertSecret = (workspace: string) =>
    `insert into madison_secrets (name, sealed, last4, created_at, updated_at, workspace_id) values ('k', 's', 'l', now(), now(), '${workspace}')`;
  /** The db client module, loaded again: its pool reads DATABASE_URL once. */
  const freshClient = async (user?: string) => {
    vi.stubEnv('DATABASE_URL', urlAs(user));
    vi.resetModules();
    return import('@madison/core/db/client');
  };

  beforeAll(async () => {
    await onServer([
      // The migration gives the question of the daily purge to this name, when the server has it. Made without a password or a right.
      `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'madison_scheduler') THEN CREATE ROLE madison_scheduler; END IF; END $$`,
      `CREATE ROLE ${owner} LOGIN PASSWORD '${password}'`,
      `CREATE DATABASE ${name} OWNER ${owner}`,
      ...roleStatements(held, `'${password}'`),
      ...roleStatements(plain, `'${password}'`),
      ...tenantStatements([held]),
      ...roleStatements(staff, `'${password}'`),
      // A person put staff in madison_tenant by mistake: roles.ts takes it out again.
      `GRANT madison_tenant TO ${staff.name}`,
      ...tenantStatements([held, staff]),
    ]);
    await migrateDatabase({ DATABASE_URL: urlAs(owner), MADISON_MIGRATE_ON_START: '1' });
    for (const workspace of ['a', 'b', ''])
      await rows(
        owner,
        `insert into madison_state (customer_id, change_event_cursor, created_at, updated_at, workspace_id) values ('c1', '${workspace}-cursor', now(), now(), '${workspace}')`,
      );
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    // madison_tenant and madison_scheduler stay: other databases of this server may use them, and they hold nothing by themselves.
    await onServer([
      `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`,
      ...[owner, held.name, plain.name, staff.name].map((role) => `DROP ROLE IF EXISTS ${role}`),
    ]);
  });

  const ALL = [
    { workspace_id: '', change_event_cursor: '-cursor' },
    { workspace_id: 'a', change_event_cursor: 'a-cursor' },
    { workspace_id: 'b', change_event_cursor: 'b-cursor' },
  ];

  it('makes the staff login no member of madison_tenant and no superuser, so it reads every workspace', async () => {
    const client = new Client({ connectionString: SERVER_URL });
    await client.connect();
    let found: RoleCheckRow[];
    try {
      found = (await client.query<RoleCheckRow>(ROLE_CHECK, [[held.name, staff.name]])).rows;
    } finally {
      await client.end();
    }
    expect(roleProblems([held, staff], found, true)).toEqual([]);
    expect(found.find((row) => row.name === staff.name)).toMatchObject({
      tenant: false,
      super: false,
      createrole: false,
      bypassrls: false,
      powerful_member: false,
      owner: false,
    });
    expect(await cursors(staff.name)).toEqual(ALL);
    // And the held login, in the same database, sees no row without a workspace.
    expect(await cursors(held.name)).toEqual([]);
  });

  it('is on, with one policy, for every table that has workspace_id', async () => {
    const tables = await rows(
      owner,
      `select c.relname as name, c.relrowsecurity as rls,
         (select count(*)::int from pg_policies p where p.tablename = c.relname and p.policyname = 'madison_own_workspace') as policies
       from pg_class c join information_schema.columns col on col.table_name = c.relname and col.table_schema = 'public' and col.column_name = 'workspace_id'
       where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' order by c.relname`,
    );
    expect(tables.length).toBeGreaterThanOrEqual(25);
    expect(tables.map((table) => table.name)).toEqual(expect.arrayContaining(['madison_invites', 'madison_members']));
    for (const table of tables) expect(table).toEqual({ name: table.name, rls: true, policies: 1 });
  });

  it("keeps each workspace's members and invites to it, and gives the two reads before a workspace only to held logins", async () => {
    await rows(
      owner,
      `insert into madison_auth_users (id, name, email, created_at, updated_at) values ('ua', 'A', 'a@a.example', now(), now()), ('ub', 'B', 'b@b.example', now(), now());
       insert into madison_workspaces (id, name, slug, created_at, updated_at) values ('a', 'A', 'a', now(), now()), ('b', 'B', 'b', now(), now());
       insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values ('ma', 'a', 'ua', 'owner', now(), now()), ('mb', 'b', 'ub', 'owner', now(), now());
       insert into madison_invites (id, workspace_id, email, role, status, expires_at, inviter_id, created_at, updated_at)
         values ('ia', 'a', 'x@a.example', 'member', 'pending', now() + interval '1 day', 'ua', now(), now()),
                ('ib', 'b', 'y@b.example', 'member', 'pending', now() + interval '1 day', 'ub', now(), now())`,
    );
    const emails = `select m.workspace_id, u.email from madison_members m join madison_auth_users u on u.id = m.user_id
      union all select workspace_id, email from madison_invites order by 1, 2`;
    expect(await rows(held.name, emails)).toEqual([]);
    expect(await inWorkspace(held.name, 'a', [emails])).toEqual([
      { workspace_id: 'a', email: 'a@a.example' },
      { workspace_id: 'a', email: 'x@a.example' },
    ]);
    // A's transaction cannot add a member to B, nor move an invite there.
    expect(
      await failure(
        inWorkspace(held.name, 'a', [
          `insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values ('m2', 'b', 'ua', 'member', now(), now())`,
        ]),
      ),
    ).toMatch(/row-level security/);
    expect(await inWorkspace(held.name, 'a', [`update madison_invites set status = 'canceled' where id = 'ib' returning id`])).toEqual([]);
    expect(await rows(held.name, `select workspace_id, role from madison_memberships_of('ub')`)).toEqual([
      { workspace_id: 'b', role: 'owner' },
    ]);
    expect(await rows(held.name, `select workspace_id, email, status from madison_invite_by_token('ia')`)).toEqual([
      { workspace_id: 'a', email: 'x@a.example', status: 'pending' },
    ]);
    for (const user of [plain.name, staff.name])
      expect(await failure(rows(user, `select * from madison_memberships_of('ua')`)), user).toMatch(/permission denied/);
    // The question of the daily purge is for the scheduler's login alone, and none of these is it.
    for (const user of [held.name, plain.name, staff.name])
      expect(await failure(rows(user, 'select * from madison_workspaces_with_due_deletes(now()::timestamp)')), user).toMatch(
        /permission denied/,
      );
  });

  it('answers the question of the daily purge to the login madison_scheduler: the workspaces with something due, and no other', async () => {
    await rows(
      owner,
      `insert into madison_chat_sessions (id, user_email, created_at, updated_at, deleted_at, workspace_id)
         values ('chat-a', 'p@a.example', now(), now(), now() - interval '40 days', 'a'),
                ('chat-b', 'p@b.example', now(), now(), null, 'b'), ('chat-c', 'p@c.example', now(), now(), now(), 'c');
       insert into madison_chat_routines (id, name, prompt, user_email, created_at, updated_at, deleted_at, workspace_id, kind, enabled, schedule, thread)
         values ('routine-d', 'n', 'p', 'p@d.example', now(), now(), now() - interval '40 days', 'd', 'routine', false, '{}', 'new')`,
    );
    // The login itself, as after its own sign-in: this needs no password of a role that a server may have already.
    const found = await withPgDb({ connectionString: urlAs(), applicationName: 'madison-test' }, async (db) => {
      await db.execute('set session authorization madison_scheduler');
      return (
        await db.execute(
          `select session_user as login, workspace_id from madison_workspaces_with_due_deletes((now() - interval '30 days')::timestamp) order by 2`,
        )
      ).rows;
    });
    expect(found).toEqual([
      { login: 'madison_scheduler', workspace_id: 'a' },
      { login: 'madison_scheduler', workspace_id: 'd' },
    ]);
  });

  it('holds neither the owner (who is no superuser) nor a login role that is no member of madison_tenant', async () => {
    expect(await cursors(owner)).toEqual(ALL);
    expect(await cursors(plain.name)).toEqual(ALL);
    expect(await inWorkspace(plain.name, 'a', [`${insertSecret('b')} returning workspace_id`])).toEqual([{ workspace_id: 'b' }]);
  });

  it('shows a member of madison_tenant no row, and lets it write none, when no workspace is set', async () => {
    expect(await cursors(held.name)).toEqual([]);
    expect(await failure(rows(held.name, insertSecret('a')))).toMatch(/row-level security/);
    expect(await failure(rows(held.name, insertSecret('')))).toMatch(/row-level security/);
    expect(await rows(held.name, `update madison_state set change_event_cursor = 'x' returning workspace_id`)).toEqual([]);
    expect(await rows(held.name, 'delete from madison_state returning workspace_id')).toEqual([]);
    // A member that sets a role which is no member stays held: the policy checks the login too.
    const afterSetRole = await withPgDb(login(held.name), async (db) => {
      await db.execute('set role pg_read_all_data');
      return (await db.execute('select * from madison_state')).rows;
    });
    expect(afterSetRole).toEqual([]);
  });

  it("shows a member only the set workspace's rows, and refuses a write into another workspace", async () => {
    expect(await inWorkspace(held.name, 'a', ['select workspace_id, change_event_cursor from madison_state'])).toEqual([ALL[1]]);
    expect(await failure(inWorkspace(held.name, 'a', [insertSecret('b')]))).toMatch(/row-level security/);
    expect(await failure(inWorkspace(held.name, 'a', [`update madison_state set workspace_id = 'b'`]))).toMatch(/row-level security/);
    expect(
      await inWorkspace(held.name, 'a', [`update madison_state set change_event_cursor = 'x' where workspace_id = 'b' returning 1`]),
    ).toEqual([]);
    expect(await inWorkspace(held.name, 'a', [`delete from madison_state where workspace_id <> 'a' returning 1`])).toEqual([]);
    expect(await cursors(owner)).toEqual(ALL);
  });

  it('forgets the workspace when the transaction ends, and the empty setting it leaves matches no row', async () => {
    const seen = await withPgDb(login(held.name), async (db) => {
      await db.transaction(async (tx) => {
        await tx.execute(`select set_config('app.workspace_id', 'a', true)`);
      });
      return {
        setting: (await db.execute(`select current_setting('app.workspace_id', true) as value`)).rows[0]!.value,
        rows: (await db.execute('select * from madison_state')).rows,
      };
    });
    expect(seen).toEqual({ setting: '', rows: [] });
  });

  it('runs withWorkspace of cloud mode in one transaction of that workspace, for getDb() under it too, side by side', async () => {
    const { getDb, withWorkspace } = await freshClient(held.name);
    const read = (workspace: string) =>
      withWorkspace(
        workspace,
        async (db) => ({
          given: (await db.execute('select change_event_cursor as cursor from madison_state')).rows,
          getDb: (await getDb().execute('select change_event_cursor as cursor from madison_state')).rows,
        }),
        { MADISON_MODE: 'cloud' },
      );
    const [a, b] = await Promise.all([read('a'), read('b')]);
    expect(a).toEqual({ given: [{ cursor: 'a-cursor' }], getDb: [{ cursor: 'a-cursor' }] });
    expect(b).toEqual({ given: [{ cursor: 'b-cursor' }], getDb: [{ cursor: 'b-cursor' }] });
    expect((await getDb().execute('select * from madison_state')).rows).toEqual([]);

    // Work started inside and not awaited cannot reach the ended transaction's connection.
    // Caught at once, so a slow commit cannot leave the rejection unhandled.
    const failed = (use: () => unknown) =>
      new Promise((resolve) => setTimeout(resolve, 5)).then(use).then(
        () => 'no error',
        // drizzle wraps a refused query in its own error; the cause is withWorkspace's.
        (error: unknown) => String((error as Error).cause ?? error),
      );
    const stray: Promise<string>[] = [];
    await withWorkspace(
      'a',
      async (db) => {
        // A query built inside and sent only after the end: its connection may by then serve another workspace.
        // A select builder keeps the session itself: only the connection's own guard stops it.
        const built = db.select({ cursor: madisonState.changeEventCursor }).from(madisonState);
        stray.push(
          failed(() => getDb()),
          failed(() => db.execute('select 1')),
          failed(() => built),
        );
      },
      { MADISON_MODE: 'cloud' },
    );
    for (const result of await Promise.all(stray)) expect(result).toMatch('the workspace transaction has ended');
  });

  it("runs a request's workspace statement by statement: only its rows, writes refused elsewhere, nested transactions too", async () => {
    const { getDb, withRequestWorkspace, withWorkspace } = await freshClient(held.name);
    const cloud = { MADISON_MODE: 'cloud' };
    const cursorsNow = async () => (await getDb().execute('select change_event_cursor as cursor from madison_state')).rows;
    const read = (workspace: string) =>
      withRequestWorkspace(
        workspace,
        async () => ({
          statement: await cursorsNow(),
          transaction: await getDb().transaction(
            async (tx) => (await tx.execute('select change_event_cursor as cursor from madison_state')).rows,
          ),
          nested: await withWorkspace(workspace, async () => cursorsNow(), cloud),
        }),
        cloud,
      );
    const [a, b] = await Promise.all([read('a'), read('b')]);
    expect(a).toEqual({ statement: [{ cursor: 'a-cursor' }], transaction: [{ cursor: 'a-cursor' }], nested: [{ cursor: 'a-cursor' }] });
    expect(b).toEqual({ statement: [{ cursor: 'b-cursor' }], transaction: [{ cursor: 'b-cursor' }], nested: [{ cursor: 'b-cursor' }] });
    await withRequestWorkspace(
      'a',
      async () => {
        expect(await failure(getDb().execute(insertSecret('b')))).toMatch(/row-level security/);
        expect(await failure(getDb().transaction(async (tx) => tx.execute(insertSecret('b'))))).toMatch(/row-level security/);
        expect(
          (await getDb().execute(`update madison_state set change_event_cursor = 'x' where workspace_id = 'b' returning 1`)).rows,
        ).toEqual([]);
        // Each statement is a transaction of its own: the setting does not stay on the connection after it.
        expect((await getDb().execute(`select current_setting('app.workspace_id', true) as value`)).rows).toEqual([{ value: 'a' }]);
      },
      cloud,
    );
    // Outside, the same pool reads nothing: no statement kept the workspace on a connection it gave back.
    expect(await cursorsNow()).toEqual([]);
    expect(await cursors(owner)).toEqual(ALL);
  });

  it('does a staff action of Zernio’s admin once, also when the same request comes five times at the same moment', async () => {
    await rows(
      owner,
      `insert into madison_workspaces (id, name, slug, status, created_at, updated_at) values ('staffed', 'staffed', 'staffed', 'active', now(), now())`,
    );
    await freshClient(held.name);
    vi.stubEnv('MADISON_MODE', 'cloud');
    try {
      const { runStaffRequest } = await import('@madison/core/limits/staff-request');
      const request = {
        requestId: randomUUID(),
        workspaceId: 'staffed',
        actor: 'zernio:0123456789abcdef01234567',
        reason: 'A test',
      } as const;
      const results = await Promise.all(Array.from({ length: 5 }, () => runStaffRequest({ ...request, action: 'pause' })));
      expect(results.filter((result) => result !== null)).toEqual([{ id: 'staffed', status: 'suspended', caps: {}, flagged: false }]);
      expect(await rows(owner, `select action from madison_audit where workspace_id = 'staffed' order by action`)).toEqual([
        { action: 'limits.staff_request' },
        { action: 'limits.suspended' },
      ]);
    } finally {
      vi.stubEnv('MADISON_MODE', '');
      await rows(owner, `delete from madison_audit where workspace_id = 'staffed'`);
      await rows(owner, `delete from madison_workspaces where id = 'staffed'`);
    }
  });

  it('refuses cloud mode on a database where a workspace table has no row-level security', async () => {
    await rows(owner, 'alter table madison_secrets disable row level security');
    try {
      const { withWorkspace } = await freshClient(held.name);
      await expect(withWorkspace('a', async () => 'ran', { MADISON_MODE: 'cloud' })).rejects.toThrow(
        'needs a database login that row-level security holds',
      );
    } finally {
      await rows(owner, 'alter table madison_secrets enable row level security');
    }
  });

  it('checks the membership of madison_tenant in each transaction, so a REVOKE counts at once', async () => {
    const { withWorkspace } = await freshClient(held.name);
    const cloud = { MADISON_MODE: 'cloud' };
    expect(await withWorkspace('a', async () => 'ran', cloud)).toBe('ran');
    await onServer([`REVOKE madison_tenant FROM ${held.name}`]);
    try {
      await expect(withWorkspace('a', async () => 'ran', cloud)).rejects.toThrow('needs a database login that row-level security holds');
    } finally {
      await onServer(tenantStatements([held]));
    }
    expect(await withWorkspace('a', async () => 'ran', cloud)).toBe('ran');
  });

  it('refuses cloud mode on a login that row-level security does not hold: the owner, a non-member, a superuser', async () => {
    for (const user of [owner, plain.name, undefined]) {
      const { withWorkspace } = await freshClient(user);
      await expect(withWorkspace('a', async () => 'ran', { MADISON_MODE: 'cloud' })).rejects.toThrow(
        'needs a database login that row-level security holds',
      );
    }
  });
});
