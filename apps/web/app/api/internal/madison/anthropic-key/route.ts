import { NextResponse } from 'next/server';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { getDb } from '@madison/core/db';
import { readStoredAnthropicKey } from '@madison/core/madison';

import { requireBearerSecret } from '@/libs/api/bearer';
import { NO_STORE, withServiceErrors } from '@/libs/api/route';
import { selfHostedOnly } from '@/libs/api/self-hosted-only';
import { isSelfHosted } from '@/libs/setup/self-hosted';

/**
 * The Anthropic API key that a person typed in the page, for the agent service: it has no database, and it puts the key in the
 * environment of Claude Code only, when its own settings have no Claude login. Null when there is none. Self-hosted
 * only: a hosted Madison reads its keys in another way. It is the one place that gives the key out, and only to the agent's callback token.
 * The agent service reads the words of its 404 ("stores no key", apps/server/src/zernio-key.ts).
 */
export const GET = selfHostedOnly(
  withServiceErrors('internal/madison/anthropic-key', async (request: Request) => {
    requireBearerSecret(request, process.env.MADISON_AGENT_CALLBACK_TOKEN);
    if (!isSelfHosted()) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'This Madison stores no key' });
    return NextResponse.json({ key: await readStoredAnthropicKey(getDb) }, { headers: NO_STORE });
  }),
);
