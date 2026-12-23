import { NextResponse } from 'next/server';

import { readChatCatalog } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/** What a `/` and an `@` in a message can name: the agent's commands and references, then Madison's latest records. */
export const GET = withApiErrors('chat/catalog', async () => {
  const staff = await requireStaffApi();
  return NextResponse.json(await readChatCatalog({ workspaceId: staff.workspaceId }), { headers: NO_STORE });
});
