import { type NextRequest, NextResponse } from 'next/server';

import { agentBackend } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { type IdSegment, parseSessionId, requireChatSession, sessionNotFound } from '@/libs/chat/params';

/**
 * The Brain step's run (ZERNIO-5033): its chat's state (`queued`, `running`, `waiting` on a card, `idle`) and the brain
 * files it staged, so the step shows them and its Approve in place, with no trip to the chat. In both modes: the chat's
 * stored events on a self-hosted Madison, the workspace's object in the cloud.
 */
export const GET = withApiErrors('setup/brain/run', async (_req: NextRequest, segment: IdSegment) => {
  const staff = await requireStaffApi();
  const sessionId = await parseSessionId(segment);
  await requireChatSession({ workspaceId: staff.workspaceId, sessionId });
  const run = await agentBackend().brainRun({ workspaceId: staff.workspaceId, sessionId });
  if (!run) throw sessionNotFound();
  return NextResponse.json(run, { headers: NO_STORE });
});
