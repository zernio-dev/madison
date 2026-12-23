import { listPeople, signInWaysOf } from '@madison/core/madison/members/members';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { cloudSignIn } from '@/libs/auth/config';
import { asMembersAnswer, membersCaller } from '@/libs/members';

/**
 * The members of the caller's workspace and its open invites, for the Members section of Settings. Any member may read them. An owner
 * also reads how each one has signed in, once there is more than Google (MADISON_SIGN_IN).
 */
export const GET = withApiErrors('workspace/members', async () => {
  const caller = await membersCaller();
  try {
    const people = await caller.inWorkspace(async (db) => {
      const found = await listPeople(db, caller.workspaceId, caller.userId);
      if (found.you !== 'owner' || cloudSignIn() === 'google') return found;
      const ways = await signInWaysOf(db, caller.workspaceId);
      return { ...found, members: found.members.map((member) => ({ ...member, signedInWith: ways.get(member.userId) ?? [] })) };
    });
    return Response.json({ ...people, me: caller.userId }, { headers: NO_STORE });
  } catch (error) {
    throw asMembersAnswer(error);
  }
});
