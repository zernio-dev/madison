import { type NextRequest, NextResponse } from 'next/server';

import { dismissStreamItems, madisonStreamDismissBodySchema } from '@madison/core/madison';

import { parseBody } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/** Clears feed items from the stream, or brings them back; answers the ids that changed. */
export const POST = withApiErrors('stream/dismiss', async (req: NextRequest) => {
  const staff = await requireStaffApi();
  const { ids, dismissed } = await parseBody(req, madisonStreamDismissBodySchema);
  const changed = await dismissStreamItems({ workspaceId: staff.workspaceId, ids, dismissed, actor: staff.email });
  return NextResponse.json({ ids: changed }, { headers: NO_STORE });
});
