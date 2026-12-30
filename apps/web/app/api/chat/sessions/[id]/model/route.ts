import { type NextRequest, NextResponse } from 'next/server';

import { chatModelChoiceSchema, setChatModel } from '@madison/core/madison';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { requireRight } from '@/libs/auth/member-level';
import { chatModelMenu } from '@/libs/chat/chat-models';
import { type IdSegment, parseSessionId, requireChatSession, sessionNotFound } from '@/libs/chat/params';

/** The models that this chat can run on, and the one it runs on from its next message. */
export const GET = withApiErrors('chat/session-model', async (_req: NextRequest, segment: IdSegment) => {
  const staff = await requireStaffApi();
  const sessionId = await parseSessionId(segment);
  await requireChatSession({ workspaceId: staff.workspaceId, sessionId });
  return NextResponse.json(await chatModelMenu(staff, sessionId), { headers: NO_STORE });
});

/** Changes the model of this chat from its next message on. An answer that runs now ends on the model it has. */
export const POST = withApiErrors('chat/session-model', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireRight('chat');
  const sessionId = await parseSessionId(segment);
  const input = await readJsonBody(req);
  const parsed = chatModelChoiceSchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const { workspaceId, userId } = staff;
  if (!(await setChatModel({ workspaceId, userId, sessionId, choice: parsed.data }))) throw sessionNotFound();
  return NextResponse.json(await chatModelMenu(staff, sessionId), { headers: NO_STORE });
});
