import { type NextRequest, NextResponse } from 'next/server';

import { clearSignals, madisonSignalsClearBodySchema } from '@madison/core/madison';

import { parseBody } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';

/** Clears signals, or brings them back; answers the ids that changed. */
export const POST = withApiErrors('findings/clear', async (req: NextRequest) => {
  const staff = await requireRight('chat');
  const { ids, cleared } = await parseBody(req, madisonSignalsClearBodySchema);
  const changed = await clearSignals({ workspaceId: staff.workspaceId, ids, cleared, actor: staff.email });
  return NextResponse.json({ ids: changed }, { headers: NO_STORE });
});
