import { isValidElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  cloud: true,
  waits: vi.fn(async () => true),
  exit: vi.fn(async (): Promise<unknown> => null),
  opened: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
  redirect: (to: string) => {
    throw new Error(`to ${to}`);
  },
}));
vi.mock('@/libs/auth', () => ({
  withStaffWorkspace: async (run: (staff: unknown) => unknown, options: unknown) => {
    h.opened(options);
    return run({ userId: 'u1' });
  },
}));
vi.mock('@/libs/auth/cloud-staff', () => ({ isCloudMode: () => h.cloud }));
vi.mock('@/libs/setup/setup-gate', () => ({ waitsForSetup: h.waits }));
vi.mock('@/libs/workspace-exit', () => ({ readWorkspaceExit: h.exit }));
vi.mock('./YourData', () => ({ YourData: () => null }));

import YourDataPage from './page';
import { YourData } from './YourData';

const EXIT = { workspaceId: 'w1', name: 'Acme Shoes', canDelete: true, suspended: false };

beforeEach(() => {
  h.cloud = true;
  h.waits.mockResolvedValue(true);
  h.exit.mockResolvedValue(EXIT);
});
afterEach(() => vi.clearAllMocks());

describe('the export and the delete before the set-up is finished', () => {
  it('are there for an owner of a hosted workspace', async () => {
    const page = await YourDataPage();
    expect(isValidElement<{ exit: unknown }>(page) && page.type === YourData && page.props.exit).toEqual(EXIT);
    expect(h.opened).toHaveBeenCalledWith({ duringSetup: true });
    expect(h.exit).toHaveBeenCalledWith({ userId: 'u1' });
  });

  it('are not there for a member, who goes to the set-up page, nor on a self-hosted install', async () => {
    h.exit.mockResolvedValue(null);
    await expect(YourDataPage()).rejects.toThrow('to /setup');
    h.cloud = false;
    await expect(YourDataPage()).rejects.toThrow('not found');
  });

  it('are in Settings once the set-up is finished', async () => {
    h.waits.mockResolvedValue(false);
    await expect(YourDataPage()).rejects.toThrow('to /settings');
    expect(h.exit).not.toHaveBeenCalled();
  });
});
