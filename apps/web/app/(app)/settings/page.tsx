import { notFound } from 'next/navigation';

import { logger } from '@madison/core/logger';
import { customMcpOn } from '@madison/core/madison';
import { mcpAddressOn } from '@madison/core/madison/app-keys/app-keys';

import { type StaffSession, withStaffWorkspace } from '@/libs/auth';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { isSelfHosted } from '@/libs/setup/self-hosted';
import { readWorkspaceExit } from '@/libs/workspace-exit';

import { CloudSettingsView } from './CloudSettingsView';
import { SettingsView } from './SettingsView';

export const metadata = { title: 'Settings' };

/** The export and the delete, for an owner. A read that fails shows the page without them, not an error in place of the page. */
const exitOf = (staff: StaffSession) =>
  readWorkspaceExit(staff).catch((error: unknown) => {
    logger.error('[settings] the export and delete panel could not be read', { error });
    return null;
  });

/**
 * The connections of a self-hosted Madison; the members of a hosted workspace (MADISON_MODE=cloud). The single hosted
 * Madison of a company with Log in with Zernio has no such page.
 */
export default async function SettingsPage() {
  // Every page checks, not only the layout: a client-side move between app pages re-renders the page, not the layout. In a
  // hosted Madison its workspace is open in the callback (withStaffWorkspace).
  return withStaffWorkspace(async (staff) => {
    if (isCloudMode()) return <CloudSettingsView exit={await exitOf(staff)} />;
    if (!isSelfHosted()) notFound();
    return <SettingsView mcpServers={customMcpOn()} apps={mcpAddressOn()} />;
  });
}
