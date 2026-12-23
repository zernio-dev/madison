import { NextResponse } from 'next/server';

import { readRuleOptions } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/** What Zernio's catalogue lets a rule hold, per ad account: the form offers nothing else. */
export const GET = withApiErrors('rules/options', async () => {
  const staff = await requireStaffApi();
  return NextResponse.json(await readRuleOptions({ workspaceId: staff.workspaceId }), { headers: NO_STORE });
});
