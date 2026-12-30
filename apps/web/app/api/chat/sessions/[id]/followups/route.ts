import { type NextRequest, NextResponse } from 'next/server';

import { chatFollowupDraftSchema, createChatFollowup, listChatFollowups } from '@madison/core/madison';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { requireRight } from '@/libs/auth/member-level';
import { type IdSegment, parseSessionId, requireChatSession, sessionNotFound } from '@/libs/chat/params';

export const GET = withApiErrors('chat/session/followups', async (_req: NextRequest, segment: IdSegment) => {
  const staff = await requireStaffApi();
  const sessionId = await parseSessionId(segment);
  // A chat the workspace does not have is a 404, as for the POST, not an empty list.
  await requireChatSession({ workspaceId: staff.workspaceId, sessionId });
  return NextResponse.json(await listChatFollowups({ workspaceId: staff.workspaceId, sessionId }), { headers: NO_STORE });
});

/** A check Madison runs later in this same chat. Cancelling one deletes it like any routine, through `DELETE /routines/:id`. */
export const POST = withApiErrors('chat/session/followups/create', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireRight('chat');
  const sessionId = await parseSessionId(segment);
  const input = await readJsonBody(req);
  const parsed = chatFollowupDraftSchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const followup = await createChatFollowup({ workspaceId: staff.workspaceId, sessionId, draft: parsed.data, userEmail: staff.email });
  if (!followup) throw sessionNotFound();
  return NextResponse.json({ followup }, { status: 201, headers: NO_STORE });
});
