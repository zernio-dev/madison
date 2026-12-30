import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { isValidObjectId } from '@madison/core/api/database-id';
import { stopWaiting } from '@madison/core/madison/chat/confirm-together';

import { evenWhenLeft } from '@/libs/api/after-answer';
import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireApproval } from '@/libs/auth/member-level';
import { requireChatSession } from '@/libs/chat/params';

const bodySchema = z.object({ sessionId: z.string().refine(isValidObjectId, { error: 'Invalid sessionId format' }) });

/**
 * Takes back the confirmed ad changes of a chat that Madison did not send yet: they are staged as before. Those that Zernio has go on. The people
 * who may confirm a change may do it.
 */
export const POST = withApiErrors('ad-changes/stop', async (req: NextRequest) => {
  const { workspaceId } = await requireApproval(req);
  const input = await readJsonBody(req);
  const parsed = bodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const { sessionId } = parsed.data;
  await requireChatSession({ workspaceId, sessionId });
  return NextResponse.json({ stopped: await evenWhenLeft(stopWaiting({ workspaceId, sessionId })) }, { headers: NO_STORE });
});
