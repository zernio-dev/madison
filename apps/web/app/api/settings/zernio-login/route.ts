import { NextResponse } from 'next/server';
import { z } from 'zod';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { countRulesOn } from '@madison/core/madison';
import { withMadisonRequest } from '@madison/core/madison/workspaces';
import { disconnectHostedLogin } from '@madison/core/madison/zernio-login/hosted-login';

import { requireStaffApi } from '@/libs/auth';
import { NO_STORE, readJsonBody, withoutWorkspace, zodToApiError } from '@/libs/api/route';
import { cloudKeysAnswer, requireCloudKeys } from '@/libs/setup/cloud-keys-api';
import { requireSettingsChange } from '@/libs/setup/require-setup-api';
import { zernioConnectOf } from '@/libs/setup/zernio-connect-config';
import { startZernioConnect } from '@/libs/setup/zernio-connect';

export const maxDuration = 60;

const startSchema = z.strictObject({ from: z.enum(['setup', 'settings']) });

/**
 * The address of Zernio's page where the owner connects this workspace, or connects it again. Only an owner, from a page of this app.
 * No workspace is open here: the way back and the disconnect write in transactions of their own.
 */
export const POST = withoutWorkspace('settings/zernio-login', async (request: Request) => {
  requireCloudKeys();
  await requireSettingsChange(request);
  const { workspaceId, userId } = await requireStaffApi();
  const input = await readJsonBody(request);
  const parsed = startSchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const config = await zernioConnectOf(workspaceId);
  if (!config) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'This Madison has no login with Zernio' });
  const { url, cookie } = startZernioConnect(config, { workspaceId, userId, from: parsed.data.from });
  return NextResponse.json({ url }, { headers: { ...NO_STORE, 'Set-Cookie': cookie } });
});

/** How many rules stay on in Zernio after a disconnect, for the question before it. An error: Madison cannot read them now. */
export const GET = withoutWorkspace('settings/zernio-login', async () => {
  requireCloudKeys();
  const { workspaceId, userId } = await requireStaffApi();
  const count = await withMadisonRequest(workspaceId, () => countRulesOn({ workspaceId }), process.env, userId);
  return NextResponse.json(count, { headers: NO_STORE });
});

/**
 * Takes the login off the workspace, ends it at Zernio, and answers with what the workspace has now. `ended` false: Zernio did not
 * confirm it, and the page tells the person where to end it. Only an owner, from a page of this app.
 */
export const DELETE = withoutWorkspace('settings/zernio-login', async (request: Request) => {
  requireCloudKeys();
  await requireSettingsChange(request);
  const { workspaceId, userId } = await requireStaffApi();
  const outcome = await disconnectHostedLogin({ workspaceId, userId, settings: process.env });
  const keys = await withMadisonRequest(workspaceId, cloudKeysAnswer, process.env, userId);
  return NextResponse.json({ ...keys, ended: outcome !== 'not-confirmed' }, { headers: NO_STORE });
});
