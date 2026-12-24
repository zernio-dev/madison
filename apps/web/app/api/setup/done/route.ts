import { NextResponse } from 'next/server';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { logger } from '@madison/core/logger';
import { CHOOSE_AD_ACCOUNT, NOT_CONNECTED } from '@madison/core/madison/setup/connect-contract';
import {
  hasAdAccountToChoose,
  hasWorkingAdAccount,
  markSetupDone,
  mayFinish,
  readSetup,
  readStoryRecord,
  requestSweep,
  startFirstChecks,
  storyOf,
} from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { requireOnboardingChange } from '@/libs/setup/require-setup-api';

/**
 * The person pressed "Open Madison" on the last step: from now on the app is open (libs/setup/setup-gate.ts). Refused while something
 * that Madison needs is missing: Zernio, and an ad account when the person has one to choose. A model comes later. The first press
 * starts the first hourly check, so that Monitoring is not empty until the next hour.
 */
export const POST = withApiErrors('setup/done', async (request: Request) => {
  await requireOnboardingChange(request);
  const [live, record] = await Promise.all([readSetup(undefined, 'states'), readStoryRecord()]);
  const story = storyOf({ record, live });
  const works = hasWorkingAdAccount(live.ads);
  if (!mayFinish(story))
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: 'The set-up is not finished: connect Zernio and choose an ad account first.',
      details: { reason: NOT_CONNECTED },
    });
  // One came after the step that went on without: the page opens that step again.
  if (!works && (await hasAdAccountToChoose(live.ads)))
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: 'Choose an ad account first.',
      details: { reason: CHOOSE_AD_ACCOUNT },
    });
  const first = await markSetupDone();
  // The queue takes it at once. The step before can have asked for it already.
  if (first && works && isCloudMode()) await startFirstChecks();
  // A self-hosted scheduler answers when the check has ended, minutes later: nobody waits for that.
  else if (first && works)
    void requestSweep({ kind: 'hourly' }).catch((error: unknown) => {
      logger.warn('[setup/done] the first check did not start: the next hour runs it', { error: String(error) });
    });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
