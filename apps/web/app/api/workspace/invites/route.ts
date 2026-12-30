import { z } from 'zod';

import { ACCESS_LEVELS } from '@madison/core/madison/members/levels';
import { createInvite, MembersError } from '@madison/core/madison/members/members';

import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { asMembersAnswer, membersCaller } from '@/libs/members';

/** A page from before the access levels sends no level: that person gets what an invite gave then. */
const Body = z.object({ email: z.string().max(320).catch(''), level: z.enum(ACCESS_LEVELS).default('chat') });

/**
 * The owner invites an email address, with the access level that the person gets. The answer holds the invite link once: Madison keeps only a hash of it,
 * and sends no email. The owner gives the link to the person, who signs in with it and that address.
 */
export const POST = withApiErrors('workspace/invites/create', async (request: Request) => {
  const caller = await membersCaller(request);
  const parsed = Body.safeParse(await readJsonBody(request));
  try {
    if (!parsed.success) throw new MembersError(parsed.error.issues.some(({ path }) => path[0] === 'level') ? 'bad-level' : 'bad-email');
    const { email, level } = parsed.data;
    const { invite, token } = await caller.inWorkspace((db) =>
      createInvite(db, { workspaceId: caller.workspaceId, inviterId: caller.userId, email, level }),
    );
    const link = new URL(`/?invite=${token}`, caller.origin!).href;
    return Response.json({ invite, link }, { status: 201, headers: NO_STORE });
  } catch (error) {
    throw asMembersAnswer(error);
  }
});
