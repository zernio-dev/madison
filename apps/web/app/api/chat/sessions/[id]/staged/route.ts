import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { logger } from '@madison/core/logger';
import { agentBackend, brainPublished } from '@madison/core/madison';

import { BODY_LIMITS } from '@/libs/api/body';
import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { ownsWorkspace } from '@/libs/auth/workspace-owner';
import { type IdSegment, parseSessionId, requireChatSession } from '@/libs/chat/params';
import { brokeOff } from '@/libs/setup/broke-off';
import { requireStagedBrainDecision } from '@/libs/setup/require-setup-api';

const stagedDecisionBodySchema = z.object({
  decision: z.enum(['approve', 'reject']),
  /** The version of the staged set that the person saw, and from the 409 of an earlier approve (`details.conflict`) the brain's versions. */
  seen: z
    .object({ version: z.string().max(200).nullable(), files: z.record(z.string().max(1024), z.string().max(200).nullable()) })
    .optional(),
});

/**
 * Approve publishes the brain files Madison staged in this conversation (self-hosted: a commit to main; in the cloud: the
 * workspace's brain store); reject discards them. Any staff member, as on a self-hosted install; in the cloud from a page
 * of this app. There, a file that someone changed since the chat started its edit is a 409 with the file as it is now against
 * the edit; an approve with `seen` publishes over exactly those versions, and a file changed again is a 409 again. An approve is
 * refused for another set than the one in `seen`, and in the cloud for a member who is no owner when it removes files.
 */
export const POST = withApiErrors('chat/staged', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireStagedBrainDecision(req);
  const sessionId = await parseSessionId(segment);
  const input = await readJsonBody(req, BODY_LIMITS.BRAIN_CHANGE);
  const parsed = stagedDecisionBodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  await requireChatSession({ workspaceId: staff.workspaceId, sessionId });
  await agentBackend().decideStaged({
    sessionId,
    decision: parsed.data.decision,
    userEmail: staff.email,
    seen: parsed.data.seen,
    isOwner: () => ownsWorkspace(staff),
  });
  // The files are in the brain by now: a set-up that does not note it stops nobody.
  if (parsed.data.decision === 'approve')
    await brokeOff()
      .then((read) => brainPublished(sessionId, read))
      .catch(() => logger.warn('[chat/staged] the step of the brain is not kept as done'));
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
