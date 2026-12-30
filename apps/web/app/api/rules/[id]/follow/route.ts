import { type NextRequest, NextResponse } from 'next/server';

import { ruleFollowSchema, setUserRuleFollow } from '@madison/core/madison';

import { parseBody, parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';
import { ruleParams } from '@/libs/rule-params';

/**
 * Madison's switch for a person's rule, from a click of a person: "Madison follows this rule". It writes only Madison's database, never
 * the rule in Zernio. Switched off, the rule's open findings close.
 */
export const POST = withApiErrors('rules/follow', async (req: NextRequest, segment: Segment) => {
  const staff = await requireRight('chat');
  const { id: ruleId } = await parseParams(segment, ruleParams);
  const input = await parseBody(req, ruleFollowSchema);
  return NextResponse.json(await setUserRuleFollow({ caller: staff, ruleId, input }), { headers: NO_STORE });
});
