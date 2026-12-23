import { type NextRequest, NextResponse } from 'next/server';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import {
  AGENT_ACTION_WRITES,
  agentActionRequestSchema,
  claimAgentApproval,
  findAgentActionChat,
  logAgentActionRefused,
  runAgentAction,
} from '@madison/core/madison';

import { afterAnswer } from '@/libs/api/after-answer';
import { requireBearerSecret } from '@/libs/api/bearer';
import { takeAccountChanges } from '@/libs/setup/take-account-changes';
import { BODY_LIMITS } from '@/libs/api/body';
import { NO_STORE, readJsonBody, withServiceErrors, zodToApiError } from '@/libs/api/route';
import { selfHostedOnly } from '@/libs/api/self-hosted-only';
import { isAllowedEmail } from '@/libs/auth/staff';

// A review request waits for madison-agentd to take the job. launch_chat waits for it to open a chat (20 s) and accept
// the first message (60 s, as the staff messages route allows), and when that fails, to close the chat (20 s) on its way
// to Deleted. madison-agentd waits longer than this for the answer.
export const maxDuration = 120;

/**
 * A Madison tool call that reads or changes what staff edit in the UI (routines, alerts, chats), made in a chat for the staff
 * member whose words the turn follows (any staff member may write in any chat), else for the chat's owner;
 * never for anyone else. madison-agentd posts here with its callback token; who it acts for comes from Madison's own
 * database, never from the request. A chat the database does not have, or a deleted one, is a 404; someone who is not
 * staff a 403; a message not stored yet, or a write in a scheduled, unattended run, a 409. A write also needs the
 * approval a staff member gave on its card, recorded by the web app's own respond route and used up here (403 without
 * one), so the callback token alone cannot write. Each tool then runs the staff route's own schema and service, and
 * every call, refused or done, is logged for audit (`@madison/core/madison/agent-actions`).
 */
export const POST = selfHostedOnly(
  withServiceErrors('internal/madison/agent-actions', async (request: NextRequest) => {
    try {
      requireBearerSecret(request, process.env.MADISON_AGENT_CALLBACK_TOKEN);
      await takeAccountChanges();
    } catch (error) {
      logAgentActionRefused({
        tool: null,
        sessionId: null,
        status: error instanceof ApiError ? error.status : 401,
        reason: error instanceof Error ? error.message : 'unauthorized',
      });
      throw error;
    }
    const input = await readJsonBody(request, BODY_LIMITS.TOOL_INPUT).catch((error: unknown) => {
      logAgentActionRefused({
        tool: null,
        sessionId: null,
        status: error instanceof ApiError ? error.status : 400,
        reason: error instanceof Error ? error.message : 'unreadable body',
      });
      throw error;
    });
    const parsed = agentActionRequestSchema.safeParse(input);
    if (!parsed.success) {
      const error = zodToApiError(parsed.error, { input });
      const body = (input ?? {}) as { tool?: unknown; sessionId?: unknown };
      logAgentActionRefused({
        tool: typeof body.tool === 'string' ? body.tool.slice(0, 64) : null,
        sessionId: typeof body.sessionId === 'string' ? body.sessionId.slice(0, 64) : null,
        status: error.status,
        reason: error.message,
      });
      throw error;
    }
    const { sessionId, messageSeq, wordsSeq, toolUseId, tool, input: toolInput } = parsed.data;
    const chat = await findAgentActionChat({ sessionId, messageSeq, wordsSeq });
    const staffEmail = chat ? (chat.senderEmail ?? chat.userEmail) : null;
    const refuse = (error: ApiError) => {
      logAgentActionRefused({
        tool,
        sessionId,
        staffEmail,
        ownerEmail: chat?.userEmail ?? null,
        status: error.status,
        reason: error.message,
      });
      return error;
    };
    if (!chat || !staffEmail)
      throw refuse(
        new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Chat session not found', param: 'sessionId' }),
      );
    if (!chat.synced) {
      throw refuse(
        new ApiError({
          code: ErrorCodes.INVALID_RESOURCE_STATE,
          status: 409,
          message: 'The message this turn answers has not reached the web app yet: try again in a few seconds',
        }),
      );
    }
    if (!isAllowedEmail(staffEmail)) {
      throw refuse(
        new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: `${staffEmail} may not use this Madison` }),
      );
    }
    const write = AGENT_ACTION_WRITES.includes(tool);
    if (chat.unattended && write) {
      throw refuse(
        new ApiError({
          code: ErrorCodes.INVALID_RESOURCE_STATE,
          status: 409,
          message: `${tool} is not available in a scheduled routine run: nobody is watching to confirm it`,
        }),
      );
    }
    let approvedBy: string | undefined;
    if (write) {
      try {
        approvedBy = await claimAgentApproval({ workspaceId: chat.workspaceId, sessionId, toolUseId, tool, input: toolInput });
      } catch (error) {
        throw error instanceof ApiError ? refuse(error) : error;
      }
    }
    const caller = {
      workspaceId: chat.workspaceId,
      sessionId,
      staffEmail,
      ownerEmail: chat.userEmail,
      later: afterAnswer,
      ...(approvedBy ? { approvedBy } : {}),
    };
    const result = await runAgentAction({ caller, request: { tool, input: toolInput } });
    return NextResponse.json({ result }, { headers: NO_STORE });
  }),
);
