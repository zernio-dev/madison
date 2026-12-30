import { NextResponse } from 'next/server';

import { madisonSignalParamsSchema, requestSignalReview } from '@madison/core/madison';

import { parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';

/** Asks Madison to review a signal; answers 202 with the job that will do it. */
export const POST = withApiErrors('findings/review', async (_req: Request, segment: Segment) => {
  const staff = await requireRight('chat');
  const { id } = await parseParams(segment, madisonSignalParamsSchema);
  const { jobId } = await requestSignalReview({ workspaceId: staff.workspaceId, findingId: id });
  return NextResponse.json({ jobId }, { status: 202, headers: NO_STORE });
});
