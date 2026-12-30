import { type NextRequest, NextResponse } from 'next/server';

import { restoreDeletedChatRoutine } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';
import { type IdSegment, parseRoutineId, routineNotFound } from '@/libs/chat/params';

/** Brings a routine back from Deleted, paused: staff resume it. 404 when it is not in Deleted. */
export const POST = withApiErrors('chat/routine/restore', async (_req: NextRequest, segment: IdSegment) => {
  const staff = await requireRight('chat');
  const routineId = await parseRoutineId(segment);
  if (!(await restoreDeletedChatRoutine({ workspaceId: staff.workspaceId, routineId }))) throw routineNotFound();
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
