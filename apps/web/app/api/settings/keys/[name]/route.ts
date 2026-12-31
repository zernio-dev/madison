import { NextResponse } from 'next/server';

import { getDb } from '@madison/core/db';
import { activeWorkspaceId } from '@madison/core/madison/active-workspace';
import { changeCloudKey, deleteCloudKey } from '@madison/core/madison/setup/cloud-keys';

import { firstConnection } from '@/libs/ads-tracking/report';
import { parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { cloudKeyParamsSchema, cloudKeysAnswer, requireCloudKeys } from '@/libs/setup/cloud-keys-api';
import { requireSettingsChange } from '@/libs/setup/require-setup-api';

export const maxDuration = 60;

type KeySegment = Segment<{ name: string }>;

/**
 * Checks the key that the owner pasted (`zernio`, `anthropic`, `openai` or `gemini`) with its provider, and stores it sealed in the
 * workspace of the session, in place of the one before. Only an owner, from a page of this app. The answer has the keys' state.
 */
export const PUT = withApiErrors('settings/keys', async (request: Request, segment: KeySegment) => {
  requireCloudKeys();
  await requireSettingsChange(request);
  const { name } = await parseParams(segment, cloudKeyParamsSchema);
  const connectedFirst = name === 'zernio' ? await firstConnection(request.headers, activeWorkspaceId()) : undefined;
  const { checked } = await changeCloudKey(getDb, name, await readJsonBody(request));
  connectedFirst?.();
  return NextResponse.json({ ...(await cloudKeysAnswer()), checked }, { headers: NO_STORE });
});

/** Removes the key from the workspace. Only an owner, from a page of this app. */
export const DELETE = withApiErrors('settings/keys', async (request: Request, segment: KeySegment) => {
  requireCloudKeys();
  await requireSettingsChange(request);
  const { name } = await parseParams(segment, cloudKeyParamsSchema);
  await deleteCloudKey(getDb, name);
  return NextResponse.json(await cloudKeysAnswer(), { headers: NO_STORE });
});
