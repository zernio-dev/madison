import { type NextRequest, NextResponse } from 'next/server';

import { decideRuleSuggestion, listRuleSuggestions, ruleSuggestionDecisionSchema } from '@madison/core/madison';

import { parseBody } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { requireRight } from '@/libs/auth/member-level';
import { rulesCaller } from '@/libs/rules-caller';

/** The starter rules Madison suggests on each ad account, with limits from the account's numbers and the reason in one line. */
export const GET = withApiErrors('rules/suggestions', async () => {
  const staff = await requireStaffApi();
  return NextResponse.json(await listRuleSuggestions({ workspaceId: staff.workspaceId }), { headers: NO_STORE });
});

/** A click on one suggestion: accept saves it in Zernio, turned on, as the form does; deny keeps it from being suggested again. */
export const POST = withApiErrors('rules/suggestions/decide', async (req: NextRequest) => {
  const staff = await requireRight('chat');
  const input = await parseBody(req, ruleSuggestionDecisionSchema);
  const { rule } = await decideRuleSuggestion({ caller: rulesCaller(staff), input });
  return NextResponse.json({ rule }, { status: rule ? 201 : 200, headers: NO_STORE });
});
