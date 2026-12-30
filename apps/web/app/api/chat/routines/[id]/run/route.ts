import { type NextRequest, NextResponse } from 'next/server';

import { chatRoutineRunSchema, runChatRoutine } from '@madison/core/madison';

import { afterAnswer } from '@/libs/api/after-answer';
import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';
import { type IdSegment, parseRoutineId, routineNotFound } from '@/libs/chat/params';

// A run creates the chat at madison-agentd, then sends it the routine's message: two agent calls.
export const maxDuration = 90;

/** Runs a routine by hand: a new chat named after it, owned by whoever ran it, with the routine's message as its first. */
export const POST = withApiErrors('chat/routine/run', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireRight('chat');
  const routineId = await parseRoutineId(segment);
  const input = await readJsonBody(req);
  const parsed = chatRoutineRunSchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const { dates, timeZone } = parsed.data;
  const session = await runChatRoutine({
    workspaceId: staff.workspaceId,
    routineId,
    userEmail: staff.email,
    dates,
    timeZone,
    later: afterAnswer,
  });
  if (!session) throw routineNotFound();
  return NextResponse.json({ session }, { status: 201, headers: NO_STORE });
});
