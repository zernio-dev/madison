import { NextResponse } from 'next/server';

import { previewCheckSettings } from '@madison/core/madison/setup/check-settings';

import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { requireCloudCheckSettings } from '@/libs/setup/cloud-check-settings';
import { requireSettingsChange } from '@/libs/setup/require-setup-api';

/** What a save would do with Madison's own alerts at Zernio, for the question before it. Only for an owner. Nothing changes. */
export const POST = withApiErrors('settings/checks/preview', async (request: Request) => {
  requireCloudCheckSettings();
  await requireSettingsChange(request);
  return NextResponse.json(await previewCheckSettings(await readJsonBody(request)), { headers: NO_STORE });
});
