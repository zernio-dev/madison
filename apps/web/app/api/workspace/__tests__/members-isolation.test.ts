import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, describe, expect, it } from 'vitest';

import { tenantStatements } from '@madison/core/db/roles';
import {
  acceptInvite,
  acceptInviteById,
  cancelInvite,
  createInvite,
  inviteIdOf,
  listPeople,
  type MembersDb,
  type MembersProblem,
  memberHasRight,
  removeMember,
  setLevel,
  signInWaysOf,
} from '@madison/core/madison/members/members';

// The members and the invites of two workspaces, A and B, on the real migrations, read and written by a login that
// row-level security holds (a member of madison_tenant), as the app's login of a hosted Madison is.

const MIGRATIONS = fileURLToPath(new URL('../../../../../../packages/core/drizzle', import.meta.url));
const NOW = new Date('2026-12-01T10:00:00Z');

const client = new PGlite();
const db = drizzle(client, { casing: 'snake_case' });

/** As the tables' owner (the migration's login), whom the policies do not hold. */
async function asOwner<T>(run: () => Promise<T>): Promise<T> {
  await client.query('reset role');
  try {
    return await run();
  } finally {
    await client.query('set role madison_app');
  }
}

/** One workspace's transaction, as db/client.ts › withWorkspace opens it. */
const open = <T>(workspaceId: string, run: (workspaceDb: MembersDb) => Promise<T>): Promise<T> =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.workspace_id', ${workspaceId}, true)`);
    return run(tx as unknown as MembersDb);
  });

const problem = (promise: Promise<unknown>): Promise<MembersProblem | string> =>
  promise.then(
    () => 'no problem',
    (error: { problem?: MembersProblem; message: string }) => error.problem ?? error.message,
  );

const person = (id: string, email: string, emailVerified = true) => ({ id, email, emailVerified });
const ownerB = person('user-b', 'owner@b.example');
const joiner = person('user-new', 'new@a.example');

const membersOf = (workspaceId: string) =>
  asOwner(
    async () =>
      (await db.execute(sql`select user_id, role from madison_members where workspace_id = ${workspaceId} order by user_id`)).rows,
  );

beforeAll(async () => {
  // madison_tenant before the migrations, as db/roles.ts makes it on a hosted database: the migration grants its functions.
  await client.exec(`create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;`);
  await migrate(db, { migrationsFolder: MIGRATIONS });
  await client.exec(`grant select, insert, update, delete on all tables in schema public to madison_app;`);
  for (const statement of tenantStatements([])) await client.exec(statement);
  const at = NOW.toISOString();
  for (const [id, email] of [
    ['user-a', 'owner@a.example'],
    ['user-b', 'owner@b.example'],
    ['user-new', 'new@a.example'],
    ['user-unverified', 'unverified@a.example'],
  ])
    await db.execute(
      sql`insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values (${id}, ${id}, ${email}, ${id !== 'user-unverified'}, ${at}, ${at})`,
    );
  for (const id of ['a', 'b'])
    await db.execute(
      sql`insert into madison_workspaces (id, name, slug, created_at, updated_at) values (${id}, ${id}, ${id}, ${at}, ${at})`,
    );
  await db.execute(
    sql`insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values ('m-a', 'a', 'user-a', 'owner', ${at}, ${at}), ('m-b', 'b', 'user-b', 'owner', ${at}, ${at})`,
  );
  await client.query('set role madison_app');
}, 60_000);

describe('members and invites, held by row-level security', () => {
  it('shows a held login no member and no invite outside a workspace, and only its own inside one', async () => {
    expect((await db.execute(sql`select * from madison_members`)).rows).toEqual([]);
    expect(await open('a', async (a) => (await a.execute(sql`select user_id from madison_members`)).rows)).toEqual([{ user_id: 'user-a' }]);
    await open('b', (b) => createInvite(b, { workspaceId: 'b', inviterId: 'user-b', email: 'Someone@B.example', level: 'chat' }, NOW));
    const seenByA = await open('a', (a) => listPeople(a, 'a', 'user-a', NOW));
    expect(seenByA.members.map((member) => member.email)).toEqual(['owner@a.example']);
    expect(seenByA.invites).toEqual([]);
    expect(await open('a', async (a) => (await a.execute(sql`select email from madison_invites`)).rows)).toEqual([]);
    const seenByB = await open('b', (b) => listPeople(b, 'b', 'user-b', NOW));
    expect(seenByB.invites.map((invite) => invite.email)).toEqual(['someone@b.example']);
  });

  it('reads how the members of a workspace log in, and nothing of another workspace', async () => {
    await asOwner(() =>
      client.exec(`insert into madison_auth_accounts (id, account_id, provider_id, user_id, created_at, updated_at) values
        ('1', 'z-a', 'zernio', 'user-a', now(), now()), ('2', 'g-a', 'google', 'user-a', now(), now()), ('3', 'g-b', 'google', 'user-b', now(), now())`),
    );
    expect(await open('a', (a) => signInWaysOf(a, 'a'))).toEqual(new Map([['user-a', ['google', 'zernio']]]));
    expect(await open('a', (a) => signInWaysOf(a, 'b'))).toEqual(new Map());
  });

  it("refuses A's owner in B: no list, no invite, no removal, no cancel", async () => {
    expect(await problem(open('b', (b) => listPeople(b, 'b', 'user-a', NOW)))).toBe('not-found');
    expect(
      await problem(open('b', (b) => createInvite(b, { workspaceId: 'b', inviterId: 'user-a', email: 'x@a.example', level: 'chat' }, NOW))),
    ).toBe('not-owner');
    // Named B while in A's transaction: B's rows are not there to read.
    expect(
      await problem(open('a', (a) => createInvite(a, { workspaceId: 'b', inviterId: 'user-b', email: 'x@a.example', level: 'chat' }, NOW))),
    ).toBe('not-owner');
    expect(await problem(open('a', (a) => removeMember(a, { workspaceId: 'b', actorId: 'user-a', userId: 'user-b' })))).toBe('not-owner');
    expect(await problem(open('b', (b) => removeMember(b, { workspaceId: 'b', actorId: 'user-a', userId: 'user-b' })))).toBe('not-owner');
    const [{ id }] = (await asOwner(() => db.execute(sql`select id from madison_invites where workspace_id = 'b'`))).rows as [
      { id: string },
    ];
    expect(await problem(open('a', (a) => cancelInvite(a, { workspaceId: 'a', actorId: 'user-a', inviteId: id }, NOW)))).toBe('not-found');
    expect(await membersOf('b')).toEqual([{ user_id: 'user-b', role: 'owner' }]);
    expect(await asOwner(async () => (await db.execute(sql`select status from madison_invites where id = ${id}`)).rows)).toEqual([
      { status: 'pending' },
    ]);
  });

  it('keeps only the SHA-256 of the link, and lets only the invited person join, once', async () => {
    const { token, invite } = await open('a', (a) =>
      createInvite(a, { workspaceId: 'a', inviterId: 'user-a', email: 'new@a.example', level: 'chat' }, NOW),
    );
    expect(invite.id).toBe(inviteIdOf(token));
    expect(JSON.stringify(await asOwner(async () => (await db.execute(sql`select * from madison_invites`)).rows))).not.toContain(token);

    expect(await problem(acceptInvite(db, { token, person: ownerB }, open, NOW))).toBe('other-email');
    expect(
      await problem(
        acceptInviteById(db, { inviteId: inviteIdOf(token), person: person('user-unverified', 'new@a.example', false) }, open, NOW),
      ),
    ).toBe('unverified');
    expect(await problem(acceptInvite(db, { token: 'x'.repeat(43), person: joiner }, open, NOW))).toBe('not-found');
    expect(await problem(acceptInvite(db, { token: 'short', person: joiner }, open, NOW))).toBe('not-found');

    expect(await acceptInvite(db, { token, person: joiner }, open, NOW)).toEqual({ workspaceId: 'a' });
    expect(await membersOf('a')).toEqual([
      { user_id: 'user-a', role: 'owner' },
      { user_id: 'user-new', role: 'member' },
    ]);
    expect(await membersOf('b')).toEqual([{ user_id: 'user-b', role: 'owner' }]);
    expect(await problem(acceptInvite(db, { token, person: joiner }, open, NOW))).toBe('used');
    expect(
      await asOwner(
        async () =>
          (await db.execute(sql`select action, actor_user_id from madison_audit where workspace_id = 'a' order by created_at, action`))
            .rows,
      ),
    ).toEqual(
      expect.arrayContaining([
        { action: 'member.invited', actor_user_id: 'user-a' },
        { action: 'member.joined', actor_user_id: 'user-new' },
      ]),
    );
  });

  it('refuses an expired link, and a person who belongs to another workspace', async () => {
    const late = await open('a', (a) =>
      createInvite(a, { workspaceId: 'a', inviterId: 'user-a', email: 'late@a.example', level: 'chat' }, NOW),
    );
    const later = new Date(NOW.getTime() + 8 * 86_400_000);
    expect(await problem(acceptInvite(db, { token: late.token, person: person('user-late', 'late@a.example') }, open, later))).toBe(
      'expired',
    );
    const toB = await open('a', (a) =>
      createInvite(a, { workspaceId: 'a', inviterId: 'user-a', email: 'owner@b.example', level: 'chat' }, NOW),
    );
    expect(await problem(acceptInvite(db, { token: toB.token, person: ownerB }, open, NOW))).toBe('other-workspace');
    expect(await membersOf('a')).not.toContainEqual(expect.objectContaining({ user_id: 'user-b' }));
  });

  it("checks again, under the person's lock, that no other workspace took them since the first check", async () => {
    const racer = person('user-racer', 'racer@a.example');
    const invite = await open('a', (a) =>
      createInvite(a, { workspaceId: 'a', inviterId: 'user-a', email: racer.email, level: 'chat' }, NOW),
    );
    // Another workspace adds the person between the check before the transaction and the transaction: as a second accept
    // or a sign-up's free workspace would, at once.
    const joinedElsewhere = <T>(workspaceId: string, run: (workspaceDb: MembersDb) => Promise<T>): Promise<T> =>
      asOwner(() =>
        db.execute(
          sql`with u as (insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values (${racer.id}, 'Racer', ${racer.email}, true, now(), now()) on conflict do nothing) insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values ('m-racer', 'b', ${racer.id}, 'owner', now(), now())`,
        ),
      ).then(() => open(workspaceId, run));
    expect(await problem(acceptInvite(db, { token: invite.token, person: racer }, joinedElsewhere, NOW))).toBe('other-workspace');
    expect(await membersOf('a')).not.toContainEqual(expect.objectContaining({ user_id: racer.id }));
  });

  it('gives a person only their own workspaces, and the functions only to madison_tenant', async () => {
    expect((await db.execute(sql`select workspace_id, role from madison_memberships_of('user-new')`)).rows).toEqual([
      { workspace_id: 'a', role: 'member' },
    ]);
    expect((await db.execute(sql`select workspace_id from madison_memberships_of('nobody')`)).rows).toEqual([]);
    await asOwner(async () => {
      await client.exec('create role madison_outsider');
      await client.query('set role madison_outsider');
      await expect(client.query(`select * from madison_memberships_of('user-a')`)).rejects.toThrow(/permission denied/);
      await expect(client.query(`select * from madison_invite_by_token('x')`)).rejects.toThrow(/permission denied/);
    });
  });

  it('lets an owner cancel an invite, and no member', async () => {
    const { invite } = await open('a', (a) =>
      createInvite(a, { workspaceId: 'a', inviterId: 'user-a', email: 'later@a.example', level: 'chat' }, NOW),
    );
    const cancel = (actorId: string) => open('a', (a) => cancelInvite(a, { workspaceId: 'a', actorId, inviteId: invite.id }, NOW));
    expect(await problem(cancel('user-new'))).toBe('not-owner');
    expect(await problem(cancel('user-a'))).toBe('no problem');
    expect(await problem(cancel('user-a'))).toBe('not-found');
  });

  it('keeps the last owner, and lets an owner remove a member', async () => {
    expect(await problem(open('a', (a) => removeMember(a, { workspaceId: 'a', actorId: 'user-a', userId: 'user-a' })))).toBe('last-owner');
    expect(await problem(open('a', (a) => removeMember(a, { workspaceId: 'a', actorId: 'user-new', userId: 'user-a' })))).toBe('not-owner');
    await open('a', (a) => removeMember(a, { workspaceId: 'a', actorId: 'user-a', userId: 'user-new' }));
    expect(await membersOf('a')).toEqual([{ user_id: 'user-a', role: 'owner' }]);
  });

  describe('access levels', () => {
    const set = (actorId: string, userId: string, level: 'view' | 'chat' | 'approve', inside = 'a', workspaceId = inside) =>
      problem(open(inside, (one) => setLevel(one, { workspaceId, actorId, userId, level }, NOW)));
    const rights = (userId: string, inside = 'a', workspaceId = inside) =>
      open(inside, async (one) => ({
        chat: await memberHasRight(one, workspaceId, { userId }, 'chat'),
        approve: await memberHasRight(one, workspaceId, { userId }, 'approve'),
      }));

    it('gives the person who joins the level of their invite, and no second owner', async () => {
      const lee = person('user-lee', 'lee@a.example');
      await asOwner(() =>
        db.execute(
          sql`insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values (${lee.id}, 'Lee', ${lee.email}, true, now(), now())`,
        ),
      );
      for (const [level, role] of [
        ['view', 'viewer'],
        ['chat', 'member'],
        ['approve', 'approver'],
      ] as const) {
        const { invite, token } = await open('a', (a) =>
          createInvite(a, { workspaceId: 'a', inviterId: 'user-a', email: lee.email, level }, NOW),
        );
        expect(invite.role).toBe(role);
        expect(await acceptInvite(db, { token, person: lee }, open, NOW)).toEqual({ workspaceId: 'a' });
        expect(await membersOf('a')).toContainEqual({ user_id: lee.id, role });
        await open('a', (a) => removeMember(a, { workspaceId: 'a', actorId: 'user-a', userId: lee.id }));
      }
      // An invite with the role of an owner, which only a hand in the database can make, makes a person who may chat.
      const { invite, token } = await open('a', (a) =>
        createInvite(a, { workspaceId: 'a', inviterId: 'user-a', email: lee.email, level: 'view' }, NOW),
      );
      await asOwner(() => db.execute(sql`update madison_invites set role = 'owner' where id = ${invite.id}`));
      await acceptInvite(db, { token, person: lee }, open, NOW);
      expect(await membersOf('a')).toContainEqual({ user_id: lee.id, role: 'member' });
    });

    it('counts at once, and writes one audit row for each change', async () => {
      const seen = [];
      for (const level of ['view', 'approve', 'approve', 'chat'] as const) {
        expect(await set('user-a', 'user-lee', level)).toBe('no problem');
        seen.push(await rights('user-lee'));
      }
      expect(seen).toEqual([
        { chat: false, approve: false },
        { chat: true, approve: true },
        { chat: true, approve: true },
        { chat: true, approve: false },
      ]);
      expect(await rights('user-a')).toEqual({ chat: true, approve: true });
      const rows = await asOwner(
        async () =>
          (
            await db.execute(
              sql`select actor_user_id, detail from madison_audit where workspace_id = 'a' and action = 'member.role_changed' order by created_at`,
            )
          ).rows,
      );
      // The second `approve` changed nothing.
      expect(rows).toHaveLength(3);
      expect(rows).toContainEqual({ actor_user_id: 'user-a', detail: { userId: 'user-lee', from: 'member', to: 'viewer' } });
    });

    it('is set only by the owner, and never for the owner', async () => {
      await set('user-a', 'user-lee', 'approve');
      expect(await set('user-lee', 'user-lee', 'chat')).toBe('not-owner');
      expect(await set('user-lee', 'user-a', 'view')).toBe('not-owner');
      expect(await set('user-a', 'user-a', 'view')).toBe('owner-level');
      expect(await set('user-a', 'nobody', 'view')).toBe('not-found');
      expect(await rights('user-lee')).toEqual({ chat: true, approve: true });
    });

    it('gives a person of A nothing in B, and lets the owner of A change nobody in B', async () => {
      expect(await rights('user-lee', 'b')).toEqual({ chat: false, approve: false });
      expect(await rights('user-lee', 'b', 'a')).toEqual({ chat: false, approve: false });
      expect(await rights('user-a', 'b')).toEqual({ chat: false, approve: false });
      expect(await set('user-a', 'user-b', 'view', 'b')).toBe('not-owner');
      expect(await set('user-a', 'user-b', 'view', 'a', 'b')).toBe('not-owner');
      expect(await set('user-b', 'user-lee', 'approve', 'b')).toBe('not-found');
      expect(await membersOf('b')).toContainEqual({ user_id: 'user-b', role: 'owner' });
    });

    it('refuses a role that the app does not know', async () => {
      await expect(asOwner(() => client.query(`update madison_members set role = 'boss' where user_id = 'user-lee'`))).rejects.toThrow(
        /role_check/,
      );
      await open('a', (a) => removeMember(a, { workspaceId: 'a', actorId: 'user-a', userId: 'user-lee' }));
    });
  });

  it('refuses an invite to a member, a bad address, and more than 20 people', async () => {
    expect(
      await problem(
        open('a', (a) => createInvite(a, { workspaceId: 'a', inviterId: 'user-a', email: 'OWNER@a.example', level: 'chat' }, NOW)),
      ),
    ).toBe('already-member');
    expect(
      await problem(
        open('a', (a) => createInvite(a, { workspaceId: 'a', inviterId: 'user-a', email: 'not an address', level: 'chat' }, NOW)),
      ),
    ).toBe('bad-email');
    const before = await open('a', (a) => listPeople(a, 'a', 'user-a', NOW));
    const room = 20 - before.members.length - before.invites.length;
    for (let n = 0; n < room; n++)
      await open('a', (a) => createInvite(a, { workspaceId: 'a', inviterId: 'user-a', email: `p${n}@a.example`, level: 'chat' }, NOW));
    expect(
      await problem(
        open('a', (a) => createInvite(a, { workspaceId: 'a', inviterId: 'user-a', email: 'one-more@a.example', level: 'chat' }, NOW)),
      ),
    ).toBe('too-many');
    // A new link to the same address replaces the old one: it does not count twice.
    await open('a', (a) => createInvite(a, { workspaceId: 'a', inviterId: 'user-a', email: 'p0@a.example', level: 'chat' }, NOW));
  });

  it('makes at most 50 invites in 24 hours, the replaced ones too', async () => {
    const at = (hours: number) => new Date(NOW.getTime() + (100 + hours) * 3_600_000);
    const invite = (hours: number) =>
      open('b', (b) => createInvite(b, { workspaceId: 'b', inviterId: 'user-b', email: 'same@b.example', level: 'chat' }, at(hours)));
    for (let n = 0; n < 50; n++) await invite(0);
    expect(await problem(invite(23))).toBe('too-many-today');
    // The one that is open still works: nothing was changed.
    const { invites } = await open('b', (b) => listPeople(b, 'b', 'user-b', at(23)));
    expect(invites.filter((one) => one.email === 'same@b.example')).toHaveLength(1);
    expect(await problem(invite(25))).toBe('no problem');
  });
});
