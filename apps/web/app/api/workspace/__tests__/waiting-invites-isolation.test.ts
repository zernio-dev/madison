import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MADISON_ROLES, tenantStatements } from '@madison/core/db/roles';
import { madisonSecrets } from '@madison/core/db/schema/madison-secrets';
import { readCaps } from '@madison/core/limits/policy';
import { admitCloudPerson } from '@madison/core/madison/cloud/sign-up';
import { acceptInviteById, createInvite, type MembersDb, type MembersProblem, type Replaced } from '@madison/core/madison/members/members';
import { removeUnusedWorkspace, usesOf } from '@madison/core/madison/members/unused-workspace';
import { inviteOfLink, waitingInvites } from '@madison/core/madison/members/waiting-invites';
import { putSecret } from '@madison/core/madison/repositories/secrets.repository';
import type { MadisonQueries } from '@madison/core/madison/types';

// The invites that wait for a person who logs in without the link, and the swap of an own workspace that nobody used, on the
// real migrations, by a login that row-level security holds: the web app's.

const MIGRATIONS = fileURLToPath(new URL('../../../../../../packages/core/drizzle', import.meta.url));
const client = new PGlite();
const db = drizzle(client, { casing: 'snake_case' });

/** As the tables' owner (the migration's login), whom the policies do not hold. */
async function asOwner<T>(run: () => Promise<T>): Promise<T> {
  await client.query('reset role');
  try {
    return await run();
  } finally {
    await client.query('set role madison_web');
  }
}
const ownerRows = (query: ReturnType<typeof sql>) => asOwner(async () => (await db.execute(query)).rows);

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

const PAM = { id: 'user-pam', email: 'pam@example.org', emailVerified: true };
const invite = (email = PAM.email, workspaceId = 'team', inviterId = 'user-owner', now?: Date) =>
  open(workspaceId, (tx) => createInvite(tx, { workspaceId, inviterId, email, level: 'chat' }, now)).then(({ invite: made }) => made.id);
/** The join of the offer: `replace` as the page sends it after the confirm. */
const logins: string[] = [];
const replaced = (workspaceId: string, brainIsEmpty = async () => true): Replaced => ({
  workspaceId,
  remove: (tx, now) => removeUnusedWorkspace(tx, { workspaceId, userId: PAM.id, brainIsEmpty, takeLogin }, now),
});
/** What the step sees of the Zernio login before the rows go: the caller ends it at Zernio with that. */
const takeLogin = async (tx: MadisonQueries) => {
  const rows = await tx.select({ sealed: madisonSecrets.sealed }).from(madisonSecrets).where(eq(madisonSecrets.name, 'zernio-login'));
  logins.push(...rows.map(({ sealed }) => sealed));
};
const OWN = replaced('own');
const join = (inviteId: string, own: string | null = null, brainIsEmpty?: () => Promise<boolean>) =>
  problem(acceptInviteById(db, { inviteId, person: PAM, replace: own ? replaced(own, brainIsEmpty) : null }, open));
const workspacesOf = (userId: string) =>
  ownerRows(sql`select workspace_id, role from madison_members where user_id = ${userId} order by workspace_id`);

const person = (id: string, email: string, verified = true) =>
  db.execute(
    sql`insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values (${id}, ${`Name of ${id}`}, ${email}, ${verified}, now(), now())`,
  );
const workspace = async (id: string, ownerId: string) => {
  await db.execute(
    sql`insert into madison_workspaces (id, name, slug, created_at, updated_at) values (${id}, ${`Workspace ${id}`}, ${id}, now(), now())`,
  );
  await db.execute(
    sql`insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values (${`m-${id}`}, ${id}, ${ownerId}, 'owner', now(), now())`,
  );
};

beforeAll(async () => {
  await client.exec(
    'create role madison_tenant nologin; create role madison_web; create role madison_scheduler; create role madison_staff;',
  );
  await migrate(db, { migrationsFolder: MIGRATIONS });
  await client.exec(
    'grant select, insert, update, delete on all tables in schema public to madison_web, madison_scheduler; grant usage on all sequences in schema public to madison_web;',
  );
  for (const statement of tenantStatements(MADISON_ROLES)) await client.exec(statement);
}, 60_000);

/** Each test: `team` with its owner, and Pam with the free workspace `own` that her sign-up made. */
beforeEach(async () => {
  await client.query('reset role');
  await db.execute(sql`delete from madison_signups`);
  await db.execute(sql`delete from madison_workspaces`);
  await db.execute(sql`delete from madison_auth_users`);
  for (const table of ['madison_secrets', 'madison_chat_sessions', 'madison_state', 'madison_usage', 'madison_audit', 'madison_own_rules'])
    await client.exec(`delete from ${table}`);
  await client.exec('delete from madison_workspace_settings');
  await person('user-owner', 'owner@example.org');
  await person(PAM.id, PAM.email);
  await workspace('team', 'user-owner');
  await workspace('own', PAM.id);
  await db.execute(
    sql`insert into madison_signups (google_subject, user_id, email, free_workspace_id, workspace_at, created_at, updated_at) values ('g-pam', ${PAM.id}, ${PAM.email}, 'own', now(), now(), now())`,
  );
  await client.query('set role madison_web');
});

describe('the invites that wait for a person', () => {
  it("gives the open invites of the person's own address, with the company and who invited them, and nothing else", async () => {
    const id = await invite();
    await invite('someone-else@example.org');
    expect(await waitingInvites(db, PAM.id)).toEqual([
      { id, workspaceName: 'Workspace team', inviterName: 'Name of user-owner', inviterEmail: 'owner@example.org', role: 'member' },
    ]);
    // The name that the company's settings give, when there is one.
    await asOwner(() =>
      db.execute(
        sql`insert into madison_workspace_settings (workspace_id, settings, created_at, updated_at) values ('team', '{"workspace":{"name":"Example Shop"}}', now(), now())`,
      ),
    );
    expect((await waitingInvites(db, PAM.id)).map((one) => one.workspaceName)).toEqual(['Example Shop']);
    expect(await waitingInvites(db, 'user-owner')).toEqual([]);
    expect(await waitingInvites(db, 'nobody')).toEqual([]);
    // An address is no user id: nobody can ask whether another address has an invite.
    expect(await waitingInvites(db, 'someone-else@example.org')).toEqual([]);
  });

  it('gives none to a person without the mark, and no invite that is canceled, expired, or of a workspace that goes', async () => {
    const id = await invite();
    await asOwner(() => db.execute(sql`update madison_auth_users set email_verified = false where id = ${PAM.id}`));
    expect(await waitingInvites(db, PAM.id)).toEqual([]);
    await asOwner(() => db.execute(sql`update madison_auth_users set email_verified = true where id = ${PAM.id}`));
    expect(await waitingInvites(db, PAM.id)).toHaveLength(1);
    for (const change of [
      sql`update madison_invites set status = 'canceled' where id = ${id}`,
      sql`update madison_invites set status = 'pending', expires_at = (now() at time zone 'utc') - interval '1 minute' where id = ${id}`,
      sql`update madison_invites set expires_at = (now() at time zone 'utc') + interval '1 day' where id = ${id}`,
      sql`update madison_workspaces set status = 'deleting' where id = 'team'`,
    ]) {
      await asOwner(() => db.execute(change));
      const open = JSON.stringify(change).includes("+ interval '1 day'");
      expect(await waitingInvites(db, PAM.id)).toHaveLength(open ? 1 : 0);
    }
  });

  it('needs the link when the person or the inviter has no mark', async () => {
    const id = await invite();
    const unverify = (userId: string, value = false) =>
      asOwner(() => db.execute(sql`update madison_auth_users set email_verified = ${value} where id = ${userId}`));
    const offered = { id, workspaceName: 'Workspace team', inviterName: 'Name of user-owner', role: 'member' };
    const ofLink = (person: { id: string; email: string } = PAM) =>
      inviteOfLink(db, { inviteId: id, person }, (workspaceId, run) => open(workspaceId, (tx) => run(tx)));
    expect(await ofLink()).toEqual({ ...offered, inviterEmail: 'owner@example.org' });
    await unverify('user-owner');
    expect(await waitingInvites(db, PAM.id)).toEqual([]);
    expect(await ofLink()).toEqual({ ...offered, inviterEmail: null });
    await unverify('user-owner', true);
    await unverify(PAM.id);
    expect(await waitingInvites(db, PAM.id)).toEqual([]);
    expect(await ofLink()).toEqual({ ...offered, inviterEmail: 'owner@example.org' });
    // The link is for the invited address, and not for a member.
    expect(await ofLink({ id: PAM.id, email: 'other@example.org' })).toBeNull();
    expect(await ofLink({ id: 'user-owner', email: PAM.email })).toBeNull();

    // The id alone lets no such person in: the link does, with the invited address.
    const unverified = { ...PAM, emailVerified: false };
    const own = replaced('own');
    expect(await problem(acceptInviteById(db, { inviteId: id, person: unverified, replace: own }, open))).toBe('unverified');
    expect(
      await problem(
        acceptInviteById(db, { inviteId: id, person: { ...unverified, email: 'other@example.org' }, replace: own, link: true }, open),
      ),
    ).toBe('other-email');
    expect(await problem(acceptInviteById(db, { inviteId: id, person: unverified, replace: own, link: true }, open))).toBe('no problem');
    expect(await ofLink()).toBeNull();
  });

  it("is for the web app's login alone", async () => {
    for (const role of ['madison_scheduler', 'madison_staff']) {
      await client.query(`reset role; `);
      await client.query(`set role ${role}`);
      await expect(client.query(`select * from madison_invites_of_person('${PAM.id}')`), role).rejects.toThrow(/permission denied/);
    }
    await client.query('reset role');
    await client.query('set role madison_web');
  });
});

describe('a person with a workspace of their own joins another', () => {
  it('swaps one that nobody used, only when they agreed', async () => {
    const id = await invite();
    expect(await join(id)).toBe('other-workspace');
    expect(await join(id, 'team')).toBe('other-workspace');
    expect(await join(id, 'own')).toBe('no problem');
    expect(await workspacesOf(PAM.id)).toEqual([{ workspace_id: 'team', role: 'member' }]);
    // The emptied row stays, so that its id is never given again, and the audit says who removed it.
    expect(await ownerRows(sql`select name, status from madison_workspaces where id = 'own'`)).toEqual([
      { name: 'own', status: 'deleting' },
    ]);
    expect(
      await ownerRows(sql`select action, actor_user_id, detail->>'unused' as unused from madison_audit where workspace_id = 'own'`),
    ).toEqual([{ action: 'workspace.deleted', actor_user_id: PAM.id, unused: 'true' }]);
    expect(await join(id, 'own')).toBe('used');
  });

  const signs: [string, string, ReturnType<typeof sql>][] = [
    [
      'a key',
      'key',
      sql`insert into madison_secrets (workspace_id, name, sealed, last4, created_at, updated_at) values ('own', 'zernio', 'x', 'abcd', now(), now())`,
    ],
    [
      'an ad account',
      'accounts',
      sql`insert into madison_workspace_settings (workspace_id, settings, created_at, updated_at) values ('own', '{"accounts":[{"customerId":"1"}]}', now(), now())`,
    ],
    [
      'an ad account in a shape that this code does not know',
      'accounts',
      sql`insert into madison_workspace_settings (workspace_id, settings, created_at, updated_at) values ('own', '{"accounts":{"a":1}}', now(), now())`,
    ],
    [
      'a rule',
      'rules',
      sql`insert into madison_own_rules (workspace_id, customer_id, rule_checks, created_at, updated_at) values ('own', '1', '{}', now(), now())`,
    ],
    [
      'a turn of a chat',
      'chat',
      sql`insert into madison_usage (workspace_id, day, turns, created_at, updated_at) values ('own', current_date, 1, now(), now())`,
    ],
    [
      'the state of an ad account',
      'data',
      sql`insert into madison_state (workspace_id, customer_id, created_at, updated_at) values ('own', '1234567890', now(), now())`,
    ],
    [
      'another member',
      'people',
      sql`insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values ('m-2', 'own', 'user-owner', 'member', now(), now())`,
    ],
    [
      'an open invite',
      'people',
      sql`insert into madison_invites (id, workspace_id, email, role, status, expires_at, inviter_id, created_at, updated_at) values ('i', 'own', 'x@example.org', 'member', 'pending', now() + interval '1 day', ${PAM.id}, now(), now())`,
    ],
  ];
  it.each(signs)('changes nothing when it holds %s', async (_what, use, insert) => {
    const id = await invite();
    await asOwner(() => db.execute(insert));
    expect([...(await open('own', (tx) => usesOf(tx as never, 'own')))]).toEqual([use]);
    expect(await join(id, 'own')).toBe('own-used');
    expect(await workspacesOf(PAM.id)).toEqual([{ workspace_id: 'own', role: 'owner' }]);
    expect(await ownerRows(sql`select status from madison_workspaces where id = 'own'`)).toEqual([{ status: 'active' }]);
    expect(await ownerRows(sql`select status from madison_invites where id = ${id}`)).toEqual([{ status: 'pending' }]);
    expect(await ownerRows(sql`select free_workspace_id from madison_signups`)).toEqual([{ free_workspace_id: 'own' }]);
  });

  it('takes a workspace that only the login with Zernio connected, with its login', async () => {
    const id = await invite();
    const insert = (name: string) =>
      asOwner(() =>
        db.execute(
          sql`insert into madison_secrets (workspace_id, name, sealed, last4, created_at, updated_at) values ('own', ${name}, ${`sealed-${name}`}, '', now(), now())`,
        ),
      );
    await insert('zernio-login');
    logins.length = 0;
    expect([...(await open('own', (tx) => usesOf(tx as never, 'own')))]).toEqual([]);
    // A key beside it is somebody's work.
    await insert('zernio-api-key');
    expect([...(await open('own', (tx) => usesOf(tx as never, 'own')))]).toEqual(['key']);
    expect(await join(id, 'own')).toBe('own-used');
    expect(await ownerRows(sql`select name from madison_secrets where workspace_id = 'own' order by name`)).toEqual([
      { name: 'zernio-api-key' },
      { name: 'zernio-login' },
    ]);
    await asOwner(() => db.execute(sql`delete from madison_secrets where name = 'zernio-api-key'`));
    expect(await join(id, 'own')).toBe('no problem');
    expect(logins).toEqual(['sealed-zernio-login']);
    expect(await ownerRows(sql`select name from madison_secrets where workspace_id = 'own'`)).toEqual([]);
    expect(await workspacesOf(PAM.id)).toEqual([{ workspace_id: 'team', role: 'member' }]);
  });

  it('changes nothing when the brain has a file, or cannot be read, at the last step', async () => {
    const id = await invite();
    expect(await join(id, 'own', async () => false)).toBe('own-used');
    expect(await join(id, 'own', () => Promise.reject(new Error('R2 is away')))).toBe('R2 is away');
    expect(await workspacesOf(PAM.id)).toEqual([{ workspace_id: 'own', role: 'owner' }]);
    expect(await ownerRows(sql`select status from madison_workspaces where id = 'own'`)).toEqual([{ status: 'active' }]);
  });

  it('gives a new free workspace from the next day only: an account takes one place a day of the sign-ups', async () => {
    const id = await invite();
    expect(await join(id, 'own')).toBe('no problem');
    await asOwner(() => db.execute(sql`delete from madison_members where user_id = ${PAM.id}`));
    const pam = { userId: PAM.id, googleSubject: 'g-pam', email: PAM.email, name: 'Pam' };
    const admit = (now: Date) =>
      admitCloudPerson(db as never, pam, { caps: readCaps({}), killSwitchOn: async () => false, declinedInvites: true, now });
    expect(await admit(new Date())).toEqual({ kind: 'used', why: 'tomorrow' });
    const tomorrow = new Date(Date.now() + 86_400_000);
    // The old one must be gone: a person who was only taken out of it gets no second one.
    await asOwner(() => db.execute(sql`update madison_workspaces set status = 'active' where id = 'own'`));
    expect(await admit(tomorrow)).toEqual({ kind: 'used', why: 'still-there' });
    await asOwner(() => db.execute(sql`update madison_workspaces set status = 'deleting' where id = 'own'`));
    expect(await admit(tomorrow)).toMatchObject({ kind: 'created' });
  });

  it('refuses the swap after a key, and a key after the swap (at the same moment: apps/scheduler/src/workspace-swap.test.ts)', async () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    try {
      const save = (workspaceId: string) =>
        open(workspaceId, (tx) =>
          putSecret(tx as never, { workspaceId, name: 'zernio-api-key', sealed: 'x', last4: 'abcd', actorUserId: PAM.id }),
        );
      const id = await invite();
      await save('own');
      expect(await join(id, 'own')).toBe('own-used');
      await asOwner(() => client.exec('delete from madison_secrets'));
      expect(await join(id, 'own')).toBe('no problem');
      await expect(save('own')).rejects.toMatchObject({ status: 409 });
      expect(await ownerRows(sql`select 1 from madison_secrets`)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('does not let a workspace that a failed delete left behind keep the person out', async () => {
    const id = await invite();
    await asOwner(() => db.execute(sql`update madison_workspaces set status = 'deleting' where id = 'own'`));
    expect(await join(id)).toBe('no problem');
  });

  it('does not count the place in the set-up, a typed name, a canceled invite or the limits of staff as use', async () => {
    await asOwner(async () => {
      for (const row of [
        sql`insert into madison_state (workspace_id, customer_id, created_at, updated_at) values ('own', 'install:setup-story', now(), now())`,
        sql`insert into madison_workspace_settings (workspace_id, settings, created_at, updated_at) values ('own', '{"workspace":{"name":"Pam"},"accounts":[]}', now(), now())`,
        sql`insert into madison_invites (id, workspace_id, email, role, status, expires_at, inviter_id, created_at, updated_at) values ('i', 'own', 'x@example.org', 'member', 'canceled', now() + interval '1 day', ${PAM.id}, now(), now())`,
      ])
        await db.execute(row);
    });
    expect(await join(await invite(), 'own')).toBe('no problem');
    expect(await ownerRows(sql`select 1 from madison_workspace_settings where workspace_id = 'own'`)).toEqual([]);
  });

  it('never removes a workspace that the sign-up did not make for this person, or one that staff stopped', async () => {
    const id = await invite();
    for (const change of [
      sql`update madison_signups set free_workspace_id = null`,
      sql`update madison_signups set free_workspace_id = 'own', user_id = 'user-owner'`,
    ]) {
      await asOwner(() => db.execute(change));
      expect(await join(id, 'own')).toBe('own-used');
    }
    await asOwner(() => db.execute(sql`update madison_signups set user_id = ${PAM.id}`));
    await asOwner(() => db.execute(sql`update madison_workspaces set status = 'suspended' where id = 'own'`));
    expect(await join(id, 'own')).toBe('own-used');
    expect(await workspacesOf(PAM.id)).toEqual([{ workspace_id: 'own', role: 'owner' }]);
  });

  it('keeps the own workspace when the join itself fails, and never lets a mere member replace one', async () => {
    const id = await invite();
    const now = new Date(Date.now() + 30 * 86_400_000);
    expect(await problem(acceptInviteById(db, { inviteId: id, person: PAM, replace: OWN }, open, now))).toBe('expired');
    // The very last step fails, after the own workspace went: the transaction takes it all back.
    const failing = <T>(workspaceId: string, run: (tx: MembersDb) => Promise<T>) =>
      open(workspaceId, async (tx) => {
        await run(tx);
        throw new Error('the connection broke');
      });
    expect(await problem(acceptInviteById(db, { inviteId: id, person: PAM, replace: OWN }, failing as typeof open))).toBe(
      'the connection broke',
    );
    expect(await workspacesOf(PAM.id)).toEqual([{ workspace_id: 'own', role: 'owner' }]);
    await asOwner(() => db.execute(sql`update madison_members set role = 'member' where id = 'm-own'`));
    expect(await join(id, 'own')).toBe('other-workspace');
  });

  it("lets nobody join with another person's invite, though they know its id", async () => {
    const id = await invite('someone-else@example.org');
    expect(await join(id, 'own')).toBe('other-email');
    expect(await workspacesOf(PAM.id)).toEqual([{ workspace_id: 'own', role: 'owner' }]);
  });
});
