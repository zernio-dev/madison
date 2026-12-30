import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { deleteUserRule, updateRuleSchema, updateUserRule } from '@madison/core/madison';

import { parseBody, parseParams, parseQuery, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';
import { ownsWorkspace } from '@/libs/auth/workspace-owner';
import { ruleParams } from '@/libs/rule-params';
import { rulesCaller } from '@/libs/rules-caller';

/** Saves a person's edit of a rule. A rule that changes ads is paused by it, and in the cloud only an owner edits one. */
export const PATCH = withApiErrors('rules/update', async (req: NextRequest, segment: Segment) => {
  const staff = await requireRight('chat');
  const { id: ruleId } = await parseParams(segment, ruleParams);
  const input = await parseBody(req, updateRuleSchema);
  return NextResponse.json({ rule: await updateUserRule({ caller: rulesCaller(staff), ruleId, input }) }, { headers: NO_STORE });
});

const deleteQuery = z.strictObject({ customerId: z.string().min(1).max(64) });

/**
 * Deletes a rule, from a click of a person, after a confirm. Zernio keeps the changes that the rule made. In the cloud only an owner
 * of the workspace deletes one, as for its keys and ad accounts; a member sees the rules, edits the ones that
 * only send alerts, and pauses any.
 */
export const DELETE = withApiErrors('rules/delete', async (req: NextRequest, segment: Segment) => {
  const staff = await requireRight('chat');
  if (!(await ownsWorkspace(staff)))
    throw new ApiError({
      code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
      status: 403,
      message: 'Only the owner of the workspace can delete a rule',
    });
  const { id: ruleId } = await parseParams(segment, ruleParams);
  const { customerId } = parseQuery(req, deleteQuery);
  await deleteUserRule({ caller: staff, ruleId, customerId });
  return NextResponse.json({ deleted: true }, { headers: NO_STORE });
});
