import { type NextRequest, NextResponse } from 'next/server';

import { chatRoutineDraftSchema, createChatRoutine, listChatRoutines } from '@madison/core/madison';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { requireRight } from '@/libs/auth/member-level';

export const GET = withApiErrors('chat/routines', async () => {
  const staff = await requireStaffApi();
  return NextResponse.json(await listChatRoutines({ workspaceId: staff.workspaceId }), { headers: NO_STORE });
});

export const POST = withApiErrors('chat/routines/create', async (req: NextRequest) => {
  const staff = await requireRight('chat');
  const input = await readJsonBody(req);
  const parsed = chatRoutineDraftSchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const routine = await createChatRoutine({ workspaceId: staff.workspaceId, draft: parsed.data, userEmail: staff.email });
  return NextResponse.json({ routine }, { status: 201, headers: NO_STORE });
});
