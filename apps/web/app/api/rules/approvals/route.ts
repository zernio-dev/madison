import { NextResponse } from 'next/server';

import { listRuleApprovals } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { mayDo } from '@/libs/auth/member-level';

/** The changes that rules hold until an approver decides, and whether the signed-in person is one. */
export const GET = withApiErrors('rules/approvals', async () => {
  const staff = await requireStaffApi();
  return NextResponse.json(await listRuleApprovals({ caller: staff, mayApprove: await mayDo(staff, 'approve') }), { headers: NO_STORE });
});
