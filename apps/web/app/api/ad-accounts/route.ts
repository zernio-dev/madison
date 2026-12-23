import { NextResponse } from 'next/server';

import { readAccountDetails } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireOnboardingApi } from '@/libs/setup/require-setup-api';

/**
 * What Madison knows of the ad accounts it works on, for the Ad accounts page: the owner of a self-hosted Madison, or a signed-in
 * member of a workspace of the cloud. It asks Zernio nothing: the connections themselves are in `GET /api/setup`.
 */
export const GET = withApiErrors('ad-accounts', async () => {
  await requireOnboardingApi();
  return NextResponse.json({ accounts: await readAccountDetails() }, { headers: NO_STORE });
});
