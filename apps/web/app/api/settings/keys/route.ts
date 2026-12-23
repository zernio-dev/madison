import { NextResponse } from 'next/server';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { cloudKeysAnswer, requireCloudKeys } from '@/libs/setup/cloud-keys-api';
import { requireSettingsApi } from '@/libs/setup/require-setup-api';

/**
 * The keys of the person's hosted workspace: for each, set or not and its last 4 characters, and whether this person may
 * change them (an owner). Every member reads it. No route sends a key back. A self-hosted Madison has no such route (404).
 */
export const GET = withApiErrors('settings/keys', async () => {
  requireCloudKeys();
  await requireSettingsApi();
  return NextResponse.json(await cloudKeysAnswer(), { headers: NO_STORE });
});
