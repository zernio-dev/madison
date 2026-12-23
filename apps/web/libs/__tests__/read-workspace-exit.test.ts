import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  owns: vi.fn(),
  adopted: vi.fn(),
  suspended: vi.fn(),
  company: vi.fn(),
  opened: [] as string[],
  rows: [] as { name: string }[],
}));
vi.mock('@/libs/auth', () => ({
  requireStaffApi: vi.fn(),
  requireDeleteCaller: vi.fn(),
  staffWorkspaceId: (staff: { workspaceId: string }) => staff.workspaceId,
}));
vi.mock('@/libs/auth/workspace-owner', () => ({ ownsWorkspace: h.owns }));
vi.mock('@madison/core/madison/setup/company-name', () => ({ shownCompanyName: h.company }));
vi.mock('@madison/core/madison/workspace-exit/delete', () => ({ isAdopted: h.adopted }));
vi.mock('@madison/core/madison/cloud/new-workspace', () => ({ isSuspendedByStaff: h.suspended }));
vi.mock('@madison/core/db/client', () => ({
  withWorkspace: (workspaceId: string, run: (db: unknown) => unknown) => {
    h.opened.push(workspaceId);
    return run({ select: () => ({ from: () => ({ where: () => ({ limit: async () => h.rows }) }) }) });
  },
}));

import { readWorkspaceExit } from '../workspace-exit';

const staff = { userId: 'u1', workspaceId: 'w1' } as never;

beforeEach(() => {
  h.owns.mockReset().mockResolvedValue(true);
  h.adopted.mockReset().mockResolvedValue(false);
  h.suspended.mockReset().mockResolvedValue(false);
  h.company.mockReset().mockReturnValue(null);
  h.opened = [];
  h.rows = [{ name: 'Ana' }];
});

describe('readWorkspaceExit', () => {
  it('gives a member who is not the owner nothing, and reads nothing', async () => {
    h.owns.mockResolvedValue(false);
    expect(await readWorkspaceExit(staff)).toBeNull();
    expect(h.opened).toEqual([]);
  });

  it('gives the owner the name that the app shows, as a page shows it', async () => {
    expect(await readWorkspaceExit(staff)).toEqual({ workspaceId: 'w1', name: 'Ana', canDelete: true, suspended: false });
    h.company.mockReturnValue(' Example   Shop ');
    expect(await readWorkspaceExit(staff)).toMatchObject({ name: 'Example Shop' });
    h.company.mockReturnValue('  ');
    expect(await readWorkspaceExit(staff)).toMatchObject({ name: 'w1' });
    expect(new Set(h.opened)).toEqual(new Set(['w1']));
  });

  it('offers no delete of an adopted workspace, and says when staff suspended it', async () => {
    h.adopted.mockResolvedValue(true);
    h.suspended.mockResolvedValue(true);
    expect(await readWorkspaceExit(staff)).toMatchObject({ canDelete: false, suspended: true });
  });
});
