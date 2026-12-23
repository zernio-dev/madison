import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { listRuleChanges } from '@madison/core/madison';

import { parseQuery } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

const querySchema = z.strictObject({ cursor: z.string().min(1).max(2000).optional() });

/** What rules changed on the ad accounts, newest first. */
export const GET = withApiErrors('rules/changes', async (req: NextRequest) => {
  const staff = await requireStaffApi();
  const { cursor } = parseQuery(req, querySchema);
  return NextResponse.json(await listRuleChanges({ workspaceId: staff.workspaceId, cursor }), { headers: NO_STORE });
});
