import { cancelInvite } from '@madison/core/madison/members/members';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { asMembersAnswer, membersCaller } from '@/libs/members';

/** An owner cancels an open invite: its link no longer opens. */
export const DELETE = withApiErrors(
  'workspace/invites/cancel',
  async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
    const caller = await membersCaller(request);
    const { id } = await params;
    try {
      await caller.inWorkspace((db) => cancelInvite(db, { workspaceId: caller.workspaceId, actorId: caller.userId, inviteId: id }));
    } catch (error) {
      throw asMembersAnswer(error);
    }
    return Response.json({ canceled: id }, { headers: NO_STORE });
  },
);
