import { NextResponse } from 'next/server';

import { readCheckSettings } from '@madison/core/madison/setup/check-settings';
import type { CheckSettingsAnswer } from '@madison/core/madison/setup/check-settings-contract';
import { clearSpend } from '@madison/core/madison/setup/follow-spend';

import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { requireCloudCheckSettings } from '@/libs/setup/cloud-check-settings';
import { requireSettingsChange } from '@/libs/setup/require-setup-api';

/** Clears the usual daily spend that a person set: from now on Madison works it out. Only for an owner. No alert changes. */
export const DELETE = withApiErrors('settings/checks/spend', async (request: Request) => {
  requireCloudCheckSettings();
  await requireSettingsChange(request);
  await clearSpend(await readJsonBody(request));
  const answer: CheckSettingsAnswer = { ...(await readCheckSettings()), canChange: true };
  return NextResponse.json(answer, { headers: NO_STORE });
});
