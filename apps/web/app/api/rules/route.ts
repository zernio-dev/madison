import { type NextRequest, NextResponse } from 'next/server';

import { logger } from '@madison/core/logger';
import { createRuleSchema, createUserRule, listUserRules } from '@madison/core/madison';

import { parseBody } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { requireRight } from '@/libs/auth/member-level';
import { ownsWorkspace } from '@/libs/auth/workspace-owner';
import { rulesCaller } from '@/libs/rules-caller';

/**
 * The ad rules that people made on Madison's ad accounts, on the Rules page or in Zernio. Madison's own rules are left out.
 * `canDelete` and `canChangeAds`: whether this person may delete a rule, and make, edit or turn on one that changes ads: in the cloud, the
 * owner of the workspace only. The rest follows from the level of the person, which the page knows.
 */
export const GET = withApiErrors('rules', async () => {
  const staff = await requireStaffApi();
  // A role that cannot be read keeps the list. It hides Delete, and leaves `canChangeAds` out: the page then offers all, as each write
  // checks the role again. A `false` would tell an owner that they are none.
  const rights = ownsWorkspace(staff).then(
    (isOwner) => ({ canDelete: isOwner, canChangeAds: isOwner }),
    (error: unknown) => {
      logger.warn('[rules] the role of the person is not known', { error: String(error) });
      return { canDelete: false };
    },
  );
  const [page, may] = await Promise.all([listUserRules({ workspaceId: staff.workspaceId }), rights]);
  return NextResponse.json({ ...page, ...may }, { headers: NO_STORE });
});

/** Makes a rule in Zernio, from a click of a person. A rule that changes ads is saved paused, and in the cloud only by an owner. */
export const POST = withApiErrors('rules/create', async (req: NextRequest) => {
  const staff = await requireRight('chat');
  const input = await parseBody(req, createRuleSchema);
  return NextResponse.json({ rule: await createUserRule({ caller: rulesCaller(staff), input }) }, { status: 201, headers: NO_STORE });
});
