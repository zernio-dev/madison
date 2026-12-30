import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { withWorkspace } from '@madison/core/db/client';
import type { Right } from '@madison/core/madison/members/levels';
import { memberHasRight, type MembersDb } from '@madison/core/madison/members/members';

import { notOwnPage, ownPageOrigin } from '@/libs/api/own-page';
import { requireStaffApi, type StaffCaller, type StaffSession, staffWorkspaceId } from '@/libs/auth';
import { isCloudMode } from '@/libs/auth/cloud-staff';

/** What a person reads who may not do it. The owner is named in Settings, Members. */
const REFUSED: Record<Right, string> = {
  chat: 'You can only view this workspace. Its owner can change that in Settings, Members.',
  approve: 'You cannot approve ad changes in this workspace. Its owner can change that in Settings, Members.',
};

/**
 * Whether this person has the right in their workspace (core members/levels.ts), read now: a level that the owner changed counts at the
 * next request. On an install of one workspace its one person has every right. A read that fails throws.
 */
export async function mayDo(staff: StaffSession, right: Right): Promise<boolean> {
  if (!isCloudMode()) return true;
  const workspaceId = staffWorkspaceId(staff);
  return withWorkspace(workspaceId, (db) => memberHasRight(db as unknown as MembersDb, workspaceId, { userId: staff.userId }, right));
}

export async function assertRight(staff: StaffSession, right: Right): Promise<void> {
  if (await mayDo(staff, right)) return;
  throw new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: REFUSED[right] });
}

/** `requireStaffApi` for a route that writes: also with the right. libs/auth/__tests__/route-levels.test.ts lists each such route. */
export async function requireRight(right: Right): Promise<StaffCaller> {
  const staff = await requireStaffApi();
  await assertRight(staff, right);
  return staff;
}

/** For a decision on staged ad changes. In the cloud it must come from a page of this app too. */
export async function requireApproval(request: Request): Promise<StaffCaller> {
  const staff = await requireStaffApi();
  if (!isCloudMode()) return staff;
  if (!ownPageOrigin(request.headers)) throw notOwnPage();
  await assertRight(staff, 'approve');
  return staff;
}
