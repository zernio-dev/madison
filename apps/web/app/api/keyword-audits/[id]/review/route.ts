import { NextResponse } from 'next/server';

import { madisonKeywordAuditParamsSchema, requestKeywordAudit } from '@madison/core/madison';

import { parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';

/** Asks Madison to judge a keyword audit; answers 202 with the job that will do it. */
export const POST = withApiErrors('keyword-audits/review', async (_req: Request, segment: Segment) => {
  const staff = await requireRight('chat');
  const { id } = await parseParams(segment, madisonKeywordAuditParamsSchema);
  const { jobId } = await requestKeywordAudit({ workspaceId: staff.workspaceId, auditId: id });
  return NextResponse.json({ jobId }, { status: 202, headers: NO_STORE });
});
