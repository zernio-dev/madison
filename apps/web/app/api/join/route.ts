import { z } from 'zod';

import { INVITE_ID_PATTERN, INVITE_TOKEN_PATTERN, inviteIdOf } from '@madison/core/madison/members/members';

import { NO_STORE, readJsonBody, withoutWorkspace, zodToApiError } from '@/libs/api/route';
import { joiningPerson, joinInvite } from '@/libs/join';

const replaceOwn = z.boolean().default(false);
const Body = z.union([
  z.object({ inviteId: z.string().regex(INVITE_ID_PATTERN, { error: 'is not an invite' }), replaceOwn }),
  z.object({ invite: z.string().regex(INVITE_TOKEN_PATTERN, { error: 'is not an invite' }), replaceOwn }),
]);

/**
 * The signed-in person joins the workspace of an invite (the page /join): the one whose link they opened, by its token (`invite`), or one
 * that waits for them, by its id.
 */
export const POST = withoutWorkspace('join', async (request: Request) => {
  const person = await joiningPerson(request);
  const parsed = Body.safeParse(await readJsonBody(request));
  if (!parsed.success) throw zodToApiError(parsed.error);
  const { data } = parsed;
  await joinInvite(person, {
    inviteId: 'invite' in data ? inviteIdOf(data.invite) : data.inviteId,
    link: 'invite' in data,
    replaceOwn: data.replaceOwn,
  });
  return Response.json({ to: '/' }, { headers: NO_STORE });
});
