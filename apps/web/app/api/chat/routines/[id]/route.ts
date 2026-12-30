import { type NextRequest, NextResponse } from 'next/server';

import {
  chatRoutineDraftSchema,
  chatRoutineEnabledSchema,
  purgeDeletedChatRoutine,
  removeChatRoutine,
  setChatRoutineEnabled,
  updateChatRoutine,
} from '@madison/core/madison';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';
import { requirePurge } from '@/libs/chat/may-purge';
import { type IdSegment, parseRoutineId, routineNotFound } from '@/libs/chat/params';

/** `{ enabled }` alone pauses or resumes the routine; anything else is the whole routine as the dialog saves it. */
export const PATCH = withApiErrors('chat/routine/update', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireRight('chat');
  const routineId = await parseRoutineId(segment);
  const input = await readJsonBody(req);
  const { workspaceId } = staff;
  const only = chatRoutineEnabledSchema.safeParse(input);
  const save = () => {
    if (only.success) return setChatRoutineEnabled({ workspaceId, routineId, enabled: only.data.enabled });
    const parsed = chatRoutineDraftSchema.safeParse(input);
    if (!parsed.success) throw zodToApiError(parsed.error, { input });
    return updateChatRoutine({ workspaceId, routineId, draft: parsed.data, editor: staff.email });
  };
  const routine = await save();
  if (!routine) throw routineNotFound();
  return NextResponse.json({ routine }, { headers: NO_STORE });
});

/**
 * A routine moves to Deleted for 30 days (a follow-up is cancelled for good). `?permanent=true` removes a routine that is
 * already in Deleted for good; 404 for one that is not, so nothing leaves the list for good in one step. Only the person in whose name it
 * ran, or an owner (403).
 */
export const DELETE = withApiErrors('chat/routine/delete', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireRight('chat');
  const routineId = await parseRoutineId(segment);
  const permanent = req.nextUrl.searchParams.get('permanent') === 'true';
  const done = permanent
    ? await purgeDeletedChatRoutine({ workspaceId: staff.workspaceId, routineId, allow: requirePurge(staff, 'routine') })
    : await removeChatRoutine({ workspaceId: staff.workspaceId, routineId });
  if (!done) throw routineNotFound();
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
