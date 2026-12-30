import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  opened: [] as string[],
  listPeople: vi.fn(),
  signInWaysOf: vi.fn(),
  createInvite: vi.fn(),
  cancelInvite: vi.fn(),
  removeMember: vi.fn(),
  setLevel: vi.fn(),
  membersChoose: vi.fn(),
}));
vi.mock('@madison/core/madison/repositories/member-model.repository', () => ({ readMembersChooseModel: h.membersChoose }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
// withApiErrors opens the member's workspace in the cloud (request-workspace.test.ts tests that); here it only runs the handler.
vi.mock('@madison/core/madison/workspaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (_workspaceId: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('@madison/core/db/client', () => ({
  withWorkspace: (workspaceId: string, run: (db: unknown) => Promise<unknown>) => {
    h.opened.push(workspaceId);
    return run({ workspace: workspaceId });
  },
}));
vi.mock('@madison/core/madison/members/members', async (actual) => ({
  ...(await actual<typeof import('@madison/core/madison/members/members')>()),
  listPeople: h.listPeople,
  signInWaysOf: h.signInWaysOf,
  createInvite: h.createInvite,
  cancelInvite: h.cancelInvite,
  removeMember: h.removeMember,
  setLevel: h.setLevel,
}));

import { MembersError } from '@madison/core/madison/members/members';

import { DELETE as CANCEL } from '../invites/[id]/route';
import { POST as INVITE } from '../invites/route';
import { DELETE as REMOVE, PATCH as LEVEL } from '../members/[userId]/route';
import { GET as LIST } from '../members/route';

const SITE = 'https://madison.example';
const request = (method: string, { body, origin = SITE as string | null } = {} as { body?: unknown; origin?: string | null }) =>
  new Request(`${SITE}/api/workspace`, {
    method,
    headers: { host: 'madison.example', ...(origin ? { origin } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const params = <T>(value: T) => ({ params: Promise.resolve(value) });
const TOKEN = 'T'.repeat(43);

const ROUTES = {
  list: () => LIST(),
  invite: (origin?: string | null) => INVITE(request('POST', { body: { email: 'new@a.example', workspaceId: 'b' }, origin })),
  cancel: (origin?: string | null) => CANCEL(request('DELETE', { origin }), params({ id: 'invite-1' })),
  level: (origin?: string | null, level: unknown = 'approve') =>
    LEVEL(request('PATCH', { body: { level, workspaceId: 'b' }, origin }), params({ userId: 'user-2' })),
  remove: (origin?: string | null) => REMOVE(request('DELETE', { origin }), params({ userId: 'user-2' })),
};
const core = [h.listPeople, h.createInvite, h.cancelInvite, h.removeMember, h.setLevel];

beforeEach(() => {
  vi.resetAllMocks();
  h.opened = [];
  vi.stubEnv('MADISON_MODE', 'cloud');
  h.requireStaffApi.mockResolvedValue({ userId: 'user-1', email: 'owner@a.example', name: 'Owner', image: null, workspaceId: 'a' });
  h.listPeople.mockResolvedValue({ you: 'owner', members: [], invites: [] });
  h.createInvite.mockResolvedValue({ invite: { id: 'hash', email: 'new@a.example' }, token: TOKEN });
});
afterEach(() => vi.unstubAllEnvs());

describe('the members routes', () => {
  it('say to an owner only whether the members can choose the model', async () => {
    h.membersChoose.mockResolvedValue(false);
    const said = async (you: string) => {
      h.listPeople.mockResolvedValue({ you, members: [], invites: [] });
      return ((await (await LIST()).json()) as { membersChooseModel?: boolean }).membersChooseModel;
    };
    expect(await said('owner')).toBe(false);
    expect(h.membersChoose).toHaveBeenCalledExactlyOnceWith({ workspace: 'a' }, 'a');
    vi.stubEnv('MADISON_SIGN_IN', 'both');
    vi.stubEnv('ZERNIO_LOGIN_CLIENT_ID', 'madison-client');
    vi.stubEnv('ZERNIO_LOGIN_CLIENT_SECRET', 'made-up-client-value');
    expect(await said('owner')).toBe(false);
    h.membersChoose.mockClear();
    expect(await said('member')).toBeUndefined();
    expect(h.membersChoose).not.toHaveBeenCalled();
  });

  it('say how each member has logged in to an owner only, and only where people can log in with Zernio', async () => {
    const people = (you: string) => ({ you, members: [{ userId: 'user-1' }, { userId: 'user-2' }], invites: [] });
    h.signInWaysOf.mockResolvedValue(new Map([['user-1', ['google', 'zernio']]]));
    const ways = async (you: string) => {
      h.listPeople.mockResolvedValue(people(you));
      const { members } = (await (await LIST()).json()) as { members: { signedInWith?: string[] }[] };
      return members.map(({ signedInWith }) => signedInWith);
    };
    vi.stubEnv('ZERNIO_LOGIN_CLIENT_ID', 'madison-client');
    vi.stubEnv('ZERNIO_LOGIN_CLIENT_SECRET', 'made-up-client-value');
    expect(await ways('owner')).toEqual([undefined, undefined]);
    vi.stubEnv('MADISON_SIGN_IN', 'both');
    expect(await ways('member')).toEqual([undefined, undefined]);
    expect(h.signInWaysOf).not.toHaveBeenCalled();
    expect(await ways('owner')).toEqual([['google', 'zernio'], []]);
    expect(h.signInWaysOf).toHaveBeenCalledWith({ workspace: 'a' }, 'a');
  });

  it.each(Object.keys(ROUTES))('%s: only in the cloud, for a logged-in member', async (name) => {
    const route = ROUTES[name as keyof typeof ROUTES];
    expect((await route()).ok).toBe(true);
    for (const mock of core) mock.mockClear();
    vi.stubEnv('MADISON_MODE', '');
    expect((await route()).status).toBe(404);
    vi.stubEnv('MADISON_MODE', 'cloud');
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await route()).status).toBe(401);
    for (const mock of core) expect(mock).not.toHaveBeenCalled();
  });

  it.each(['invite', 'cancel', 'level', 'remove'])('%s: only from a page of this app', async (name) => {
    for (const origin of [null, 'https://evil.example', 'null'])
      expect((await ROUTES[name as keyof typeof ROUTES](origin)).status, String(origin)).toBe(403);
    for (const mock of core) expect(mock).not.toHaveBeenCalled();
  });

  it("works in the caller's workspace only, whatever the request names", async () => {
    await ROUTES.invite();
    await ROUTES.cancel();
    await ROUTES.level();
    await ROUTES.remove();
    expect(h.opened).toEqual(['a', 'a', 'a', 'a']);
    expect(h.createInvite).toHaveBeenCalledWith(
      { workspace: 'a' },
      { workspaceId: 'a', inviterId: 'user-1', email: 'new@a.example', level: 'chat' },
    );
    expect(h.setLevel).toHaveBeenCalledWith(
      { workspace: 'a' },
      { workspaceId: 'a', actorId: 'user-1', userId: 'user-2', level: 'approve' },
    );
    expect(h.cancelInvite).toHaveBeenCalledWith({ workspace: 'a' }, { workspaceId: 'a', actorId: 'user-1', inviteId: 'invite-1' });
    expect(h.removeMember).toHaveBeenCalledWith({ workspace: 'a' }, { workspaceId: 'a', actorId: 'user-1', userId: 'user-2' });
  });

  it('answers the invite with a link of this site, and the token only in it', async () => {
    const response = await ROUTES.invite();
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ invite: { id: 'hash', email: 'new@a.example' }, link: `${SITE}/?invite=${TOKEN}` });
  });

  it('takes the three levels only, for an invite and for a member', async () => {
    for (const level of ['view', 'chat', 'approve']) expect((await ROUTES.level(undefined, level)).status).toBe(200);
    h.setLevel.mockClear();
    h.createInvite.mockClear();
    for (const level of ['owner', 'admin', '', null, 1]) {
      expect((await ROUTES.level(undefined, level)).status).toBe(400);
      expect((await INVITE(request('POST', { body: { email: 'new@a.example', level } }))).status).toBe(400);
    }
    expect(h.setLevel).not.toHaveBeenCalled();
    expect(h.createInvite).not.toHaveBeenCalled();
  });

  it('answers each reason with its status', async () => {
    const cases: [MembersError['problem'], number][] = [
      ['not-owner', 403],
      ['bad-email', 400],
      ['already-member', 409],
      ['too-many', 409],
      ['too-many-today', 429],
      ['not-found', 404],
      ['last-owner', 409],
      ['owner-level', 409],
      ['bad-level', 400],
    ];
    for (const [problem, status] of cases) {
      h.removeMember.mockRejectedValueOnce(new MembersError(problem));
      expect((await ROUTES.remove()).status, problem).toBe(status);
    }
    h.listPeople.mockRejectedValueOnce(new Error('the database is down'));
    expect((await ROUTES.list()).status).toBe(500);
  });
});
