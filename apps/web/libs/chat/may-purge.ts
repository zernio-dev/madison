import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';

import type { StaffCaller } from '@/libs/auth';
import { mayDo } from '@/libs/auth/member-level';
import { ownsWorkspace } from '@/libs/auth/workspace-owner';

type Made = { userEmail: string };

const plain = (email: string) => email.trim().toLowerCase();
const made = (staff: StaffCaller, { userEmail }: Made) => plain(userEmail) === plain(staff.email);

const WHO = { conversation: 'who made this conversation', routine: 'in whose name this routine runs' };

/**
 * Who deletes a chat or a routine in Deleted for good: the person who made it, or an owner of the workspace. A routine is of the person who
 * last changed what it does, and runs in their name (`updateChatRoutine`). An install of one workspace
 * has no members next to its owners (`ownsWorkspace`), so there each person who may log in does. Throws a 403 for anyone else.
 */
export const requirePurge = (staff: StaffCaller, what: keyof typeof WHO) => async (item: Made) => {
  if (made(staff, item) || (await ownsWorkspace(staff))) return;
  throw new ApiError({
    code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
    status: 403,
    message: `Only the person ${WHO[what]}, or the owner of the workspace, can delete it forever`,
  });
};

/**
 * The same rule for the lists of Deleted: which rows get "Delete forever". None for a person who may only view, as its route says. With no
 * answer about the role, only the person's own.
 */
export async function mayPurge(staff: StaffCaller): Promise<(item: Made) => boolean> {
  if (!(await mayDo(staff, 'chat').catch(() => true))) return () => false;
  const owner = await ownsWorkspace(staff).catch((error: unknown) => {
    logger.warn('[madison/chat] the role was not read; Deleted shows "Delete forever" only on the own rows', { error });
    return false;
  });
  return (item) => owner || made(staff, item);
}
