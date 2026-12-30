import { NextResponse } from 'next/server';

import { getDb } from '@madison/core/db';
import { createAppKey, listAppKeys } from '@madison/core/madison/app-keys/app-keys';
import { newAppKeySchema } from '@madison/core/madison/app-keys/contract';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireAppKeys, requireAppKeysChange } from '@/libs/setup/app-keys-api';

/** The keys of the apps that talk to Madison, never with the key itself. */
export const GET = withApiErrors('app-keys', async () => {
  const { workspaceId } = await requireAppKeys();
  return NextResponse.json({ keys: await listAppKeys(getDb(), { workspaceId }) }, { headers: NO_STORE });
});

/** A new key of this person. This answer is the only one that has it. */
export const POST = withApiErrors('app-keys/create', async (request: Request) => {
  const { workspaceId, userId } = await requireAppKeysChange(request);
  const input = await readJsonBody(request);
  const parsed = newAppKeySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  return NextResponse.json(await createAppKey(getDb(), { workspaceId, userId, name: parsed.data.name }), {
    status: 201,
    headers: NO_STORE,
  });
});
