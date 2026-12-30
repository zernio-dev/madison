import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { isValidObjectId } from '@madison/core/api/database-id';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { dismissAdChange } from '@madison/core/madison/chat/settle-ad-changes';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireApproval } from '@/libs/auth/member-level';
import { requireChatSession } from '@/libs/chat/params';

const objectId = z.string().refine(isValidObjectId, { error: 'Invalid id format' });

/**
 * Takes a confirmed change that failed, or whose result nobody knows, out of the list of its chat, for everybody who sees it. It is a row of
 * the audit log and changes nothing in the ad account. The people who may confirm a change may do it.
 */
export const POST = withApiErrors('ad-changes/dismiss', async (req: NextRequest, segment: { params: Promise<{ changeId: string }> }) => {
  const staff = await requireApproval(req);
  const input = { ...(await segment.params), ...((await readJsonBody(req)) as object) };
  const parsed = z.object({ changeId: objectId, sessionId: objectId }).safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const { changeId, sessionId } = parsed.data;
  const { workspaceId, userId } = staff;
  await requireChatSession({ workspaceId, sessionId });
  const done = await dismissAdChange({ workspaceId, sessionId, changeId, userId });
  if (done === 'in_progress')
    throw new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'This change is still in progress.' });
  if (done === 'not_found')
    throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'This change is not in the list any more.' });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
