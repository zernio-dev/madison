import { NextResponse } from 'next/server';
import { z } from 'zod';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { withWorkspace } from '@madison/core/db/client';
import { countRulesOn } from '@madison/core/madison';
import {
  ZERNIO_CONNECT_PATHS,
  ZERNIO_CONNECT_WISHES,
  type ZernioConnectFrom,
  type ZernioConnectWish,
} from '@madison/core/madison/setup/cloud-keys-contract';
import { withMadisonRequest } from '@madison/core/madison/workspaces';
import { disconnectHostedLogin } from '@madison/core/madison/zernio-login/hosted-login';
import { readZernioLoginStatus } from '@madison/core/madison/zernio-login/login';

import { requireStaffApi } from '@/libs/auth';
import { NO_STORE, readJsonBody, withoutWorkspace, zodToApiError } from '@/libs/api/route';
import { cloudKeysAnswer, requireCloudKeys } from '@/libs/setup/cloud-keys-api';
import { requireOwnerChange } from '@/libs/setup/require-setup-api';
import { zernioConnectOf } from '@/libs/setup/zernio-connect-config';
import { startZernioConnect } from '@/libs/setup/zernio-connect';

export const maxDuration = 60;

const startSchema = z.strictObject({
  from: z.enum(Object.keys(ZERNIO_CONNECT_PATHS) as [ZernioConnectFrom, ...ZernioConnectFrom[]]),
  wish: z.enum(ZERNIO_CONNECT_WISHES).default('connect'),
});

/** Nothing rises by itself: while "Read only" is chosen, any button but "Allow changes" asks Zernio only for reading. */
async function readsOnly(workspaceId: string, wish: ZernioConnectWish): Promise<boolean> {
  if (wish !== 'connect') return wish === 'read-only';
  return (await withWorkspace(workspaceId, (db) => readZernioLoginStatus(db, workspaceId, process.env))).readOnlyChosen;
}

/**
 * The address of Zernio's page where the owner connects this workspace, or connects it again. Only an owner, from a page of this app.
 * No workspace is open here: the way back and the disconnect write in transactions of their own.
 */
export const POST = withoutWorkspace('settings/zernio-login', async (request: Request) => {
  requireCloudKeys();
  const { workspaceId, userId } = await requireOwnerChange(request);
  const input = await readJsonBody(request);
  const parsed = startSchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const config = await zernioConnectOf(workspaceId);
  if (!config) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'This Madison has no login with Zernio' });
  const { from, wish } = parsed.data;
  const { url, cookie } = startZernioConnect(config, { workspaceId, userId, from, wish, readsOnly: await readsOnly(workspaceId, wish) });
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
  const { workspaceId, userId } = await requireOwnerChange(request);
  const outcome = await disconnectHostedLogin({ workspaceId, userId, settings: process.env });
  const keys = await withMadisonRequest(workspaceId, cloudKeysAnswer, process.env, userId);
  return NextResponse.json({ ...keys, ended: outcome !== 'not-confirmed' }, { headers: NO_STORE });
});
