import { NextResponse } from 'next/server';

import { getDb } from '@madison/core/db';
import { changeProviderKey, deleteProviderKey, readProviderKeyStatus } from '@madison/core/madison';

import { parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { keyParamsSchema, readModelStatus } from '@/libs/setup/model-status';
import { requireSetupChange } from '@/libs/setup/require-setup-api';

export const maxDuration = 60;

type KeySegment = Segment<{ name: string }>;

/**
 * Checks the key that the owner pasted (`openai`, `gemini` or `endpoint`) with its provider, stores it sealed in place of the one
 * before, and has the agent service ask for it. No route sends a key back. A key of the agent's `.env` wins, so then this refuses.
 */
export const PUT = withApiErrors('setup/model/keys', async (request: Request, segment: KeySegment) => {
  await requireSetupChange(request);
  const { name } = await parseParams(segment, keyParamsSchema);
  const { canStore } = await readProviderKeyStatus(getDb, name);
  const { checked } = await changeProviderKey(getDb, name, await readJsonBody(request), { canStore });
  return NextResponse.json({ model: await readModelStatus(), checked }, { headers: NO_STORE });
});

/** Removes a stored key. A key in `.env` stays: only the file changes it. */
export const DELETE = withApiErrors('setup/model/keys', async (request: Request, segment: KeySegment) => {
  await requireSetupChange(request);
  const { name } = await parseParams(segment, keyParamsSchema);
  await deleteProviderKey(getDb, name);
  return NextResponse.json({ model: await readModelStatus() }, { headers: NO_STORE });
});
