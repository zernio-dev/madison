import { NextResponse } from 'next/server';

import { madisonAlertParamsSchema, requestReview } from '@madison/core/madison';

import { parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';

/** Asks Madison to review an alert again; answers 202 with the job that will do it. */
export const POST = withApiErrors('alerts/review', async (_req: Request, segment: Segment) => {
  const staff = await requireRight('chat');
  const { id } = await parseParams(segment, madisonAlertParamsSchema);
  const { jobId } = await requestReview({ workspaceId: staff.workspaceId, itemId: id });
  return NextResponse.json({ jobId }, { status: 202, headers: NO_STORE });
});
