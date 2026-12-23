import { NextResponse } from 'next/server';

import { madisonAlertParamsSchema, readAlertFacts } from '@madison/core/madison';

import { parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/** The title of one alert and what a person did with it: the card that asks to change it names it so. */
export const GET = withApiErrors('alerts/read', async (_req: Request, segment: Segment) => {
  const staff = await requireStaffApi();
  const { id } = await parseParams(segment, madisonAlertParamsSchema);
  return NextResponse.json(await readAlertFacts({ workspaceId: staff.workspaceId, alertId: id }), { headers: NO_STORE });
});
