import { type NextRequest, NextResponse } from 'next/server';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { madisonCampaignParamsSchema, madisonPlatformQuerySchema, readCampaign } from '@madison/core/madison';

import { parseParams, parseQuery, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/** The campaign sheet: what Madison knows of one campaign, on the account the query names. */
export const GET = withApiErrors('campaigns/detail', async (req: NextRequest, segment: Segment) => {
  const staff = await requireStaffApi();
  const { id } = await parseParams(segment, madisonCampaignParamsSchema);
  const { platform } = parseQuery(req, madisonPlatformQuerySchema);
  const campaign = await readCampaign({ workspaceId: staff.workspaceId, campaignId: id, platform });
  if (!campaign)
    throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Madison has nothing on this campaign', param: 'id' });
  return NextResponse.json(campaign, { headers: NO_STORE });
});
