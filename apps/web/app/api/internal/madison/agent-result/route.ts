import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { isValidObjectId } from '@madison/core/api/database-id';
import { applyAgentJobResult } from '@madison/core/madison';

import { requireBearerSecret } from '@/libs/api/bearer';
import { takeAccountChanges } from '@/libs/setup/take-account-changes';
import { NO_STORE, readJsonBody, withServiceErrors, zodToApiError } from '@/libs/api/route';
import { selfHostedOnly } from '@/libs/api/self-hosted-only';

// madison-agentd only says which job finished; the app reads the job back itself.
const agentResultBodySchema = z.object({
  jobId: z.string().refine(isValidObjectId, { error: 'Invalid jobId format' }),
});

// A big keyword audit result takes a while to write; the agent waits 30 s, then retries (no double apply).
export const maxDuration = 60;

/**
 * madison-agentd's callback when a job the web app asked for has finished (a review of an alert or a finding): the result
 * is read back from the agent and written to Madison's database. "Nothing applied" is a 200 with its reason, so the agent stops.
 */
export const POST = selfHostedOnly(
  withServiceErrors('internal/madison/agent-result', async (request: NextRequest) => {
    requireBearerSecret(request, process.env.MADISON_AGENT_CALLBACK_TOKEN);
    await takeAccountChanges();
    const input = await readJsonBody(request);
    const parsed = agentResultBodySchema.safeParse(input);
    if (!parsed.success) throw zodToApiError(parsed.error, { input });
    return NextResponse.json(await applyAgentJobResult({ jobId: parsed.data.jobId }), { headers: NO_STORE });
  }),
);
