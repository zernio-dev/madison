import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { getDb } from '@madison/core/db/client';
import { zernioAccountOf } from '@madison/core/madison/cloud/zernio-join';
import { errorForLog } from '@madison/errors';

import { NO_STORE, withoutWorkspace } from '@/libs/api/route';
import { moveSessionsTo } from '@/libs/auth';
import { admitWithoutInvite } from '@/libs/auth/cloud-auth';
import { readAuthConfig } from '@/libs/auth/config';
import { noNewWorkspaceCode, signInErrorMessage, WAITLISTED } from '@/libs/auth/sign-in-errors';
import { joiningPerson } from '@/libs/join';
import { startZernioConnect } from '@/libs/setup/zernio-connect';
import { zernioConnectOf } from '@/libs/setup/zernio-connect-config';

const SET_UP = '/setup';

/** For a person who logs in with Zernio: their login goes on to connect the new workspace too (setup/zernio-connect.ts). */
async function connectNew(workspaceId: string, userId: string): Promise<{ url: string; cookie: string } | null> {
  try {
    const zernioUserId = await zernioAccountOf(getDb(), userId);
    const config = zernioUserId && (await zernioConnectOf(workspaceId));
    return config ? startZernioConnect(config, { workspaceId, userId, from: 'setup', login: { zernioUserId, to: SET_UP } }) : null;
  } catch (error) {
    // The workspace is there: its set-up has the button.
    console.error('[join/own] the new workspace was not connected:', errorForLog(error));
    return null;
  }
}

/** The signed-in person wants a workspace of their own, not the one of an invite (the page /join): the limits of a sign-up hold. */
export const POST = withoutWorkspace('join/own', async (request: Request) => {
  const person = await joiningPerson(request);
  const config = readAuthConfig();
  if (config.mode !== 'cloud') throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Not found' });
  const admission = await admitWithoutInvite(person, config.caps);
  if (admission.kind !== 'created' && admission.kind !== 'member' && admission.kind !== 'deleting')
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: signInErrorMessage(admission.kind === 'used' ? noNewWorkspaceCode(admission.why) : WAITLISTED)!,
    });
  await moveSessionsTo(person.id, admission.workspaceId);
  const next = admission.kind === 'created' ? await connectNew(admission.workspaceId, person.id) : null;
  if (next) return Response.json({ to: next.url }, { headers: { ...NO_STORE, 'Set-Cookie': next.cookie } });
  const to = { created: SET_UP, member: '/', deleting: '/delete-workspace' }[admission.kind];
  return Response.json({ to }, { headers: NO_STORE });
});
