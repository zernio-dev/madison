import { NextResponse } from 'next/server';

import { chooseAdAccount, forgetAdAccount, listAdAccounts } from '@madison/core/madison';
import { chooseAdAccountSchema, platformSchema } from '@madison/core/madison/setup/connect-contract';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireSettingsApi, requireSettingsChange } from '@/libs/setup/require-setup-api';

export const maxDuration = 60;

function platformOf(request: Request) {
  const parsed = platformSchema.safeParse(new URL(request.url).searchParams.get('platform'));
  if (!parsed.success) throw zodToApiError(parsed.error);
  return parsed.data;
}

/** The ad accounts a person can pick from. */
export const GET = withApiErrors('setup/ad-accounts', async (request: Request) => {
  await requireSettingsApi();
  return NextResponse.json({ adAccounts: await listAdAccounts(platformOf(request)) }, { headers: NO_STORE });
});

/** Madison works on this ad account from now on: it goes into the company's madison.yaml (in the cloud, the workspace's settings). */
export const PUT = withApiErrors('setup/ad-accounts/choose', async (request: Request) => {
  await requireSettingsChange(request);
  const input = await readJsonBody(request);
  const parsed = chooseAdAccountSchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  return NextResponse.json(await chooseAdAccount(parsed.data), { headers: NO_STORE });
});

/** Madison stops the work on the ad account of this platform. */
export const DELETE = withApiErrors('setup/ad-accounts/forget', async (request: Request) => {
  await requireSettingsChange(request);
  return NextResponse.json(await forgetAdAccount(platformOf(request)), { headers: NO_STORE });
});
