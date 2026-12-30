import { type ErrorCode, ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { withWorkspace } from '@madison/core/db/client';
import { cloudMode } from '@madison/core/madison/install-mode';
import { MembersError, type MembersDb, type MembersProblem } from '@madison/core/madison/members/members';

import { notOwnPage, ownPageOrigin } from '@/libs/api/own-page';
import { requireStaffApi } from '@/libs/auth';

/** The answer to each reason a change of the people cannot be made. */
const ANSWERS: Record<MembersProblem, { status: number; code: ErrorCode; message: string }> = {
  'not-owner': { status: 403, code: ErrorCodes.INSUFFICIENT_PERMISSIONS, message: 'Only the owner of the workspace can do this' },
  'bad-email': { status: 400, code: ErrorCodes.INVALID_FIELD_VALUE, message: 'Type one email address' },
  'already-member': { status: 409, code: ErrorCodes.INVALID_RESOURCE_STATE, message: 'This person is already a member' },
  'too-many': {
    status: 409,
    code: ErrorCodes.INVALID_RESOURCE_STATE,
    message: 'This workspace has no room for one more person. Remove a person or an open invite first',
  },
  'too-many-today': {
    status: 429,
    code: ErrorCodes.USAGE_LIMIT_REACHED,
    message: 'This workspace made many invites today. Try again tomorrow.',
  },
  'not-found': { status: 404, code: ErrorCodes.RESOURCE_NOT_FOUND, message: 'Not found' },
  expired: { status: 409, code: ErrorCodes.INVALID_RESOURCE_STATE, message: 'This invite has expired' },
  used: { status: 409, code: ErrorCodes.INVALID_RESOURCE_STATE, message: 'This invite was used or canceled' },
  unverified: { status: 403, code: ErrorCodes.INSUFFICIENT_PERMISSIONS, message: 'Open the link of the invite to join' },
  'other-email': { status: 403, code: ErrorCodes.INSUFFICIENT_PERMISSIONS, message: 'This invite is for another email address' },
  'other-workspace': { status: 409, code: ErrorCodes.INVALID_RESOURCE_STATE, message: 'You already belong to another workspace' },
  'own-used': {
    status: 409,
    code: ErrorCodes.INVALID_RESOURCE_STATE,
    message: 'Your own workspace is not empty, or Madison could not check it, so nothing was changed. Reload the page.',
  },
  'owner-level': { status: 409, code: ErrorCodes.INVALID_RESOURCE_STATE, message: 'The owner of a workspace has no access level' },
  'bad-level': { status: 400, code: ErrorCodes.INVALID_FIELD_VALUE, message: 'Choose View, Chat, or Chat and approve' },
  'last-owner': { status: 409, code: ErrorCodes.INVALID_RESOURCE_STATE, message: 'A workspace keeps at least one owner' },
};

/** A `MembersError` as the answer of a route; any other error as it is. */
export function asMembersAnswer(error: unknown): unknown {
  if (!(error instanceof MembersError)) return error;
  const { status, code, message } = ANSWERS[error.problem];
  return new ApiError({ code, status, message });
}

/** The origin of a change, which must come from a page of this app. `from` names the page in the refusal. */
export function originOfChange(change: Request, from: string): string {
  const origin = ownPageOrigin(change.headers);
  if (!origin) throw notOwnPage(`Make this change from the ${from} page`);
  return origin;
}

export type MembersCaller = {
  workspaceId: string;
  userId: string;
  /** The page's origin, for the invite link: only a change has one. */
  origin: string | null;
  /** Runs `run` in the caller's workspace: one transaction, held to it (db/client.ts › withWorkspace). */
  inWorkspace: <T>(run: (db: MembersDb) => Promise<T>) => Promise<T>;
};

/**
 * The caller of the members routes: only in a hosted Madison (a self-hosted install has one person), a signed-in member
 * of a workspace. A change must come from a page of this app (its `Origin`). Whether the caller may make it (an owner) is
 * the core's check, in the workspace's transaction.
 */
export async function membersCaller(change?: Request): Promise<MembersCaller> {
  if (!cloudMode()) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Not found' });
  const caller = await requireStaffApi();
  const origin = change ? originOfChange(change, 'Settings') : null;
  const { workspaceId, userId } = caller;
  return {
    workspaceId,
    userId,
    origin,
    inWorkspace: (run) => withWorkspace(workspaceId, (db) => run(db as unknown as MembersDb)),
  };
}
