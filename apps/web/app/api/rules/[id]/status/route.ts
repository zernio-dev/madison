import { type NextRequest, NextResponse } from 'next/server';

import { ruleStatusSchema, setUserRuleStatus } from '@madison/core/madison';

import { parseBody, parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';
import { ruleParams } from '@/libs/rule-params';
import { rulesCaller } from '@/libs/rules-caller';

/** Turns a rule on or pauses it, from a click of a person. In the cloud only an owner turns on a rule that changes ads. */
export const POST = withApiErrors('rules/status', async (req: NextRequest, segment: Segment) => {
  const staff = await requireRight('chat');
  const { id: ruleId } = await parseParams(segment, ruleParams);
  const input = await parseBody(req, ruleStatusSchema);
  return NextResponse.json({ rule: await setUserRuleStatus({ caller: rulesCaller(staff), ruleId, input }) }, { headers: NO_STORE });
});
