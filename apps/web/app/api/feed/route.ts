import { type NextRequest, NextResponse } from 'next/server';

import { listFeed, madisonPlatformQuerySchema } from '@madison/core/madison';

import { parseQuery } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/** Monitoring's overview: the sweep status, the checks, the reports and the campaigns, of one account or all. */
export const GET = withApiErrors('feed', async (req: NextRequest) => {
  const staff = await requireStaffApi();
  const { platform } = parseQuery(req, madisonPlatformQuerySchema);
  return NextResponse.json(await listFeed({ workspaceId: staff.workspaceId, platform }), { headers: NO_STORE });
});
