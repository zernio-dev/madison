import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Database } from '@madison/core/db';
import { MADISON_ROLES, tenantStatements } from '@madison/core/db/roles';
import { loadWorkspaceLimits, stoppedByStaff } from '@madison/core/limits/pg';
import { readCaps } from '@madison/core/limits/policy';

// The stop of the whole service, on the real migrations: the staff page writes it with the staff login, and the app's own logins,
// which row-level security holds, read one yes or no.

const MIGRATIONS = fileURLToPath(new URL('../../../../../packages/core/drizzle', import.meta.url));
const client = new PGlite();
const db = drizzle(client, { casing: 'snake_case' }) as unknown as Database;
const gate = vi.hoisted(() => ({ staff: true }));

vi.mock('@madison/core/limits/pg', async (original) => ({ ...(await original<object>()), getStaffDb: async () => db }));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => db }));
vi.mock('@/libs/auth/cloud-staff', () => ({
  requireCloudStaff: async () => {
    if (!gate.staff) throw new Error('NEXT_NOT_FOUND');
    return { userId: 'staff-1', email: 'ana@example.com', name: 'Ana' };
  },
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: 'x', origin: 'https://x' }) }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { to });
  },
}));

const { startServiceAction, stopServiceAction } = await import('../actions');
const { admitWithoutInvite } = await import('@/libs/auth/cloud-auth');

/** As that login, not only its role: the policy looks at the login (`session_user`) too. PGlite does nothing on a `reset` of it. */
async function as<T>(role: string, run: () => Promise<T>): Promise<T> {
  await client.query(`set session authorization ${role}`);
  try {
    return await run();
  } finally {
    await client.query('set session authorization postgres');
  }
}

/** Where the action sent the browser. It runs as the staff login. */
async function landing(action: (data: FormData) => Promise<void>, values: Record<string, string>): Promise<string> {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  const error = await as('madison_staff', () =>
    action(data).then(
      () => null,
      (caught: Error & { to?: string }) => caught,
    ),
  );
  if (!error?.to) throw error ?? new Error('no redirect');
  return error.to;
}

const rows = async () =>
  (await client.query('select action, actor_user_id, workspace_id, detail from madison_audit order by created_at, id')).rows;
const statusOf = (id: string) =>
  as('madison_web', () =>
    db.transaction(async (tx) => {
      await tx.execute(`select set_config('app.workspace_id', '${id}', true)`);
      return (await loadWorkspaceLimits(tx as unknown as Database, id, readCaps({})))?.status;
    }),
  );

beforeAll(async () => {
  await client.exec(
    'create role madison_tenant nologin; create role madison_web; create role madison_scheduler; create role madison_staff;',
  );
  await migrate(db as never, { migrationsFolder: MIGRATIONS });
  await client.exec(
    'grant select, insert, update, delete on all tables in schema public to madison_web, madison_scheduler, madison_staff;',
  );
  for (const statement of tenantStatements(MADISON_ROLES)) await client.exec(statement);
  for (const [id, status] of [
    ['acme', 'active'],
    ['held', 'suspended'],
  ])
    await client.query(
      `insert into madison_workspaces (id, name, slug, status, created_at, updated_at) values ('${id}', '${id}', '${id}', '${status}', now(), now())`,
    );
}, 60_000);

beforeEach(async () => {
  gate.staff = true;
  await client.exec('delete from madison_audit');
});

describe('the stop of the whole service', () => {
  it('stops every active workspace, and starts it again, each with one audit row', async () => {
    expect(await statusOf('acme')).toBe('active');
    expect(await landing(stopServiceAction, { reason: ' a leak ', confirm: 'STOP' })).toBe('/admin?done=service_stopped');
    expect(await statusOf('acme')).toBe('stopped');
    // Suspended by itself: it says so, and it stays suspended after the start.
    expect(await statusOf('held')).toBe('suspended');
    // Twice: one row.
    await landing(stopServiceAction, { reason: 'again', confirm: 'STOP' });
    expect(await landing(startServiceAction, {})).toBe('/admin?done=service_started');
    expect(await statusOf('acme')).toBe('active');
    expect(await statusOf('held')).toBe('suspended');
    expect(await rows()).toEqual([
      { action: 'limits.service_stopped', actor_user_id: 'staff-1', workspace_id: '_global', detail: { reason: 'a leak' } },
      { action: 'limits.service_started', actor_user_id: 'staff-1', workspace_id: '_global', detail: {} },
    ]);
  });

  it('needs staff, the word STOP and a reason, and changes nothing without them', async () => {
    expect(await landing(stopServiceAction, { reason: 'x', confirm: 'stop' })).toBe('/admin?error=not_confirmed');
    expect(await landing(stopServiceAction, { reason: '  ', confirm: 'STOP' })).toBe('/admin?error=no_reason');
    gate.staff = false;
    await expect(landing(stopServiceAction, { reason: 'x', confirm: 'STOP' })).rejects.toThrow('NEXT_NOT_FOUND');
    await expect(landing(startServiceAction, {})).rejects.toThrow('NEXT_NOT_FOUND');
    expect(await rows()).toEqual([]);
  });

  it('is one yes or no for the held logins, who read no row of it, and for no other login', async () => {
    await landing(stopServiceAction, { reason: 'secret reason', confirm: 'STOP' });
    for (const role of ['madison_web', 'madison_scheduler']) {
      expect(await as(role, () => stoppedByStaff(db))).toBe(true);
      expect((await as(role, () => client.query('select * from madison_audit'))).rows).toEqual([]);
    }
    await client.exec('create role stranger');
    await expect(as('stranger', () => client.query('select madison_service_stopped()'))).rejects.toThrow(/permission denied/);
  });

  it('puts a new person on the waitlist, by the page or by the deploy, and lets them in after it', async () => {
    const eve = { id: 'user-eve', email: 'eve@example.org', name: 'Eve' };
    await client.exec(
      `insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values ('${eve.id}', 'Eve', '${eve.email}', true, now(), now());
       insert into madison_auth_accounts (id, account_id, provider_id, user_id, created_at, updated_at) values ('acc-eve', 'g-eve', 'google', '${eve.id}', now(), now())`,
    );
    const waits = { kind: 'waitlist', reason: 'killSwitch' };
    await landing(stopServiceAction, { reason: 'x', confirm: 'STOP' });
    expect(await admitWithoutInvite(eve, readCaps({}))).toMatchObject(waits);
    await landing(startServiceAction, {});
    vi.stubEnv('MADISON_SERVICE_STOPPED', '1');
    expect(await admitWithoutInvite(eve, readCaps({}))).toMatchObject(waits);
    vi.unstubAllEnvs();
    expect(await admitWithoutInvite(eve, readCaps({}))).toMatchObject({ kind: 'created' });
  });

  it("does not move for a workspace's own rows, nor for the kill switch", async () => {
    await client.exec(
      `insert into madison_audit (id, action, workspace_id, created_at, updated_at) values
        ('${'a'.repeat(24)}', 'limits.service_stopped', 'acme', now(), now()), ('${'b'.repeat(24)}', 'limits.kill_switch_on', '_global', now(), now())`,
    );
    expect(await statusOf('acme')).toBe('active');
  });
});
