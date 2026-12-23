import { NextResponse } from 'next/server';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { getDb } from '@madison/core/db';
import { readModelChoice } from '@madison/core/madison';

import { requireBearerSecret } from '@/libs/api/bearer';
import { NO_STORE, withServiceErrors } from '@/libs/api/route';
import { selfHostedOnly } from '@/libs/api/self-hosted-only';
import { isSelfHosted } from '@/libs/setup/self-hosted';

/**
 * The model provider, the model and the custom endpoint that the owner chose in the page, for the agent service, which has no
 * database (`model-choice.ts` of apps/server). Claude with its default model when none is chosen. No key is in it: each comes on its
 * own route (`provider-key/[name]`). Only to the agent's callback token, and only on a self-hosted install.
 */
export const GET = selfHostedOnly(
  withServiceErrors('internal/madison/model-choice', async (request: Request) => {
    requireBearerSecret(request, process.env.MADISON_AGENT_CALLBACK_TOKEN);
    if (!isSelfHosted()) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'This Madison stores no choice' });
    return NextResponse.json({ choice: (await readModelChoice(getDb)).choice }, { headers: NO_STORE });
  }),
);
