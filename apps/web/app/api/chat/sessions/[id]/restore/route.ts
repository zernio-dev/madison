import { type NextRequest, NextResponse } from 'next/server';

import { restoreDeletedChatSession } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';
import { type IdSegment, parseSessionId, sessionNotFound } from '@/libs/chat/params';

/** Brings a chat back from Deleted with its messages, reports and staged edits; 404 when it is not in Deleted. */
export const POST = withApiErrors('chat/session/restore', async (_req: NextRequest, segment: IdSegment) => {
  const staff = await requireRight('chat');
  const sessionId = await parseSessionId(segment);
  if (!(await restoreDeletedChatSession({ workspaceId: staff.workspaceId, sessionId }))) throw sessionNotFound();
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
