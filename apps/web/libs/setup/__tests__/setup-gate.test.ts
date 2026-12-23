import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  isAppOpen: vi.fn(),
  cookies: new Set<string>(),
  brainRun: null as string | null,
  owner: true,
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@madison/core/madison/setup/setup-gate', () => ({ isAppOpen: h.isAppOpen }));
vi.mock('@madison/core/madison', () => ({ readStoryRecord: async () => ({ outcomes: {}, brainRun: h.brainRun }) }));
vi.mock('next/headers', () => ({ cookies: async () => ({ has: (name: string) => h.cookies.has(name) }) }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: async () => ({ userId: 'u1', workspaceId: 'w1' }) }));
vi.mock('../first-run', () => ({ doesSetup: async () => h.owner }));

import { opensDuringSetup } from '../open-during-setup';
import { waitsForSetup } from '../setup-gate';

const kinds = { 'self-hosted': ['local', ''], 'in the cloud': ['', 'cloud'] } as const;
const as = ([auth, mode]: readonly [string, string]) => {
  vi.stubEnv('MADISON_AUTH', auth);
  vi.stubEnv('MADISON_MODE', mode);
};

beforeEach(() => {
  h.isAppOpen.mockReset().mockResolvedValue(false);
  h.cookies.clear();
  h.brainRun = null;
  h.owner = true;
});
afterEach(() => vi.unstubAllEnvs());

describe('waitsForSetup', () => {
  it.each(Object.entries(kinds))('%s, until the app is open', async (_name, kind) => {
    as(kind);
    expect(await waitsForSetup()).toBe(true);
    h.isAppOpen.mockResolvedValue(true);
    expect(await waitsForSetup()).toBe(false);
  });

  it('opens the app when nobody can tell, and after "Open Monitoring" of a set-up that cannot be read', async () => {
    as(kinds['in the cloud']);
    h.isAppOpen.mockRejectedValueOnce(new Error('no database'));
    expect(await waitsForSetup()).toBe(false);
    h.cookies.add('madison-setup-skip');
    expect(await waitsForSetup()).toBe(false);
  });

  it('never on the single hosted install, which has no set-up: nothing is read', async () => {
    as(['', '']);
    expect(await waitsForSetup()).toBe(false);
    expect(h.isAppOpen).not.toHaveBeenCalled();
  });
});

describe('the chat of the brain build', () => {
  const RUN = 'a'.repeat(24);
  const chat = (id: string, label = 'chat/messages') =>
    opensDuringSetup(label, [new Request('https://madison.example.com/'), { params: Promise.resolve({ id }) }]);

  it('is the one chat that takes a change, for the person who does the set-up', async () => {
    expect(await chat(RUN)).toBe(false);
    h.brainRun = RUN;
    expect(await chat(RUN)).toBe(true);
    expect(await chat('b'.repeat(24))).toBe(false);
    h.owner = false;
    expect(await chat(RUN)).toBe(false);
  });

  it('cannot be deleted, renamed or given a follow-up, and starts no other chat', async () => {
    h.brainRun = RUN;
    for (const label of ['chat/session/delete', 'chat/session/rename', 'chat/session/followups/create', 'chat/sessions/create'])
      expect(await chat(RUN, label)).toBe(false);
  });
});
