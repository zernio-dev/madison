import { NextResponse } from 'next/server';

import { listRoutineCampaigns } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/** The campaigns a routine's scope can name, per watched ad account. */
export const GET = withApiErrors('chat/routines/campaigns', async () => {
  const staff = await requireStaffApi();
  return NextResponse.json(await listRoutineCampaigns({ workspaceId: staff.workspaceId }), { headers: NO_STORE });
});
