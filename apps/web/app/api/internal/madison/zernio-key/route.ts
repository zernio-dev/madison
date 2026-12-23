import { NextResponse } from 'next/server';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { getDb } from '@madison/core/db';
import { readStoredZernioKey } from '@madison/core/madison';

import { requireBearerSecret } from '@/libs/api/bearer';
import { NO_STORE, withServiceErrors } from '@/libs/api/route';
import { selfHostedOnly } from '@/libs/api/self-hosted-only';
import { isSelfHosted } from '@/libs/setup/self-hosted';

/**
 * The Zernio key that a person typed in the page, for the agent service: it has no database, and only its MCP proxy uses
 * the key. Null when there is none. A key of the settings is never in this answer. Self-hosted only: a hosted Madison reads its keys in another way.
 */
export const GET = selfHostedOnly(
  withServiceErrors('internal/madison/zernio-key', async (request: Request) => {
    requireBearerSecret(request, process.env.MADISON_AGENT_CALLBACK_TOKEN);
    if (!isSelfHosted()) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'This Madison stores no key' });
    return NextResponse.json({ key: await readStoredZernioKey(getDb) }, { headers: NO_STORE });
  }),
);
