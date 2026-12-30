import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import {
  agentBackend,
  chatResolutionSchema,
  recordAgentApproval,
  resolveAgentRequest,
  withdrawAgentApproval,
  withdrawAgentApprovalForRequest,
} from '@madison/core/madison';
import { logger } from '@madison/core/logger';

import { BODY_LIMITS } from '@/libs/api/body';
import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';
import { type IdSegment, parseSessionId, requireChatSession } from '@/libs/chat/params';

const respondChatRequestBodySchema = z.object({
  requestId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, { error: 'Invalid requestId format' }),
  resolution: chatResolutionSchema,
});

/**
 * A staff answer to what Madison asked in the chat: a question, a permission or a plan. An Allow on one of Madison's
 * writes (routines, alerts, chats) is recorded first, for the input the card showed, so the internal agent-actions route can
 * check that a person approved that exact call (`recordAgentApproval`). If recording fails, the answer is not sent and
 * the card stays open; if the answer does not reach madison-agentd, the approval is withdrawn. A Deny withdraws any
 * unused approval for the same call before it is sent. In the cloud the answer goes to the workspace object.
 */
export const POST = withApiErrors('chat/respond', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireRight('chat');
  const sessionId = await parseSessionId(segment);
  const input = await readJsonBody(req, BODY_LIMITS.TOOL_INPUT);
  const parsed = respondChatRequestBodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  await requireChatSession({ workspaceId: staff.workspaceId, sessionId });
  const { requestId, resolution } = parsed.data;
  const answer = { sessionId, requestId, resolution, userEmail: staff.email };
  const backend = agentBackend();
  if (backend.kind === 'cloud') {
    // A cloud card is a question, a plan, or a call that the workspace object holds (Zernio's, or one of Madison's own writes). The object lets the
    // allowed call pass once itself, so no approval is recorded here.
    await backend.resolveRequest({ ...answer, userId: staff.userId });
  } else if (resolution.kind !== 'permission') {
    await resolveAgentRequest(answer);
  } else if (resolution.decision === 'deny') {
    // The Deny still goes through if this fails: it is the safe answer.
    await withdrawAgentApprovalForRequest({ workspaceId: staff.workspaceId, sessionId, requestId }).catch((error: unknown) =>
      logger.error('[madison/agent-actions] could not withdraw an approval on deny', { sessionId, requestId, error: String(error) }),
    );
    await resolveAgentRequest(answer);
  } else {
    const approval = await recordAgentApproval({
      workspaceId: staff.workspaceId,
      sessionId,
      requestId,
      approvedBy: staff.email,
      shownInput: resolution.shownInput,
    });
    try {
      await resolveAgentRequest(answer);
    } catch (error) {
      if (approval) await withdrawAgentApproval(approval).catch(() => undefined);
      throw error;
    }
  }
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
