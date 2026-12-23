import type { ReactElement } from 'react';
import { isValidElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  wasSetupDone: vi.fn(),
  doesSetup: vi.fn(async () => true),
  waits: vi.fn(async () => false),
  team: vi.fn(async () => false),
  notFound: vi.fn(() => {
    throw new Error('not found');
  }),
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => {
  const requireStaff = vi.fn(async () => ({ email: 'staff@example.com', workspaceId: 'a' }));
  return { requireStaff, withStaffWorkspace: async (run: (staff: unknown) => unknown) => run(await requireStaff()) };
});
vi.mock('@madison/core/madison', () => ({ wasSetupDone: h.wasSetupDone }));
vi.mock('@madison/core/db/client', () => ({ getDb: () => ({}) }));
vi.mock('@madison/core/madison/zernio-login/hosted-login', () => ({ teamHasAnotherWorkspace: h.team }));
vi.mock('next/navigation', () => ({ notFound: h.notFound }));
vi.mock('./SetupPage', () => ({ SetupPage: () => null }));
vi.mock('./MemberSetup', () => ({ MemberSetup: () => null }));
vi.mock('@/libs/setup/first-run', () => ({ doesSetup: h.doesSetup }));
vi.mock('@/libs/setup/setup-gate', () => ({ waitsForSetup: h.waits }));

import SetupRoute from './page';
import { MemberSetup } from './MemberSetup';
import { SetupPage } from './SetupPage';
import { TeamIsHere } from './TeamIsHere';

const open = (welcome?: string, zernio?: string) => SetupRoute({ searchParams: Promise.resolve({ welcome, zernio }) });
/** The page's parts: the notice of a new workspace, if any, and the steps. */
const parts = (page: ReactElement) => (page.props as { children: ReactElement[] }).children;

beforeEach(() => {
  h.wasSetupDone.mockReset();
  h.doesSetup.mockReset().mockResolvedValue(true);
  h.team.mockReset().mockResolvedValue(false);
  h.waits.mockReset().mockResolvedValue(false);
});
afterEach(() => vi.unstubAllEnvs());

describe('the set-up route', () => {
  it('is not there on a Madison that is not self-hosted', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    await expect(open()).rejects.toThrow('not found');
    expect(h.wasSetupDone).not.toHaveBeenCalled();
  });
  it('is a first run until the set-up was done once, and not one when the database does not say', async () => {
    vi.stubEnv('MADISON_AUTH', 'local');
    h.wasSetupDone.mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('no database'));
    for (const firstRun of [true, false, false]) {
      const page = await open();
      if (!isValidElement(page)) throw new Error('no page');
      const [notice, steps] = parts(page);
      expect(notice).toBeNull();
      expect(steps!.type).toBe(SetupPage);
      expect((steps!.props as { firstRun: boolean }).firstRun).toBe(firstRun);
    }
  });

  it('shows a member of a cloud workspace who the owner is, not the steps', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', 'cloud');
    h.doesSetup.mockResolvedValue(false);
    const page = await open();
    if (!isValidElement(page)) throw new Error('no page');
    expect(page.type).toBe(MemberSetup);
    expect(page.props).toEqual({ waits: false, asked: null });
    h.waits.mockResolvedValueOnce(true);
    const waiting = await SetupRoute({ searchParams: Promise.resolve({ next: '/rules' }) });
    expect((waiting as ReactElement).props).toEqual({ waits: true, asked: '/rules' });
    expect(h.wasSetupDone).not.toHaveBeenCalled();
  });

  it('gives the page asked for to the steps, and only a page of the app', async () => {
    vi.stubEnv('MADISON_AUTH', 'local');
    h.wasSetupDone.mockResolvedValue(false);
    for (const [next, asked] of [
      ['/chat?ask=1', '/chat?ask=1'],
      ['https://evil.example', null],
      [['/chat', '/rules'], null],
    ] as const) {
      const page = (await SetupRoute({ searchParams: Promise.resolve({ next: next as string | string[] }) })) as ReactElement;
      expect((parts(page)[1]!.props as { asked: string | null }).asked).toBe(asked);
    }
  });

  it('says over the steps of a workspace that was just made that the team has one already, and nothing to any other new person', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', 'cloud');
    h.wasSetupDone.mockResolvedValue(false);
    const notice = async (welcome?: string, zernio?: string) => parts((await open(welcome, zernio)) as ReactElement)[0];
    expect(await notice('new')).toBeNull();
    expect(h.team).toHaveBeenLastCalledWith(expect.anything(), 'a');
    h.team.mockClear().mockResolvedValue(true);
    expect(await notice('new')).toMatchObject({ type: TeamIsHere });
    // The same after a connect or a change of the Zernio workspace in the set-up, and not in a Madison in use. More rights in the same
    // Zernio workspace (`renewed`) do not bring back a block that the person closed.
    h.waits.mockResolvedValue(true);
    expect(await notice(undefined, 'stored')).toMatchObject({ type: TeamIsHere });
    h.team.mockClear();
    expect(await notice(undefined, 'denied')).toBeNull();
    expect(await notice(undefined, 'renewed')).toBeNull();
    h.waits.mockResolvedValue(false);
    expect(await notice(undefined, 'stored')).toBeNull();
    expect(await notice()).toBeNull();
    expect(await notice('other')).toBeNull();
    expect(h.team).not.toHaveBeenCalled();
    // A read that fails costs the block, not the set-up.
    h.team.mockRejectedValue(new Error('no database'));
    expect(await notice('new')).toBeNull();
    // A self-hosted Madison has one workspace.
    vi.stubEnv('MADISON_MODE', '');
    vi.stubEnv('MADISON_AUTH', 'local');
    h.team.mockResolvedValue(true);
    expect(await notice('new')).toBeNull();
  });
});
