import { NextResponse } from 'next/server';

import { readRulesStatus } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireOnboardingApi } from '@/libs/setup/require-setup-api';

/**
 * Madison's own rules on each chosen ad account: being made, ready, or failed with the time of the next try. The server makes them when
 * a person chooses the ad account, and the scheduler tries again (packages/core/madison/setup/setup-rules.ts). The page only reads.
 */
export const GET = withApiErrors('setup/rules', async () => {
  await requireOnboardingApi();
  return NextResponse.json({ rules: await readRulesStatus() }, { headers: NO_STORE });
});
