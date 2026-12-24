import { NextResponse } from 'next/server';

import { getDb } from '@madison/core/db';
import { closeRightBar } from '@madison/core/madison/setup/cloud-keys';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { cloudKeysAnswer, requireCloudKeys } from '@/libs/setup/cloud-keys-api';
import { requireOwnerChange } from '@/libs/setup/require-setup-api';

/**
 * This owner closes the bar that says that Madison can only view the ads, for the login that the workspace has now. Only this person does
 * not see it any more, and it changes nothing of what Madison may do. The server reads which login it is: the page names none.
 */
export const DELETE = withApiErrors('settings/zernio-login/bar', async (request: Request) => {
  requireCloudKeys();
  const { userId } = await requireOwnerChange(request);
  await closeRightBar(getDb(), userId);
  return NextResponse.json(await cloudKeysAnswer(), { headers: NO_STORE });
});
