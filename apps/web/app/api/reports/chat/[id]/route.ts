import { NextResponse } from 'next/server';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { readChatReport } from '@madison/core/madison';

import { parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { chatReportParamsSchema } from '@/libs/reports/params';

/**
 * A report Madison published in a chat, as JSON: the same row its page (`/reports/:id`) shows. 404 once its
 * conversation is deleted.
 */
export const GET = withApiErrors('reports/chat', async (_req: Request, segment: Segment) => {
  const staff = await requireStaffApi();
  const { id } = await parseParams(segment, chatReportParamsSchema);
  const report = await readChatReport({ workspaceId: staff.workspaceId, reportId: id });
  if (!report) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'No such report', param: 'id' });
  return NextResponse.json(report, { headers: NO_STORE });
});
