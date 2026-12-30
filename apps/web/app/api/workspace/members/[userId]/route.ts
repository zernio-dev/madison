import { z } from 'zod';

import { ACCESS_LEVELS } from '@madison/core/madison/members/levels';
import { MembersError, removeMember, setLevel } from '@madison/core/madison/members/members';

import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { asMembersAnswer, membersCaller } from '@/libs/members';

const Body = z.object({ level: z.enum(ACCESS_LEVELS) });

/** The owner sets the access level of a teammate. It counts at that person's next action. */
export const PATCH = withApiErrors(
  'workspace/members/level',
  async (request: Request, { params }: { params: Promise<{ userId: string }> }) => {
    const caller = await membersCaller(request);
    const { userId } = await params;
    const parsed = Body.safeParse(await readJsonBody(request));
    try {
      if (!parsed.success) throw new MembersError('bad-level');
      const { level } = parsed.data;
      await caller.inWorkspace((db) => setLevel(db, { workspaceId: caller.workspaceId, actorId: caller.userId, userId, level }));
      return Response.json({ userId, level }, { headers: NO_STORE });
    } catch (error) {
      throw asMembersAnswer(error);
    }
  },
);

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
