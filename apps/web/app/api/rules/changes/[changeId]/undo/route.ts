import { type NextRequest, NextResponse } from 'next/server';

import { undoChangeSchema, undoRuleChange } from '@madison/core/madison';

import { parseBody, parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';
import { changeParams } from '@/libs/rule-params';
import { rulesCaller } from '@/libs/rules-caller';

/** Five reads of the log and then the undo, each at its own time limit. */
export const maxDuration = 300;

/** Puts back one change that a rule made, from a click of a person. It changes the live ad: in the cloud a person who may approve does it. */
export const POST = withApiErrors('rules/undo', async (req: NextRequest, segment: Segment<{ changeId: string }>) => {
  const staff = await requireRight('approve');
  const { changeId } = await parseParams(segment, changeParams);
  const input = await parseBody(req, undoChangeSchema);
  return NextResponse.json(await undoRuleChange({ caller: rulesCaller(staff), changeId, input }), { headers: NO_STORE });
});
