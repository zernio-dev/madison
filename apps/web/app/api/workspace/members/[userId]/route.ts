import { removeMember } from '@madison/core/madison/members/members';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { asMembersAnswer, membersCaller } from '@/libs/members';

/** An owner removes a member from the workspace. The last owner stays. The person is signed out of it at their next request. */
export const DELETE = withApiErrors(
  'workspace/members/remove',
  async (request: Request, { params }: { params: Promise<{ userId: string }> }) => {
    const caller = await membersCaller(request);
    const { userId } = await params;
    try {
      await caller.inWorkspace((db) => removeMember(db, { workspaceId: caller.workspaceId, actorId: caller.userId, userId }));
    } catch (error) {
      throw asMembersAnswer(error);
    }
    return Response.json({ removed: userId }, { headers: NO_STORE });
  },
);
