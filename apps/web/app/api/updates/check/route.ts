import { NextResponse } from 'next/server';

import { checkForUpdate, readUpdates } from '@madison/core/madison/updates/updates';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireSetupChange } from '@/libs/setup/require-setup-api';

/** The check of the day, from an open page of the owner: at most one request to GitHub in 24 hours, and none while it is off. */
export const POST = withApiErrors('updates/check', async (request: Request) => {
  await requireSetupChange(request);
  await checkForUpdate();
  return NextResponse.json(await readUpdates(), { headers: NO_STORE });
});
