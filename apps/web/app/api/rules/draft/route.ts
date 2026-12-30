import { type NextRequest, NextResponse } from 'next/server';

import { draftRuleFromWords, ruleFromWordsSchema } from '@madison/core/madison';

import { parseBody } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';

/**
 * A rule from a person's words on one ad account: Madison's agent writes one draft in a short run with no tools, and the answer is the
 * draft for the form with its reason, or one line that says why there is none. Nothing is saved: `POST /api/rules` saves it.
 */
export const POST = withApiErrors('rules/draft', async (req: NextRequest) => {
  const staff = await requireRight('chat');
  const input = await parseBody(req, ruleFromWordsSchema);
  return NextResponse.json(await draftRuleFromWords({ caller: staff, input }), { headers: NO_STORE });
});
