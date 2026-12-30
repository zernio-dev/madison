import { NextResponse } from 'next/server';
import { z } from 'zod';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { getDb } from '@madison/core/db';
import { removeAppKey } from '@madison/core/madison/app-keys/app-keys';

import { parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireAppKeysChange } from '@/libs/setup/app-keys-api';

const paramsSchema = z.object({ id: z.string().regex(/^[a-f0-9]{24}$/, 'This is no id of a key') });

/** Removes a key: the app that has it gets no answer from now on. */
export const DELETE = withApiErrors('app-keys/remove', async (request: Request, segment: Segment) => {
  const { workspaceId } = await requireAppKeysChange(request);
  const { id } = await parseParams(segment, paramsSchema);
  if (!(await removeAppKey(getDb(), { workspaceId, id })))
    throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'This key is gone already' });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
