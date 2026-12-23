import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  person: null as null | Record<string, unknown>,
  invites: [] as { id: string }[],
  ofLink: vi.fn(),
  workspaces: [] as { workspaceId: string; role: string; suspended?: boolean }[],
  unfinished: null as null | { workspaceId: string; name: string },
  usesOf: vi.fn(),
  remove: vi.fn(),
  readLogin: vi.fn(),
  uses: new Set<string>(),
  free: true,
  store: null as null | { hasFiles: (id: string) => Promise<boolean> },
  joined: vi.fn(),
  moved: vi.fn(),
  admit: vi.fn(),
  zernioAccount: vi.fn(),
  connectOf: vi.fn(),
}));
vi.mock('@madison/core/db/client', () => ({
  getDb: () => ({}),
  // As the real one: a workspace that is being deleted opens only for a caller that asks for it.
  withWorkspace: async (id: string, run: (db: unknown) => unknown, _caps?: unknown, options?: { deleting?: boolean }) => {
    if (id === 'w-deleting' && !options?.deleting) throw new Error('This workspace was deleted');
    return run({});
  },
}));
vi.mock('@madison/core/madison/cloud/sign-up', () => ({
  workspacesOfPerson: async () => h.workspaces,
  unfinishedDeleteOf: async () => h.unfinished,
}));
vi.mock('@madison/core/madison/members/join', () => ({ joinWithInvite: h.joined }));
vi.mock('@madison/core/madison/members/waiting-invites', () => ({ waitingInvites: async () => h.invites, inviteOfLink: h.ofLink }));
vi.mock('@madison/core/madison/members/unused-workspace', () => ({
  usesOf: async () => {
    h.usesOf();
    return new Set(h.uses);
  },
  isOwnFreeWorkspace: async () => h.free,
  removeUnusedWorkspace: h.remove,
}));
vi.mock('@madison/core/madison/workspace-exit/stores', () => ({ workspaceBrainStore: () => h.store }));
vi.mock('@madison/core/madison/zernio-login/hosted-login', () => ({ readLoginToEnd: h.readLogin }));
vi.mock('@/libs/auth', () => ({ personOfRequest: async () => h.person, moveSessionsTo: h.moved, requireStaffApi: vi.fn() }));
vi.mock('@madison/core/madison/cloud/zernio-join', () => ({ zernioAccountOf: h.zernioAccount }));
vi.mock('@/libs/setup/zernio-connect-config', () => ({ zernioConnectOf: h.connectOf }));
vi.mock('@/libs/auth/cloud-auth', () => ({ admitWithoutInvite: h.admit }));
vi.mock('@/libs/auth/config', () => ({ isLocalAuth: () => false, readAuthConfig: () => ({ mode: 'cloud', caps: { signUpsPerDay: 1 } }) }));

import { inviteIdOf, MembersError } from '@madison/core/madison/members/members';

import { POST as joinOwn } from '@/app/api/join/own/route';
import { POST as join } from '@/app/api/join/route';
import { joinOffer } from '../join';

const INVITE = 'a'.repeat(64);
const PAM = { id: 'u-pam', email: 'pam@example.org', name: 'Pam', emailVerified: true, sessionWorkspace: 'w1', recent: true };
const request = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('https://app.example/api/join', {
    method: 'POST',
    headers: { host: 'app.example', origin: 'https://app.example', 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const EMPTY = { hasFiles: async () => false };

beforeEach(() => {
  vi.stubEnv('MADISON_MODE', 'cloud');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  h.person = PAM;
  h.workspaces = [];
  h.unfinished = null;
  h.invites = [{ id: INVITE }];
  h.usesOf.mockReset();
  h.ofLink.mockReset().mockResolvedValue(null);
  h.uses = new Set();
  h.free = true;
  h.store = EMPTY;
  h.joined.mockReset().mockResolvedValue({ workspaceId: 'team' });
  h.moved.mockReset();
  h.readLogin.mockReset();
  h.admit.mockReset().mockResolvedValue({ kind: 'created', workspaceId: 'w-new' });
  h.zernioAccount.mockReset().mockResolvedValue(null);
  h.connectOf.mockReset().mockResolvedValue({
    client: { zernioUrl: 'https://zernio.test', clientId: 'cloud-client', clientSecret: 'cloud-secret' },
    baseUrl: 'https://app.example',
    secret: 'a-test-secret',
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('what a person has already', () => {
  const own = async () => (await joinOffer())!.own;

  it('is empty only when nothing is in it, the brain store proves it, and the sign-up made it for them', async () => {
    expect(await own()).toBeNull();
    h.workspaces = [{ workspaceId: 'w1', role: 'owner' }];
    expect(await own()).toEqual({ id: 'w1', state: 'empty' });
    h.uses = new Set(['key']);
    expect(await own()).toEqual({ id: 'w1', state: 'used', uses: ['key'], free: true });
    h.uses = new Set();
    h.free = false;
    expect(await own()).toEqual({ id: 'w1', state: 'used', uses: ['data'], free: false });
    h.free = true;
    h.store = { hasFiles: async () => true };
    expect(await own()).toEqual({ id: 'w1', state: 'used', uses: ['brain'], free: true });
    h.store = null;
    expect(await own()).toEqual({ id: 'w1', state: 'unknown' });
    h.store = { hasFiles: () => Promise.reject(new Error('R2 is away')) };
    expect(await own()).toEqual({ id: 'w1', state: 'unknown' });
  });

  it("is another owner's for a member, and for a person of two workspaces", async () => {
    h.workspaces = [{ workspaceId: 'w1', role: 'member' }];
    expect(await own()).toEqual({ id: 'w1', state: 'member' });
    h.workspaces = [
      { workspaceId: 'w1', role: 'owner' },
      { workspaceId: 'w2', role: 'member' },
    ];
    expect(await own()).toEqual({ id: 'w1', state: 'member' });
  });

  it('says that staff stopped it', async () => {
    h.workspaces = [{ workspaceId: 'w1', role: 'owner', suspended: true }];
    expect(await own()).toEqual({ id: 'w1', state: 'suspended' });
  });

  it('is asked for nobody who is not logged in, and not looked into when no invite waits', async () => {
    h.workspaces = [{ workspaceId: 'w1', role: 'owner' }];
    h.invites = [];
    expect(await joinOffer()).toMatchObject({ own: null, invites: [], hasWorkspace: true });
    // The link of another invite than the one that waits.
    h.invites = [{ id: INVITE }];
    expect(await joinOffer('b'.repeat(64))).toMatchObject({ own: null, invites: [], hasWorkspace: true });
    expect(h.usesOf).not.toHaveBeenCalled();
    h.person = null;
    expect(await joinOffer()).toBeNull();
  });
});

describe('the link of an invite', () => {
  const TOKEN = 'T'.repeat(43);
  const OPENED = inviteIdOf(TOKEN);

  it('is offered to its person whether or not an invite waits for them, and nothing else is', async () => {
    h.person = { ...PAM, emailVerified: false };
    h.workspaces = [{ workspaceId: 'w1', role: 'owner' }];
    h.invites = [];
    h.ofLink.mockResolvedValue({ id: OPENED });
    expect(await joinOffer(OPENED)).toMatchObject({ invites: [{ id: OPENED }], own: { state: 'empty' } });
    expect(h.ofLink.mock.calls[0]![1]).toEqual({ inviteId: OPENED, person: h.person });
    expect(await joinOffer()).toMatchObject({ invites: [], own: null });
    expect(h.ofLink).toHaveBeenCalledTimes(1);
  });

  it('shows the page, without an invite, for the link of a workspace that is being deleted', async () => {
    h.invites = [];
    h.ofLink.mockImplementation((_db, _invite, open) => open('w-deleting', async () => null));
    expect(await joinOffer(OPENED)).toMatchObject({ invites: [], own: null });
  });

  it('joins by the token of the link, not by its id', async () => {
    expect((await join(request({ invite: TOKEN }))).status).toBe(200);
    expect(h.joined).toHaveBeenLastCalledWith(OPENED, PAM, { link: true, replace: null });
    await join(request({ inviteId: OPENED }));
    expect(h.joined).toHaveBeenLastCalledWith(OPENED, PAM, { link: false, replace: null });
  });
});

describe('a session that names no workspace, of a person who joined in another browser', () => {
  it('gets the workspace, so that the app and /join do not send it to each other for ever', async () => {
    h.person = { ...PAM, sessionWorkspace: null };
    h.workspaces = [{ workspaceId: 'team', role: 'member' }];
    h.invites = [];
    expect(await joinOffer()).toMatchObject({ hasWorkspace: true });
    expect(h.moved).toHaveBeenCalledWith('u-pam', 'team');
  });

  it('stays as it is while the person has none, and for a session that names one', async () => {
    h.person = { ...PAM, sessionWorkspace: null };
    expect(await joinOffer()).toMatchObject({ hasWorkspace: false, own: null });
    h.person = PAM;
    h.workspaces = [{ workspaceId: 'w1', role: 'owner' }];
    await joinOffer();
    expect(h.moved).not.toHaveBeenCalled();
  });
});

describe('a session of days ago', () => {
  it('is offered nothing, and joins nothing', async () => {
    h.person = { ...PAM, recent: false };
    expect(await joinOffer()).toMatchObject({ invites: [], own: null, oldLogin: true });
    expect((await join(request({ inviteId: INVITE }))).status).toBe(401);
    expect((await joinOwn(request({}))).status).toBe(401);
    expect(h.joined).not.toHaveBeenCalled();
    expect(h.admit).not.toHaveBeenCalled();
  });
});

describe('POST /api/join', () => {
  it('joins for the logged-in person, and moves their sessions there', async () => {
    const response = await join(request({ inviteId: INVITE }));
    expect([response.status, await response.json()]).toEqual([200, { to: '/' }]);
    expect(h.joined).toHaveBeenCalledWith(INVITE, PAM, { link: false, replace: null });
    expect(h.moved).toHaveBeenCalledWith('u-pam', 'team');
  });

  it('refuses a person whose delete stopped halfway: from another workspace nothing leads back to it', async () => {
    h.unfinished = { workspaceId: 'w1', name: 'Acme' };
    const response = await join(request({ inviteId: INVITE }));
    expect([response.status, JSON.stringify(await response.json())]).toEqual([
      409,
      expect.stringContaining('Reload this page to finish it'),
    ]);
    expect(h.joined).not.toHaveBeenCalled();
  });

  it('takes the workspace to replace from the server, never from the request, with a look at its brain for the last step', async () => {
    h.workspaces = [{ workspaceId: 'w1', role: 'owner' }];
    await join(request({ inviteId: INVITE, replaceOwn: true, replace: 'zernio', workspaceId: 'zernio' }));
    const { replace } = h.joined.mock.calls[0]![2] as {
      replace: { workspaceId: string; remove: (tx: unknown, now: Date) => unknown };
    };
    const { workspaceId, remove } = replace;
    expect(workspaceId).toBe('w1');
    remove({}, new Date());
    const asked = h.remove.mock.calls[0]![1] as { workspaceId: string; userId: string; brainIsEmpty: () => Promise<boolean> };
    expect(asked).toMatchObject({ workspaceId: 'w1', userId: 'u-pam' });
    expect(await asked.brainIsEmpty()).toBe(true);
    for (const store of [null, { hasFiles: async () => true }, { hasFiles: () => Promise.reject(new Error('R2 is away')) }]) {
      h.store = store;
      expect(await asked.brainIsEmpty()).toBe(false);
    }
  });

  it('ends the Zernio login of the replaced workspace, only after the join is stored', async () => {
    h.workspaces = [{ workspaceId: 'w1', role: 'owner' }];
    const end = vi.fn(async () => true);
    h.readLogin.mockResolvedValue(end);
    h.remove.mockImplementation(async (tx, { takeLogin }) => (await takeLogin(tx), true));
    const answer = (stored: boolean) =>
      h.joined.mockImplementation(async (_invite, _person, { replace }) => {
        await replace.remove({}, new Date());
        expect(end).not.toHaveBeenCalled();
        if (!stored) throw new MembersError('own-used');
        return { workspaceId: 'team' };
      });
    answer(false);
    expect((await join(request({ inviteId: INVITE, replaceOwn: true }))).ok).toBe(false);
    expect(end).not.toHaveBeenCalled();
    answer(true);
    expect((await join(request({ inviteId: INVITE, replaceOwn: true }))).ok).toBe(true);
    expect(end).toHaveBeenCalledTimes(1);
    expect(h.readLogin.mock.calls[0]![1]).toBe('w1');
    // The person has joined: what Zernio says about the old login changes nothing of that.
    end.mockReset().mockRejectedValue(new Error('no network'));
    expect((await join(request({ inviteId: INVITE, replaceOwn: true }))).ok).toBe(true);
    h.remove.mockReset();
  });

  it('refuses no session, another site, a self-hosted Madison and what is no invite', async () => {
    expect((await join(request({ inviteId: 'nope' }))).status).toBe(400);
    expect((await join(request({ inviteId: INVITE }, { origin: 'https://evil.example' }))).status).toBe(403);
    h.person = null;
    expect((await join(request({ inviteId: INVITE }))).status).toBe(401);
    vi.stubEnv('MADISON_MODE', '');
    expect((await join(request({ inviteId: INVITE }))).status).toBe(404);
    expect(h.joined).not.toHaveBeenCalled();
  });

  it("answers the members' own refusals, and moves no session then", async () => {
    h.joined.mockRejectedValue(new MembersError('own-used'));
    const response = await join(request({ inviteId: INVITE, replaceOwn: true }));
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toContain('nothing was changed');
    expect(h.moved).not.toHaveBeenCalled();
  });
});

describe('POST /api/join/own', () => {
  it('makes the workspace under the limits of a sign-up, and opens its set-up', async () => {
    const response = await joinOwn(request({}));
    expect([response.status, await response.json()]).toEqual([200, { to: '/setup' }]);
    expect(h.admit).toHaveBeenCalledWith(PAM, { signUpsPerDay: 1 });
    expect(h.moved).toHaveBeenCalledWith('u-pam', 'w-new');
  });

  it('goes on to Zernio for a person who logs in with it: that connects the new workspace, and only as that person', async () => {
    h.zernioAccount.mockResolvedValue('z-pam');
    const response = await joinOwn(request({}));
    const { to } = (await response.json()) as { to: string };
    expect(new URL(to).origin + new URL(to).pathname).toBe('https://zernio.test/oauth/authorize');
    expect(h.connectOf).toHaveBeenCalledWith('w-new');
    const sealed = response.headers.get('set-cookie')!.split('=')[1]!.split('.')[0]!;
    expect(JSON.parse(Buffer.from(sealed, 'base64url').toString())).toMatchObject({
      workspaceId: 'w-new',
      userId: 'u-pam',
      login: { zernioUserId: 'z-pam', to: '/setup' },
    });
  });

  it('opens the set-up, which has the button, where Zernio connects nothing or its settings cannot be read', async () => {
    h.zernioAccount.mockResolvedValue('z-pam');
    h.connectOf.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('no database'));
    for (let times = 0; times < 2; times++) expect(await (await joinOwn(request({}))).json()).toEqual({ to: '/setup' });
  });

  it('leads to the delete that the person began and did not finish', async () => {
    h.zernioAccount.mockResolvedValue('z-pam');
    h.admit.mockResolvedValue({ kind: 'deleting', workspaceId: 'w-old' });
    const response = await joinOwn(request({}));
    expect([response.status, await response.json()]).toEqual([200, { to: '/delete-workspace' }]);
    expect(h.moved).toHaveBeenCalledWith('u-pam', 'w-old');
  });

  it('says so when there is no room, or the free one was had, and moves no session', async () => {
    for (const [admission, words] of [
      [{ kind: 'waitlist', reason: 'signUpsPerDay' }, 'waitlist'],
      [{ kind: 'used', why: 'tomorrow' }, 'Try again tomorrow'],
      [{ kind: 'used', why: 'next-month' }, 'Log in again next month'],
      [{ kind: 'used', why: 'suspended' }, 'was suspended'],
    ] as const) {
      h.admit.mockResolvedValue(admission);
      const response = await joinOwn(request({}));
      expect(response.status).toBe(409);
      expect(((await response.json()) as { error: string }).error).toContain(words);
    }
    expect(h.moved).not.toHaveBeenCalled();
    expect((await joinOwn(request({}, { origin: 'https://evil.example' }))).status).toBe(403);
  });
});
