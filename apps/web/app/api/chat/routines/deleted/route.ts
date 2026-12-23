import { NextResponse } from 'next/server';

import { listDeletedChatRoutines } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { mayPurge } from '@/libs/chat/may-purge';

/** The routines in Deleted: deleted in the last 30 days, last deleted first, each with when it is removed for good. */
export const GET = withApiErrors('chat/routines/deleted', async () => {
  const staff = await requireStaffApi();
  const page = await listDeletedChatRoutines({ workspaceId: staff.workspaceId, mayPurge: await mayPurge(staff) });
  return NextResponse.json(page, { headers: NO_STORE });
});
