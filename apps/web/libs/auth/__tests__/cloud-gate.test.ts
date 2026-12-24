import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceDeletedError } from '@madison/core/db/workspace-deleted';

const h = vi.hoisted(() => ({
  waits: vi.fn(),
  getSession: vi.fn(),
  isMemberOf: vi.fn(),
  unfinishedDeleteOf: vi.fn(),
  takeAccountChanges: vi.fn(),
  getDb: vi.fn(),
  appDb: { app: true },
  opened: [] as string[],
  headers: {} as Record<string, string>,
}));
vi.mock('@/libs/setup/setup-gate', async (original) => ({
  ...(await original<typeof import('@/libs/setup/setup-gate')>()),
  waitsForSetup: h.waits,
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers(h.headers) }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('@madison/core/db', () => ({ getDb: h.getDb, liveDatabase: () => ({}) }));
vi.mock('@madison/core/madison/cloud/sign-up', () => ({ isMemberOf: h.isMemberOf, unfinishedDeleteOf: h.unfinishedDeleteOf }));
// The membership database (`cloudMembershipDb`): the app's own login, which reads the memberships through madison_memberships_of.
vi.mock('@madison/core/limits/pg', () => ({ getStaffDb: vi.fn(), PgSpendLedger: class {} }));
vi.mock('@madison/core/madison/workspaces', () => ({
  withMadisonRequest: async (workspaceId: string, run: () => Promise<unknown>, _settings?: unknown, userId?: string) => {
    h.opened.push(`${workspaceId} by ${userId}`);
    return run();
  },
}));
vi.mock('@/libs/setup/take-account-changes', () => ({ takeAccountChanges: h.takeAccountChanges }));
vi.mock('../config', () => ({ isLocalAuth: () => false, readAuthConfig: () => ({ mode: 'cloud' }) }));
vi.mock('../cloud-auth', async (original) => ({
  ...(await original<typeof import('../cloud-auth')>()),
  createCloudAuth: () => ({ api: { getSession: h.getSession } }),
}));

import {
  personOfRequest,
  requireDeleteCaller,
  requireStaff,
  requireStaffApi,
  staffWorkspaceId,
  unfinishedDeleteOfRequest,
  withStaffWorkspace,
  workspaceOfRequest,
} from '../index';

const ANA = { id: 'u1', name: 'Ana', image: null, email: 'ana@example.org', emailVerified: true };
const signedIn = (user: Record<string, unknown> = {}, activeOrganizationId: string | null = 'w1') => ({
  user: { ...ANA, ...user },
  session: { id: 's1', activeOrganizationId, createdAt: new Date() },
});

beforeEach(() => {
  h.opened = [];
  h.headers = {};
  h.getSession.mockReset();
  h.isMemberOf.mockReset().mockResolvedValue(true);
  h.unfinishedDeleteOf.mockReset().mockResolvedValue(null);
  h.takeAccountChanges.mockReset();
  h.waits.mockReset().mockResolvedValue(false);
  h.getDb.mockReset().mockReturnValue(h.appDb);
});

describe('the gate of a hosted Madison (MADISON_MODE=cloud)', () => {
  it("hands back a member, in the workspace of the session, and reads no install's account changes", async () => {
    h.getSession.mockResolvedValue(signedIn());
    const caller = await requireStaffApi();
    expect(caller).toEqual({ userId: 'u1', email: 'ana@example.org', name: 'Ana', image: null, workspaceId: 'w1' });
    expect(staffWorkspaceId(caller)).toBe('w1');
    // Asked through the app's own login (the memberships through madison_memberships_of), never the staff login.
    expect(h.isMemberOf).toHaveBeenCalledWith(h.appDb, 'u1', 'w1');
    expect(h.getDb).toHaveBeenCalledTimes(1);
    expect(h.takeAccountChanges).not.toHaveBeenCalled();
  });

  it('sends a person who has no workspace yet from every page to the offer, and gives them no route', async () => {
    h.getSession.mockResolvedValue(signedIn({}, null));
    await expect(requireStaff()).rejects.toThrow(/^redirect \/join$/);
    // With the page that they asked for, as the gate wrote it (proxy.ts), for after the choice.
    h.headers = { 'x-madison-page': '/settings?tab=x' };
    await expect(requireStaff()).rejects.toThrow(/^redirect \/join\?next=%2Fsettings%3Ftab%3Dx$/);
    h.headers = { 'x-madison-page': '//other.site' };
    await expect(requireStaff()).rejects.toThrow(/^redirect \/join$/);
    h.headers = {};
    await expect(requireStaffApi()).rejects.toMatchObject({ status: 403 });
    expect(await workspaceOfRequest()).toBeNull();
    const ana = { id: 'u1', email: 'ana@example.org', name: 'Ana', emailVerified: true, sessionWorkspace: null };
    expect(await personOfRequest()).toEqual({ ...ana, recent: true });
    const old = signedIn({}, null);
    h.getSession.mockResolvedValue({ ...old, session: { ...old.session, createdAt: new Date(Date.now() - 25 * 3_600_000) } });
    expect(await personOfRequest()).toEqual({ ...ana, recent: false });
    // A person who came with Zernio is one too. The offer gets the mark as it is.
    h.getSession.mockResolvedValue(signedIn({ emailVerified: false }, null));
    expect(await personOfRequest()).toEqual({ ...ana, emailVerified: false, recent: true });
    // An address that may not log in is nobody here.
    h.getSession.mockResolvedValue(signedIn({ email: 'pat@mailinator.com' }, null));
    expect(await personOfRequest()).toBeNull();
    await expect(requireStaff()).rejects.toThrow('redirect /?error=no_workspace');
  });

  it('opens the workspace for a member who came with Zernio', async () => {
    h.getSession.mockResolvedValue(signedIn({ emailVerified: false }));
    expect(await requireStaffApi()).toMatchObject({ workspaceId: 'w1' });
  });

  it('answers 401 with no session', async () => {
    h.getSession.mockResolvedValue(null);
    await expect(requireStaffApi()).rejects.toMatchObject({ status: 401, message: 'Log in first' });
  });

  it('answers 403 to a person who is no longer a member, to a session with no workspace, and to a refused address', async () => {
    h.isMemberOf.mockResolvedValue(false);
    h.getSession.mockResolvedValue(signedIn());
    await expect(requireStaffApi()).rejects.toMatchObject({ status: 403 });
    h.isMemberOf.mockResolvedValue(true);
    h.getSession.mockResolvedValue(signedIn({}, null));
    await expect(requireStaffApi()).rejects.toMatchObject({ status: 403 });
    h.getSession.mockResolvedValue(signedIn({ email: 'pat@mailinator.com' }));
    await expect(requireStaffApi()).rejects.toMatchObject({ status: 403 });
  });

  it('lets nobody in when the membership database cannot be reached, and logs why', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.getDb.mockImplementation(() => {
      throw new Error('DATABASE_URL is not set');
    });
    h.getSession.mockResolvedValue(signedIn());
    // Not a 403: "you are not a member any more" is not true, and the page then stops for good.
    await expect(requireStaffApi()).rejects.toMatchObject({ status: 503 });
    await expect(requireStaff()).rejects.toMatchObject({ status: 503 });
    expect(h.isMemberOf).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('[auth] the membership check failed:', expect.stringContaining('DATABASE_URL is not set'));
    log.mockRestore();
  });

  it('lets nobody in while the workspace is being deleted, as after the delete, and writes no error', async () => {
    const logs = [vi.spyOn(console, 'error'), vi.spyOn(console, 'info')].map((log) => log.mockImplementation(() => {}));
    // drizzle wraps the refusal of the workspace in the error of its query.
    h.isMemberOf.mockRejectedValue(new Error('Failed query: select', { cause: new WorkspaceDeletedError() }));
    h.getSession.mockResolvedValue(signedIn());
    await expect(requireStaffApi()).rejects.toMatchObject({ status: 403 });
    await expect(requireStaff()).rejects.toThrow('redirect /?error=no_workspace');
    expect(logs.map((log) => log.mock.calls.length)).toEqual([0, 2]);
    // Any other failure of the same query is no answer about the member.
    h.isMemberOf.mockRejectedValue(new Error('Failed query: select', { cause: new Error('the server closed the connection') }));
    await expect(requireStaffApi()).rejects.toMatchObject({ status: 503 });
    for (const log of logs) log.mockRestore();
  });

  it('sends a page visitor who is not a member back to the landing page', async () => {
    h.isMemberOf.mockResolvedValue(false);
    h.getSession.mockResolvedValue(signedIn());
    await expect(requireStaff()).rejects.toThrow('redirect /?error=no_workspace');
  });
});

describe('workspaceOfRequest, for the step that opens the workspace of each request', () => {
  it("names the member's workspace from the session, checked by the gate", async () => {
    h.getSession.mockResolvedValue(signedIn());
    expect(await workspaceOfRequest()).toBe('w1');
    expect(h.isMemberOf).toHaveBeenCalledWith(h.appDb, 'u1', 'w1');
  });

  it('names none with no session, for a person who is no member, for a refused address, or with no membership database', async () => {
    h.getSession.mockResolvedValue(null);
    expect(await workspaceOfRequest()).toBeNull();
    h.getSession.mockResolvedValue(signedIn({}, null));
    expect(await workspaceOfRequest()).toBeNull();
    h.getSession.mockResolvedValue(signedIn({ email: 'pat@mailinator.com' }));
    expect(await workspaceOfRequest()).toBeNull();
    h.isMemberOf.mockResolvedValue(false);
    h.getSession.mockResolvedValue(signedIn());
    expect(await workspaceOfRequest()).toBeNull();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.getDb.mockImplementation(() => {
      throw new Error('no database');
    });
    expect(await workspaceOfRequest()).toBeNull();
    log.mockRestore();
  });
});

describe('a workspace whose delete stopped halfway', () => {
  const UNFINISHED = { workspaceId: 'w1', name: 'Acme' };
  beforeEach(() => {
    // `deleting`: the gate counts nobody as a member of it (isMemberOf).
    h.isMemberOf.mockResolvedValue(false);
    h.getSession.mockResolvedValue(signedIn());
  });

  it('opens for its owner the page that finishes it and the route of the delete, and nothing else', async () => {
    h.unfinishedDeleteOf.mockResolvedValue(UNFINISHED);
    await expect(requireStaff()).rejects.toThrow('redirect /delete-workspace');
    expect(await unfinishedDeleteOfRequest()).toEqual(UNFINISHED);
    expect(await requireDeleteCaller()).toEqual({ workspaceId: 'w1', userId: 'u1' });
    // Only the workspace that the session names.
    expect(h.unfinishedDeleteOf.mock.calls.every((call) => call[1] === 'u1' && call[2] === 'w1')).toBe(true);
    await expect(requireStaffApi()).rejects.toMatchObject({ status: 403 });
    expect(await workspaceOfRequest()).toBeNull();
  });

  it('stays closed for a member, a refused address, and with no session', async () => {
    await expect(requireStaff()).rejects.toThrow('redirect /?error=no_workspace');
    await expect(requireDeleteCaller()).rejects.toMatchObject({ status: 403 });
    h.unfinishedDeleteOf.mockResolvedValue(UNFINISHED);
    h.getSession.mockResolvedValue(signedIn({ email: 'pat@mailinator.com' }));
    expect(await unfinishedDeleteOfRequest()).toBeNull();
    await expect(requireDeleteCaller()).rejects.toMatchObject({ status: 403 });
    h.getSession.mockResolvedValue(null);
    expect(await unfinishedDeleteOfRequest()).toBeNull();
    await expect(requireDeleteCaller()).rejects.toMatchObject({ status: 401 });
  });

  it('stays closed when the memberships cannot be read, and tells nobody that they are no member', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.unfinishedDeleteOf.mockRejectedValue(new Error('no database'));
    await expect(unfinishedDeleteOfRequest()).rejects.toMatchObject({ status: 503 });
    await expect(requireDeleteCaller()).rejects.toMatchObject({ status: 503 });
    await expect(requireStaff()).rejects.toMatchObject({ status: 503 });
    log.mockRestore();
  });

  it('the route of the delete takes a member of an open workspace, and the delete then asks for its owner', async () => {
    h.isMemberOf.mockResolvedValue(true);
    expect(await requireDeleteCaller()).toMatchObject({ workspaceId: 'w1', userId: 'u1' });
  });
});

describe('withStaffWorkspace until the set-up of the workspace is finished', () => {
  const run = vi.fn(async () => 'ran');
  const at = (page: string) => {
    h.headers = { 'x-madison-page': page };
  };
  beforeEach(() => {
    run.mockClear();
    h.waits.mockResolvedValue(true);
    h.getSession.mockResolvedValue(signedIn({}, 'w7'));
  });

  it('leads every page to the set-up, in the workspace of the person, with the page for after it', async () => {
    for (const [page, to] of [
      ['/', '/setup'],
      ['/settings', '/setup?next=%2Fsettings'],
      ['/chat?conversation=a&_rsc=1', '/setup?next=%2Fchat%3Fconversation%3Da'],
      ['/app/rules', '/setup?next=%2Frules'],
      ['/setup', '/setup'],
      ['/setup?next=%2Frules', '/setup?next=%2Frules'],
      // What the first page gets for the set-up goes there as it is.
      ['/?connect=state', '/setup?connect=state'],
      ['/?view=chat', '/setup?next=%2F%3Fview%3Dchat'],
      ['//other.site', '/setup'],
      ['https://other.site/chat', '/setup'],
    ]) {
      at(page!);
      await expect(withStaffWorkspace(run)).rejects.toThrow(new Error(`redirect ${to}`));
    }
    expect(run).not.toHaveBeenCalled();
    expect(new Set(h.opened)).toEqual(new Set(['w7 by u1']));
  });

  it('opens what says that the set-up shows it, and one that asks for each person only on a yes', async () => {
    expect(await withStaffWorkspace(run, { duringSetup: true })).toBe('ran');
    expect(await withStaffWorkspace(run, { duringSetup: async (staff) => staff.userId === 'u1' })).toBe('ran');
    await expect(withStaffWorkspace(run, { duringSetup: async () => false })).rejects.toThrow('redirect /setup');
  });

  it('comes after the login and the membership', async () => {
    h.getSession.mockResolvedValue(null);
    await expect(withStaffWorkspace(run)).rejects.toThrow('redirect /?error=');
    h.getSession.mockResolvedValue(signedIn({}, 'w8'));
    h.isMemberOf.mockResolvedValue(false);
    await expect(withStaffWorkspace(run)).rejects.toThrow('redirect /?error=no_workspace');
    expect(h.waits).not.toHaveBeenCalled();
  });
});

describe('withStaffWorkspace, for every page and layout', () => {
  it("runs the page in the member's workspace, after the gate", async () => {
    h.getSession.mockResolvedValue(signedIn({}, 'w7'));
    const seen = await withStaffWorkspace(async (staff) => ({ staff: staff.workspaceId, opened: [...h.opened] }));
    expect(seen).toEqual({ staff: 'w7', opened: ['w7 by u1'] });
  });

  it('sends the person to the page of the delete when it begins while the page is read, and hides no other error', async () => {
    const { WorkspaceDeletedError } = await import('@madison/core/db/workspace-deleted');
    h.getSession.mockResolvedValue(signedIn({}, 'w7'));
    const deleted = new Error('Failed query', { cause: new WorkspaceDeletedError() });
    await expect(withStaffWorkspace(() => Promise.reject(deleted))).rejects.toThrow('redirect /delete-workspace');
    await expect(withStaffWorkspace(() => Promise.reject(new Error('down')))).rejects.toThrow('down');
  });

  it('runs nothing for a person who is not a member: the gate sends them away first', async () => {
    h.isMemberOf.mockResolvedValue(false);
    h.getSession.mockResolvedValue(signedIn({}, 'w8'));
    const run = vi.fn(async () => 'ran');
    await expect(withStaffWorkspace(run)).rejects.toThrow('redirect /?error=no_workspace');
    expect(run).not.toHaveBeenCalled();
    expect(h.opened).toEqual([]);
  });
});
