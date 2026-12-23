import { NextResponse } from 'next/server';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { madisonReportParamsSchema, readReportCampaigns } from '@madison/core/madison';

import { parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/** The campaign table of a daily or weekly report, by the sweep that built it. */
export const GET = withApiErrors('reports/campaigns', async (_req: Request, segment: Segment) => {
  const staff = await requireStaffApi();
  const { id } = await parseParams(segment, madisonReportParamsSchema);
  const campaigns = await readReportCampaigns({ workspaceId: staff.workspaceId, sweepId: id });
  if (!campaigns) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'No such report', param: 'id' });
  return NextResponse.json(campaigns, { headers: NO_STORE });
});
