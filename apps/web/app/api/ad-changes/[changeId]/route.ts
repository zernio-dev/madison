import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { isValidObjectId } from '@madison/core/api/database-id';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { withWorkspace } from '@madison/core/db/client';
import { logger } from '@madison/core/logger';
import { agentBackend } from '@madison/core/madison';
import { recordAudit } from '@madison/core/madison/audit-log';
import {
  confirmedChangeDetail,
  confirmOutcomeOf,
  endedAsFailed,
  isUnsettled,
  jobIdOf,
  reasonText,
} from '@madison/core/madison/chat/pushed-changes';

import { evenWhenLeft } from '@/libs/api/after-answer';
import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireApproval } from '@/libs/auth/member-level';
import { refusalOf } from '@/libs/chat/ad-change-refusal';
import { requireChatSession } from '@/libs/chat/params';

const adChangeParamsSchema = z.object({
  changeId: z.string().refine(isValidObjectId, { error: 'Invalid changeId format' }),
});

const adChangeDecisionBodySchema = z.object({
  decision: z.enum(['approve', 'reject']),
  /** The chat that staged the change: the cloud decides only a change of that chat. The list of the chat's pushed changes needs it too. */
  sessionId: z.string().min(1).max(100).optional(),
  /** The `version` of the change that the person saw. An approve is refused without it, and when the change has another one now. */
  seen: z.string().max(100).optional(),
  /** Whether the page knows the answer 202 for a write that still runs. One from before gets a 504, which it never reads as done. */
  showsProgress: z.boolean().optional(),
});

// An approve waits some seconds for the ad network; its call allows 120 s.
export const maxDuration = 150;

/**
 * Approve writes the staged change to the ad network; reject discards it. Only staff decide: Madison's own tools cannot.
 * Same contract as the route of this name in Zernio's app. In the cloud: only a person who may approve (libs/auth/member-level.ts), from a page of
 * this app, and only a change of the chat named in the body (the workspace object checks it). Each decision is a row of
 * the workspace's audit log, with the change itself after a confirm that was sent (chat/pushed-changes.ts). A long write answers 202, which is
 * no error, and its end is a row of its own later (chat/settle-ad-changes.ts). Several approves of one click go together: ../confirmations.
 */
export const POST = withApiErrors('ad-changes/decide', async (req: NextRequest, segment: { params: Promise<{ changeId: string }> }) => {
  const staff = await requireApproval(req);
  const backend = agentBackend();
  const params = await segment.params;
  const parsedParams = adChangeParamsSchema.safeParse(params);
  if (!parsedParams.success) throw zodToApiError(parsedParams.error, { input: params });
  const input = await readJsonBody(req);
  const parsed = adChangeDecisionBodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const { changeId } = parsedParams.data;
  const { decision, sessionId, seen, showsProgress } = parsed.data;
  if (sessionId) await requireChatSession({ workspaceId: staff.workspaceId, sessionId });
  const decided = async (): Promise<ApiError | NextResponse | null> => {
    const answer = await backend.decideAdChange({
      sessionId: sessionId ?? null,
      changeId,
      decision,
      userEmail: staff.email,
      userId: staff.userId,
      owner: true,
      seen,
    });
    const said = confirmOutcomeOf(answer);
    const outcome = said === 'failed' && isUnsettled(answer) ? 'unknown' : said;
    const isRunning = decision === 'approve' && outcome === 'in_progress';
    // Zernio took it and writes it: no error, so no error id and no line in the log.
    const refusedAs = answer.status < 400 || (isRunning && showsProgress) ? null : refusalOf(answer);
    // Zernio has this code too. For the page it is the one of a confirm that was held back, and `change` says that this one was sent.
    const refused =
      refusedAs?.code === ErrorCodes.TEMPORARILY_UNAVAILABLE && answer.change
        ? new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: refusedAs.status, message: refusedAs.message })
        : refusedAs;
    if (!answer.asked) return refused;
    const jobId = jobIdOf(answer.body);
    // Zernio was asked: the row says what came of it, refused or not. A row that fails to write does not undo a
    // decision that may already be on the ad network, so the answer still goes back as it came.
    try {
      await withWorkspace(staff.workspaceId, (db) =>
        recordAudit(db, {
          workspaceId: staff.workspaceId,
          action: 'ad_change.decided',
          actorUserId: staff.userId,
          detail: {
            changeId,
            decision,
            chatId: sessionId ?? null,
            status: answer.status,
            ...(decision === 'approve' ? { outcome } : {}),
            ...(decision === 'approve' && jobId ? { jobId } : {}),
            ...(decision === 'approve' && refused && outcome === 'failed' && endedAsFailed(answer)
              ? { reason: reasonText(refused.message) }
              : {}),
            ...(answer.change ? confirmedChangeDetail(answer.change) : {}),
          },
        }),
      );
    } catch (error) {
      logger.error(`[ad-changes/decide] the audit row was not written: ${error instanceof Error ? error.name : 'unknown'}`);
    }
    return isRunning && showsProgress ? NextResponse.json({ inProgress: true }, { status: 202, headers: NO_STORE }) : refused;
  };
  // The row is written also when the person closes the page: the change may be on the ad network then.
  const refusal = await evenWhenLeft(decided());
  if (refusal instanceof ApiError) throw refusal;
  if (refusal) return refusal;
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
