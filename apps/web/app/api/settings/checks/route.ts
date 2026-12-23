import { NextResponse } from 'next/server';

import { readCheckSettings, saveCheckSettings } from '@madison/core/madison/setup/check-settings';
import type { CheckSettingsAnswer } from '@madison/core/madison/setup/check-settings-contract';

import { requireStaffApi } from '@/libs/auth';
import { ownsWorkspace } from '@/libs/auth/workspace-owner';
import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { requireCloudCheckSettings } from '@/libs/setup/cloud-check-settings';
import { requireSettingsChange } from '@/libs/setup/require-setup-api';

/** What Madison's checks of a hosted workspace use: a member reads it, and only an owner changes it, from a page of this app. */
export const GET = withApiErrors('settings/checks', async () => {
  requireCloudCheckSettings();
  const staff = await requireStaffApi();
  const answer: CheckSettingsAnswer = { ...(await readCheckSettings()), canChange: await ownsWorkspace(staff) };
  return NextResponse.json(answer, { headers: NO_STORE });
});

/** Saves a change. Madison's own alerts at Zernio follow it first (check-settings.ts); `saved` false names the ones that are left. */
export const PATCH = withApiErrors('settings/checks', async (request: Request) => {
  requireCloudCheckSettings();
  await requireSettingsChange(request);
  return NextResponse.json(await saveCheckSettings(await readJsonBody(request)), { headers: NO_STORE });
});
