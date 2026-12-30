import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  readWorkspaceExit: vi.fn(async (): Promise<unknown> => null),
  notFound: vi.fn(() => {
    throw new Error('not found');
  }),
}));
vi.mock('next/navigation', () => ({ notFound: h.notFound }));
vi.mock('@/libs/auth', () => {
  const requireStaff = vi.fn(async () => ({ name: 'Staff', email: 'staff@example.com', image: null }));
  return {
    requireStaff,
    withStaffWorkspace: async (run: (staff: unknown) => unknown) => run(await requireStaff()),
    ownerEmail: vi.fn(async () => null),
  };
});
vi.mock('@/components/shell/AppProviders', () => ({ AppProviders: () => null }));
vi.mock('@/components/shell/AppShell', () => ({ AppShell: () => null }));
vi.mock('@/libs/workspace-exit', () => ({ readWorkspaceExit: h.readWorkspaceExit }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./SettingsView', () => ({ SettingsView: () => null }));
vi.mock('./CloudSettingsView', () => ({ CloudSettingsView: () => null }));

import { AppShell } from '@/components/shell/AppShell';
import { ownerEmail, requireStaff } from '@/libs/auth';
import AppLayout from '../layout';
import { SetupBadge } from '../setup/SetupNotice';
import SettingsPage from './page';
import { CloudSettingsView } from './CloudSettingsView';
import { SettingsView } from './SettingsView';

/** The badge that the layout hands to the shell. */
async function badge(): Promise<ReactNode> {
  let node: ReactNode = await AppLayout({ children: null });
  while (isValidElement<{ children?: ReactNode }>(node) && node.type !== AppShell) node = node.props.children;
  return (node as ReactElement<{ settingsBadge: ReactNode }>).props.settingsBadge;
}

afterEach(() => vi.unstubAllEnvs());

describe('Settings', () => {
  it('is not there on a Madison that is not self-hosted: no page and no mark in the menu', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    await expect(SettingsPage()).rejects.toThrow('not found');
    expect(await badge()).toBeNull();
  });
  it('shows the owner of a self-hosted install by the email of their Zernio key, and never by the internal id', async () => {
    vi.stubEnv('MADISON_AUTH', 'local');
    const shown = async () => {
      let node: ReactNode = await AppLayout({ children: null });
      while (isValidElement<{ children?: ReactNode }>(node) && node.type !== AppShell) node = node.props.children;
      return (node as ReactElement<{ user: { name: string; email: string } }>).props.user;
    };
    vi.mocked(requireStaff).mockResolvedValueOnce({ userId: 'u', name: 'Ana Example', email: 'local-owner', image: null });
    vi.mocked(ownerEmail).mockResolvedValueOnce('ana@example.com');
    expect(await shown()).toMatchObject({ name: 'Ana Example', email: 'ana@example.com' });
    vi.mocked(requireStaff).mockResolvedValueOnce({ userId: 'u', name: 'Ana Example', email: 'local-owner', image: null });
    expect(await shown()).toMatchObject({ name: 'Ana Example', email: '' });
  });
  it('keeps the email of a hosted staff member', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    let node: ReactNode = await AppLayout({ children: null });
    while (isValidElement<{ children?: ReactNode }>(node) && node.type !== AppShell) node = node.props.children;
    expect((node as ReactElement<{ user: { email: string } }>).props.user.email).toBe('staff@example.com');
  });
  it('shows the members of a hosted workspace in the cloud, without the set-up', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', 'cloud');
    expect((await SettingsPage()).type).toBe(CloudSettingsView);
  });
  it('gives the export and the delete to the owner of a hosted workspace only, and shows the page also when they cannot be read', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', 'cloud');
    const exit = { workspaceId: 'w1', name: 'Acme', canDelete: true, suspended: false };
    h.readWorkspaceExit.mockResolvedValueOnce(exit);
    expect((await SettingsPage()).props).toEqual({ exit });
    // A member: the server gives null.
    expect((await SettingsPage()).props).toEqual({ exit: null });
    h.readWorkspaceExit.mockRejectedValueOnce(new Error('no database'));
    expect((await SettingsPage()).props).toEqual({ exit: null });
  });
  it('is there on a self-hosted install', async () => {
    vi.stubEnv('MADISON_AUTH', 'local');
    expect(await SettingsPage()).toMatchObject({ type: SettingsView, props: { mcpServers: false, apps: false } });
    vi.stubEnv('MADISON_MCP_ADDRESS', 'true');
    expect((await SettingsPage()).props).toEqual({ mcpServers: false, apps: true });
    expect(await badge()).toMatchObject({ type: SetupBadge });
  });
});
