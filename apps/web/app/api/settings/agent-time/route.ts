import { NextResponse } from 'next/server';

import { readAgentTime } from '@madison/core/madison/chat/agent-backend';

import { requireStaffApi } from '@/libs/auth';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireCloudCheckSettings } from '@/libs/setup/cloud-check-settings';

/** Today's agent time of a hosted workspace: used, total, and when a new day starts. Every member reads it. */
export const GET = withApiErrors('settings/agent-time', async () => {
  requireCloudCheckSettings();
  await requireStaffApi();
  return NextResponse.json(await readAgentTime(), { headers: NO_STORE });
});
