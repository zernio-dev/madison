import { type NextRequest, NextResponse } from 'next/server';

import { chatModelChoiceSchema, chooseNewChatModel } from '@madison/core/madison';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { requireRight } from '@/libs/auth/member-level';
import { chatModelMenu } from '@/libs/chat/chat-models';

/** The models that a new chat of this person can start with, and the one it starts with now. */
export const GET = withApiErrors('chat/model', async () =>
  NextResponse.json(await chatModelMenu(await requireStaffApi()), { headers: NO_STORE }),
);

/** The next new chats of this person start with this model. The workspace's model stays. */
export const PUT = withApiErrors('chat/model', async (req: NextRequest) => {
  const staff = await requireRight('chat');
  const input = await readJsonBody(req);
  const parsed = chatModelChoiceSchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  await chooseNewChatModel({ workspaceId: staff.workspaceId, userId: staff.userId }, parsed.data);
  return NextResponse.json(await chatModelMenu(staff), { headers: NO_STORE });
});
