import { type NextRequest, NextResponse } from 'next/server';

import { agentBackend } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { type IdSegment, parseSessionId, requireChatSession } from '@/libs/chat/params';

/**
 * The runtime the chat runs on and the runtime of new chats, as madison-agentd (or the cloud's workspace object) says them: the routine dialog says when they differ,
 * since a routine's run in the chat keeps the chat's runtime. Each is null when the agent service does not say or does not answer.
 */
export const GET = withApiErrors('chat/runtime', async (_req: NextRequest, segment: IdSegment) => {
  const staff = await requireStaffApi();
  const sessionId = await parseSessionId(segment);
  await requireChatSession({ workspaceId: staff.workspaceId, sessionId });
  const { runtime, newChats } = await agentBackend().readRuntimes({ sessionId });
  return NextResponse.json({ runtime, newChats }, { headers: NO_STORE });
});
