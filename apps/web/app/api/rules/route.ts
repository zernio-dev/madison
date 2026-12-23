import { type NextRequest, NextResponse } from 'next/server';

import { logger } from '@madison/core/logger';
import { createRuleSchema, createUserRule, listUserRules } from '@madison/core/madison';

import { parseBody } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { ownsWorkspace } from '@/libs/auth/workspace-owner';
import { rulesCaller } from '@/libs/rules-caller';

/**
 * The ad rules that people made on Madison's ad accounts, on the Rules page or in Zernio. Madison's own rules are left out.
 * `canDelete` and `canChangeAds`: whether this person may delete a rule, and make, edit or turn on one that changes ads, or undo its
 * change: in the cloud, an owner of the workspace only.
 */
export const GET = withApiErrors('rules', async () => {
  const staff = await requireStaffApi();
  // A role that cannot be read keeps the list. It hides Delete, and leaves `canChangeAds` out: the page then offers all, as each write
  // checks the role again. A `false` would tell an owner that they are none.
  const owner = ownsWorkspace(staff).catch((error: unknown) => {
    logger.warn('[rules] the role of the person is not known', { error: String(error) });
    return null;
  });
  const [page, isOwner] = await Promise.all([listUserRules({ workspaceId: staff.workspaceId }), owner]);
  return NextResponse.json(
    { ...page, canDelete: isOwner === true, ...(isOwner === null ? {} : { canChangeAds: isOwner }) },
    { headers: NO_STORE },
  );
});

/** Makes a rule in Zernio, from a click of a person. A rule that changes ads is saved paused, and in the cloud only by an owner. */
export const POST = withApiErrors('rules/create', async (req: NextRequest) => {
  const staff = await requireStaffApi();
  const input = await parseBody(req, createRuleSchema);
  return NextResponse.json({ rule: await createUserRule({ caller: rulesCaller(staff), input }) }, { status: 201, headers: NO_STORE });
});
