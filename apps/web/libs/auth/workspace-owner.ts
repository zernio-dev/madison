import { withWorkspace } from '@madison/core/db/client';
import { type MembersDb, roleOf } from '@madison/core/madison/members/members';

import { type StaffSession, staffWorkspaceId } from '@/libs/auth';
import { isCloudMode } from '@/libs/auth/cloud-staff';

/**
 * Whether this person owns their workspace: on an install of one workspace its one person, in the cloud an owner of the
 * workspace of the session. Only an owner changes what costs the workspace something it cannot get back: its set-up and its
 * keys (`requireSettingsChange`), and a delete of a rule. A read of the role that fails throws.
 */
export async function ownsWorkspace(staff: StaffSession): Promise<boolean> {
  return !isCloudMode() || (await roleInWorkspace(staff)) === 'owner';
}

/** The role of this person in the workspace of the session; null on an install of one workspace, which has no roles. */
export async function roleInWorkspace(staff: StaffSession): Promise<string | null> {
  if (!isCloudMode()) return null;
  const workspaceId = staffWorkspaceId(staff);
  return (await withWorkspace(workspaceId, (db) => roleOf(db as unknown as MembersDb, workspaceId, staff.userId))) ?? 'viewer';
}
