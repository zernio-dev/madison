import { type NextRequest, NextResponse } from 'next/server';

import { approvalDecisionSchema, decideApproval } from '@madison/core/madison';

import { parseBody, parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';
import { approvalParams } from '@/libs/rule-params';

/** An approval waits for the job that makes the changes. */
export const maxDuration = 240;

/** Approves or rejects the held changes of a rule, from a click of an approver that the rule names and who may approve ad changes. */
export const POST = withApiErrors('rules/decide', async (req: NextRequest, segment: Segment<{ id: string; approvalId: string }>) => {
  const staff = await requireRight('approve');
  const { id: ruleId, approvalId } = await parseParams(segment, approvalParams);
  const input = await parseBody(req, approvalDecisionSchema);
  return NextResponse.json(await decideApproval({ caller: staff, ruleId, approvalId, input }), { headers: NO_STORE });
});
