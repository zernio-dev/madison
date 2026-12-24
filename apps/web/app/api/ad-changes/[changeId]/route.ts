import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { isValidObjectId } from '@madison/core/api/database-id';
import { ApiError } from '@madison/core/api/errors';
import { type ErrorCode, ErrorCodes } from '@madison/core/api/error-codes';
import { withWorkspace } from '@madison/core/db/client';
import { logger } from '@madison/core/logger';
import { relayedText, reportError } from '@madison/errors';
import { agentBackend } from '@madison/core/madison';
import { recordAudit } from '@madison/core/madison/audit-log';
import { confirmedChangeDetail, confirmOutcomeOf } from '@madison/core/madison/chat/pushed-changes';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { requireChatSession } from '@/libs/chat/params';
import { requireSettingsChange } from '@/libs/setup/require-setup-api';

const adChangeParamsSchema = z.object({
  changeId: z.string().refine(isValidObjectId, { error: 'Invalid changeId format' }),
});

const adChangeDecisionBodySchema = z.object({
  decision: z.enum(['approve', 'reject']),
  /** The chat that staged the change: the cloud decides only a change of that chat. The list of the chat's pushed changes needs it too. */
  sessionId: z.string().min(1).max(100).optional(),
  /** The `version` of the change that the person saw. An approve is refused without it, and when the change has another one now. */
  seen: z.string().max(100).optional(),
});

const refusalSchema = z.object({ error: z.string(), code: z.string().optional() });

/** madison-agentd's own refusal (a change already decided, a busy agent), as `agent-client.ts` relays it elsewhere. */
const agentRefusalSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const AGENT_REFUSALS: Record<string, { code: ErrorCode; status: number }> = {
  not_found: { code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404 },
  invalid_request: { code: ErrorCodes.INVALID_FIELD_VALUE, status: 400 },
  conflict: { code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409 },
  busy: { code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503 },
};

const KNOWN_CODES: readonly string[] = Object.values(ErrorCodes);
const isErrorCode = (code: string | undefined): code is ErrorCode => code !== undefined && KNOWN_CODES.includes(code);

/** "Stage it again" only where nothing was written: after any other 409 the change, or a part of it, may be on the ad network. */
const noWords = (status: number, code?: string): string => {
  if (code === ErrorCodes.CHANGE_PARTLY_APPLIED)
    return 'A part of this change is on the ad network. Check the ad account, and stage only what is missing.';
  // A create can fail halfway on the ad network, whatever the status.
  if (code === ErrorCodes.PLATFORM_API_ERROR)
    return 'A part of this change may be on the ad network. Check the ad account before you stage it again.';
  // The change stays staged, with the values of now.
  if (code === ErrorCodes.CHANGE_TARGET_CHANGED) return 'The values changed on the ad network. Look at the list and confirm it again.';
  if ([400, 404, 422].includes(status)) return 'Zernio did not accept this change. Ask Madison to stage it again.';
  if (status === 409) return 'This change may be on the ad network. Check the ad account before you stage it again.';
  if (status === 503) return 'Madison is busy. Try again in a minute.';
  if (status >= 500) return 'Zernio did not answer as expected. Check the ad account before you try again.';
  // Zernio can ask for a longer wait than a minute, and its answer does not bring that here.
  if (status === 429) return 'Zernio is busy. Try again later.';
  return 'Zernio did not accept this change. Check Zernio in Settings, and your Zernio plan.';
};

/**
 * Zernio's refusal of the decision, with its code and its words when they are a plain sentence, or madison-agentd's own refusal with
 * its status and message. Zernio's `details` (values of the object, its answer to a list) stay on the server: no page reads them.
 */
function refusalOf({ status, body }: { status: number; body: unknown }): ApiError {
  const agent = agentRefusalSchema.safeParse(body);
  const relayed = agent.success ? AGENT_REFUSALS[agent.data.error.code] : undefined;
  if (agent.success && relayed) return new ApiError({ ...relayed, message: agent.data.error.message });
  const parsed = refusalSchema.safeParse(body);
  const code = parsed.success && isErrorCode(parsed.data.code) ? parsed.data.code : ErrorCodes.INTERNAL_ERROR;
  const known = parsed.success ? { code, status } : { code, status: 502 };
  const log = (line: string) => logger.error(line);
  const where = `ad change, answer ${status}`;
  if (parsed.success)
    return new ApiError({
      ...known,
      message: relayedText({ where, said: parsed.data.error, text: noWords(status, parsed.data.code), log }),
    });
  const error = agent.success ? `${agent.data.error.code}: ${agent.data.error.message}` : 'an answer with no error in it';
  return new ApiError({
    ...known,
    message: reportError({ where, error, text: 'Madison could not decide this change. Check the ad account before you try again.', log })
      .text,
  });
}

// An approve writes to the ad network before madison-agentd answers; its call allows 120 s.
export const maxDuration = 150;

/**
 * Approve writes the staged change to the ad network; reject discards it. Only staff decide: Madison's own tools cannot.
 * Same contract as the route of this name in Zernio's app. In the cloud: only an owner of the workspace, from a page of
 * this app, and only a change of the chat named in the body (the workspace object checks it). Each decision is a row of
 * the workspace's audit log, with the change itself after a confirm that was sent (chat/pushed-changes.ts).
 */
export const POST = withApiErrors('ad-changes/decide', async (req: NextRequest, segment: { params: Promise<{ changeId: string }> }) => {
  const staff = await requireStaffApi();
  const backend = agentBackend();
  // The owner check of the settings (requireSettingsChange): a member sees the changes, an owner confirms them.
  if (backend.kind === 'cloud') await requireSettingsChange(req);
  const params = await segment.params;
  const parsedParams = adChangeParamsSchema.safeParse(params);
  if (!parsedParams.success) throw zodToApiError(parsedParams.error, { input: params });
  const input = await readJsonBody(req);
  const parsed = adChangeDecisionBodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const { changeId } = parsedParams.data;
  const { decision, sessionId, seen } = parsed.data;
  if (sessionId) await requireChatSession({ workspaceId: staff.workspaceId, sessionId });
  const answer = await backend.decideAdChange({
    sessionId: sessionId ?? null,
    changeId,
    decision,
    userEmail: staff.email,
    owner: true,
    seen,
  });
  if (answer.asked) {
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
            ...(decision === 'approve' ? { outcome: confirmOutcomeOf(answer) } : {}),
            ...(answer.change ? confirmedChangeDetail(answer.change) : {}),
          },
        }),
      );
    } catch (error) {
      logger.error(`[ad-changes/decide] the audit row was not written: ${error instanceof Error ? error.name : 'unknown'}`);
    }
  }
  if (answer.status >= 400) throw refusalOf(answer);
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
