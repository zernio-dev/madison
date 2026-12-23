import { NextResponse } from 'next/server';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { getDb } from '@madison/core/db';
import { readStoredEndpointKey, readStoredProviderKey } from '@madison/core/madison';

import { requireBearerSecret } from '@/libs/api/bearer';
import { parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withServiceErrors } from '@/libs/api/route';
import { selfHostedOnly } from '@/libs/api/self-hosted-only';
import { keyParamsSchema } from '@/libs/setup/model-status';
import { isSelfHosted } from '@/libs/setup/self-hosted';

/**
 * A key that the owner typed in the page (`openai`, `gemini` or `endpoint`), for the agent service: it keeps it in memory and gives
 * it only to the environment of the provider's program, when its own settings have none. Null when there is none. With the
 * Anthropic key route, the one place that gives a key out, and only to the agent's callback token. The endpoint key comes with the
 * address that it was checked at (`url`): the agent sends it there only.
 * The agent service reads the words of its 404 ("stores no key", apps/server/src/zernio-key.ts).
 */
export const GET = selfHostedOnly(
  withServiceErrors('internal/madison/provider-key', async (request: Request, segment: Segment<{ name: string }>) => {
    requireBearerSecret(request, process.env.MADISON_AGENT_CALLBACK_TOKEN);
    if (!isSelfHosted()) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'This Madison stores no key' });
    const { name } = await parseParams(segment, keyParamsSchema);
    if (name === 'endpoint') {
      const stored = await readStoredEndpointKey(getDb);
      return NextResponse.json({ key: stored?.key ?? null, url: stored?.url ?? null }, { headers: NO_STORE });
    }
    return NextResponse.json({ key: await readStoredProviderKey(getDb, name) }, { headers: NO_STORE });
  }),
);
