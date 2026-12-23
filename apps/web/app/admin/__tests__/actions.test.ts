import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Database } from '@madison/core/db';
import { madisonAudit, madisonWorkspaces } from '@madison/core/db';
import { PgLimitsRepository } from '@madison/core/limits/pg';

import { createTestDatabase } from '@/libs/auth/__tests__/sign-in-harness';

let db: Database;
const gate = vi.hoisted(() => ({ staff: true }));

// The repository runs each change in `withWorkspace`; here that is the test database.
vi.mock('@madison/core/db/client', async (original) => ({
  ...(await original<object>()),
  withWorkspace: (_workspaceId: string, run: (db: Database) => Promise<unknown>) => run(db),
}));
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

const { clearFlagAction, resumeAction, setCapsAction, suspendAction } = await import('../actions');

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

/** Where the action sent the browser. */
async function landing(action: (data: FormData) => Promise<void>, values: Record<string, string>): Promise<URLSearchParams> {
  const error = await action(form(values)).then(
    () => null,
    (caught: Error & { to?: string }) => caught,
  );
  if (!error?.to) throw error ?? new Error('no redirect');
  return new URL(error.to, 'https://x').searchParams;
}

const auditCount = async () => (await db.select().from(madisonAudit)).length;

beforeAll(async () => {
  db = await createTestDatabase();
  await db.insert(madisonWorkspaces).values({ id: 'acme', name: 'Acme', slug: 'acme' });
}, 30_000);

beforeEach(() => {
  gate.staff = true;
});

describe('the admin page actions', () => {
  it('check staff before anything, and change nothing for anyone else', async () => {
    gate.staff = false;
    await expect(suspendAction(form({ workspaceId: 'acme', reason: 'x' }))).rejects.toThrow('NEXT_NOT_FOUND');
    await expect(setCapsAction(form({ workspaceId: 'acme', 'cap:turnsPerHour': '999' }))).rejects.toThrow('NEXT_NOT_FOUND');
    expect(await auditCount()).toBe(0);
    expect((await new PgLimitsRepository(db).read('acme'))?.status).toBe('active');
  });

  it('suspend and resume, each with its audit row', async () => {
    expect((await landing(suspendAction, { workspaceId: 'acme', reason: 'abuse' })).toString()).toBe('done=suspended&ws=acme');
    expect((await new PgLimitsRepository(db).read('acme'))?.status).toBe('suspended');
    expect((await landing(resumeAction, { workspaceId: 'acme' })).toString()).toBe('done=resumed&ws=acme');
    expect((await new PgLimitsRepository(db).read('acme'))?.status).toBe('active');
    expect(await auditCount()).toBe(2);
  });

  it('save caps from the form: empty fields keep the install value; a wrong value is shown and changes nothing', async () => {
    await landing(setCapsAction, {
      workspaceId: 'acme',
      'cap:turnsPerHour': ' 120 ',
      'cap:infraUsdPerMonth': '',
      'cap:signUpsPerDay': '1',
    });
    expect((await new PgLimitsRepository(db).read('acme'))?.overrides).toEqual({ turnsPerHour: 120 });
    // The page showed 120; a field left as shown is not sent, an emptied one goes back to the install's.
    await landing(setCapsAction, {
      workspaceId: 'acme',
      'cap:turnsPerHour': '',
      'was:turnsPerHour': '120',
      'cap:jobMinutes': '30',
      'was:jobMinutes': '',
      'cap:emailsPerDay': '5',
      'was:emailsPerDay': '5',
    });
    expect((await new PgLimitsRepository(db).read('acme'))?.overrides).toEqual({ jobMinutes: 30 });
    const before = await auditCount();
    const refused = await landing(setCapsAction, { workspaceId: 'acme', 'cap:turnsPerHour': 'lots' });
    expect(refused.toString()).toBe('error=bad_cap&cap=turnsPerHour');
    expect(await auditCount()).toBe(before);
  });

  it('refuse a workspace id that cannot exist before any query, and say when one does not exist', async () => {
    const before = await auditCount();
    expect((await landing(suspendAction, { workspaceId: "acme' or 1=1 --" })).toString()).toBe('error=no_workspace');
    expect((await landing(clearFlagAction, { workspaceId: 'nobody' })).toString()).toBe('error=no_workspace');
    expect(await auditCount()).toBe(before);
  });
});

describe('the outcome line of the page', () => {
  it('shows only fixed text: codes, a checked workspace id and a known cap name', async () => {
    const { outcomeMessage } = await import('../outcome');
    expect(outcomeMessage({ done: 'suspended', ws: 'acme' })).toEqual({ kind: 'done', text: 'Suspended: acme' });
    expect(outcomeMessage({ error: 'bad_cap', cap: 'turnsPerHour' })).toEqual({
      kind: 'error',
      text: 'A cap must be a number, 0 or more (a whole number for counts). (turnsPerHour)',
    });
    expect(outcomeMessage({ error: 'Your account is locked, call +1 555 0100' })).toBeNull();
    expect(outcomeMessage({ done: 'suspended', ws: 'Call us now' })).toEqual({ kind: 'done', text: 'Suspended' });
    expect(outcomeMessage({ error: 'deleting', cap: 'Call us now' })).toEqual({ kind: 'error', text: 'The workspace is being deleted.' });
    expect(outcomeMessage({ done: 'toString' })).toBeNull();
    expect(outcomeMessage({})).toBeNull();
  });
});
