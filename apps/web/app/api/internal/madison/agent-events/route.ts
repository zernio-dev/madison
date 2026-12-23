import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { isValidObjectId } from '@madison/core/api/database-id';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { agentEventSchema, ingestAgentEvents } from '@madison/core/madison';

import { requireBearerSecret } from '@/libs/api/bearer';
import { BODY_LIMITS } from '@/libs/api/body';
import { NO_STORE, readJsonBody, withServiceErrors, zodToApiError } from '@/libs/api/route';
import { selfHostedOnly } from '@/libs/api/self-hosted-only';

const agentEventsBodySchema = z
  .object({
    sessionId: z.string().refine(isValidObjectId, { error: 'Invalid sessionId format' }),
    events: z.array(agentEventSchema).max(500),
  })
  .refine((body) => body.events.every((event) => event.sessionId === body.sessionId), {
    error: 'Every event must belong to sessionId',
    path: ['events'],
  });

/**
 * madison-agentd's callback for the chats created in the web app: it stores their events and reports in Madison's
 * database and answers the last seq stored. A 404 tells madison-agentd to drop that session's backlog.
 * The token is its own secret,
 * `MADISON_AGENT_CALLBACK_TOKEN`, the value madison-agentd has as `MADISON_APP_CALLBACK_TOKEN`.
 */
export const POST = selfHostedOnly(
  withServiceErrors('internal/madison/agent-events', async (request: NextRequest) => {
    requireBearerSecret(request, process.env.MADISON_AGENT_CALLBACK_TOKEN);
    const input = await readJsonBody(request, BODY_LIMITS.AGENT_EVENTS);
    const parsed = agentEventsBodySchema.safeParse(input);
    if (!parsed.success) throw zodToApiError(parsed.error, { input });
    const { sessionId, events } = parsed.data;
    const stored = await ingestAgentEvents({ sessionId, events });
    if (!stored)
      throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Chat session not found', param: 'sessionId' });
    return NextResponse.json(stored, { headers: NO_STORE });
  }),
);
