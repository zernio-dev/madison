import { z } from 'zod';

import { isValidObjectId } from '@madison/core/api/database-id';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { getDb } from '@madison/core/db';
import { findChatSession } from '@madison/core/madison/repositories/chat.repository';

import { zodToApiError } from '../api/route';

/** The `[id]` segment of a chat route. Same as in Zernio's chat routes. */
export type IdSegment = { params: Promise<{ id: string }> };

const idParamsSchema = (what: string) => z.object({ id: z.string().refine(isValidObjectId, { error: `Invalid ${what} id format` }) });

async function parseIdParam({ segment, what }: { segment: IdSegment; what: string }): Promise<string> {
  const params = await segment.params;
  const parsed = idParamsSchema(what).safeParse(params);
  if (!parsed.success) throw zodToApiError(parsed.error, { input: params });
  return parsed.data.id;
}

export const parseSessionId = (segment: IdSegment) => parseIdParam({ segment, what: 'session' });
export const parseRoutineId = (segment: IdSegment) => parseIdParam({ segment, what: 'routine' });

export const sessionNotFound = () =>
  new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'This chat is not here any more.', param: 'id' });
export const routineNotFound = () =>
  new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'This routine is not here any more.', param: 'id' });

/**
 * A 404 unless the workspace has this chat. Routes that go straight to madison-agentd (stream, interrupt, respond,
 * staged) call it first: the agent knows sessions by id only, not by workspace.
 */
export async function requireChatSession({ workspaceId, sessionId }: { workspaceId: string; sessionId: string }): Promise<void> {
  if (!(await findChatSession(getDb(), { workspaceId, sessionId }))) throw sessionNotFound();
}
