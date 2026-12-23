import { NextResponse } from 'next/server';

import { getDb } from '@madison/core/db';
import { changeCloudModel } from '@madison/core/madison/setup/cloud-keys';

import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { cloudKeysAnswer, requireCloudKeys } from '@/libs/setup/cloud-keys-api';
import { requireSettingsChange } from '@/libs/setup/require-setup-api';

/**
 * The model that the chats and jobs of the person's hosted workspace run on: Claude, OpenAI or Gemini, each with its API key, and a
 * model id or none. Only an owner, from a page of this app. The answer has the keys' state and the model (`GET /api/settings/keys`
 * reads both). A self-hosted Madison has its own model page (404 here).
 */
export const PUT = withApiErrors('settings/model', async (request: Request) => {
  requireCloudKeys();
  await requireSettingsChange(request);
  await changeCloudModel(getDb, await readJsonBody(request));
  return NextResponse.json(await cloudKeysAnswer(), { headers: NO_STORE });
});
