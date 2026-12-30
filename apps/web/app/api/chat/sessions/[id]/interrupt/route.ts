import { type NextRequest, NextResponse } from 'next/server';

import { agentBackend } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';
import { type IdSegment, parseSessionId, requireChatSession } from '@/libs/chat/params';

export const POST = withApiErrors('chat/interrupt', async (_req: NextRequest, segment: IdSegment) => {
  const staff = await requireRight('chat');
  const sessionId = await parseSessionId(segment);
  await requireChatSession({ workspaceId: staff.workspaceId, sessionId });
  await agentBackend().interrupt({ sessionId });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
