import { z } from 'zod';

import { createInvite } from '@madison/core/madison/members/members';

import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { asMembersAnswer, membersCaller } from '@/libs/members';

const Body = z.object({ email: z.string().max(320) });

/**
 * An owner invites an email address as a member. The answer holds the invite link once: Madison keeps only a hash of it,
 * and sends no email. The owner gives the link to the person, who signs in with it and that address.
 */
export const POST = withApiErrors('workspace/invites/create', async (request: Request) => {
  const caller = await membersCaller(request);
  const parsed = Body.safeParse(await readJsonBody(request));
  try {
    const { invite, token } = await caller.inWorkspace((db) =>
      createInvite(db, { workspaceId: caller.workspaceId, inviterId: caller.userId, email: parsed.success ? parsed.data.email : '' }),
    );
    const link = new URL(`/?invite=${token}`, caller.origin!).href;
    return Response.json({ invite, link }, { status: 201, headers: NO_STORE });
  } catch (error) {
    throw asMembersAnswer(error);
  }
});
