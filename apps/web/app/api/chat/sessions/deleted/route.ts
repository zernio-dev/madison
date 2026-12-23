import { NextResponse } from 'next/server';

import { listDeletedChatSessions } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { mayPurge } from '@/libs/chat/may-purge';

/** The chats in Deleted: deleted in the last 30 days, last deleted first, each with when it is removed for good. */
export const GET = withApiErrors('chat/sessions/deleted', async () => {
  const staff = await requireStaffApi();
  const page = await listDeletedChatSessions({ workspaceId: staff.workspaceId, mayPurge: await mayPurge(staff) });
  return NextResponse.json(page, { headers: NO_STORE });
});
