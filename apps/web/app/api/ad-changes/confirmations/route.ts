import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { isValidObjectId } from '@madison/core/api/database-id';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { CONFIRMS_AT_ONCE } from '@madison/core/madison/chat/ad-change-ends';
import { confirmTogether } from '@madison/core/madison/chat/confirm-together';

import { evenWhenLeft } from '@/libs/api/after-answer';
import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireApproval } from '@/libs/auth/member-level';
import { refusalOf } from '@/libs/chat/ad-change-refusal';
import { requireChatSession } from '@/libs/chat/params';

const objectId = z.string().refine(isValidObjectId, { error: 'Invalid id format' });
const bodySchema = z.object({
  sessionId: objectId,
  /** In the order to send them, parents first. `seen`: the `version` of the change that the person saw. */
  changes: z
    .array(z.object({ changeId: objectId, seen: z.string().max(100) }))
    .min(1)
    .max(CONFIRMS_AT_ONCE),
});

// Each change is read again before it is taken; that call allows 120 s.
export const maxDuration = 150;

/**
 * Confirms several ad changes that one chat staged, with one click. The people who may confirm one may confirm several. The answer says which ones
 * Madison took: she sends them alone, so the page can close, and the lists of the chat say how each one stands (chat/confirm-together.ts).
 * `oneByOne`: this Madison cannot take them together, and nothing was done.
 */
export const POST = withApiErrors('ad-changes/confirmations', async (req: NextRequest) => {
  const staff = await requireApproval(req);
  const input = await readJsonBody(req);
  const parsed = bodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const { sessionId, changes } = parsed.data;
  const { workspaceId, userId, email } = staff;
  await requireChatSession({ workspaceId, sessionId });
  const answer = await evenWhenLeft(confirmTogether({ workspaceId, sessionId, changes, user: { id: userId, email } }));
  if (answer.oneByOne) return NextResponse.json({ oneByOne: true }, { headers: NO_STORE });
  const refused = answer.refused.map(({ changeId, status, body }) => {
    const { code, message } = refusalOf({ status, body });
    return { changeId, error: message, notSent: code === ErrorCodes.TEMPORARILY_UNAVAILABLE };
  });
  return NextResponse.json({ sent: answer.sent, refused }, { status: 202, headers: NO_STORE });
});
