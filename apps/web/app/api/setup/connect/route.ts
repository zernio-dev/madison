import { NextResponse } from 'next/server';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { logger } from '@madison/core/logger';
import { readAdsLogin, startAdsLogin } from '@madison/core/madison';
import { CONNECT_RETURN_PATHS, connectStateSchema, refusalWordsOf, startConnectSchema } from '@madison/core/madison/setup/connect-contract';

import { requireStaffApi } from '@/libs/auth';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { readAuthConfig } from '@/libs/auth/config';
import { isLoopbackHost } from '@/libs/auth/local-request';
import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import {
  CLOUD_CONNECT_COOKIE,
  CLOUD_CONNECT_MAX_AGE_S,
  CLOUD_CONNECT_PATH,
  newConnectState,
  openCloudConnect,
  recallConnect,
  rememberConnect,
  sealCloudConnect,
} from '@/libs/setup/pending-connects';
import { requireSettingsChange, requireSetupApi, requireSetupChange } from '@/libs/setup/require-setup-api';

export const maxDuration = 60;

/**
 * Where Zernio sends the person after the login: a page of this Madison, on the address that the person is using now and that
 * `requireSetupChange` has shown to be this app's own (the request's Origin is its Host). Local sign-in only answers this computer, so
 * the address must also be a loopback one. The path is one of two fixed ones: nothing from the page decides where the person lands.
 */
function returnUrlOf(origin: string, from: keyof typeof CONNECT_RETURN_PATHS, state: string): string {
  const { protocol, host } = new URL(origin);
  if (!/^https?:$/.test(protocol) || !isLoopbackHost(host)) {
    throw new ApiError({
      code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
      status: 403,
      message: 'Open Madison on this computer (127.0.0.1 or localhost) to connect an ad platform',
    });
  }
  const url = new URL(CONNECT_RETURN_PATHS[from], `${protocol}//${host}`);
  url.searchParams.set('connect', state);
  return url.toString();
}

/**
 * The cloud app's own address and the secret that signs its cookies. The way back goes to this address only: never one from the
 * request or the page.
 */
function cloudAuth(): { baseUrl: string; secret: string } {
  const auth = readAuthConfig();
  if (auth.mode !== 'cloud') throw new Error('The cloud app has no cloud login settings');
  return { baseUrl: auth.baseUrl, secret: auth.secret };
}

function cloudReturnUrlOf(baseUrl: string, from: keyof typeof CONNECT_RETURN_PATHS, state: string): string {
  const url = new URL(CONNECT_RETURN_PATHS[from], new URL(baseUrl).origin);
  url.searchParams.set('connect', state);
  return url.toString();
}

/** How many logins start, and how many come back with a result. The platform only: no person, workspace, address or state. */
const logStart = (platform: string) => logger.info('[setup/connect] the login of an ad platform starts', { platform });
const logReturn = (platform: string, status: string, last: boolean) => {
  if (status === 'pending' && !last) return;
  logger.info('[setup/connect] back from the login of an ad platform', {
    platform,
    outcome: status === 'pending' ? 'no result' : 'result',
  });
};

const cookieOptions = (baseUrl: string) => ({
  httpOnly: true,
  secure: new URL(baseUrl).protocol === 'https:',
  sameSite: 'strict' as const,
  path: CLOUD_CONNECT_PATH,
});

/**
 * The link of the login of an ad platform in Zernio, for the signed-in owner, to open in a browser. Zernio's own page does the
 * login and sends the person back to Madison. An agent that sets Madison up gives this link to the person (AGENTS.md). In the cloud,
 * an owner of the workspace starts it, the Zernio key is the workspace's, and the login waits in a signed cookie (pending-connects.ts).
 */
export const POST = withApiErrors('setup/connect', async (request: Request) => {
  const cloud = isCloudMode();
  const origin = cloud ? await requireSettingsChange(request) : await requireSetupChange(request);
  const input = await readJsonBody(request);
  const parsed = startConnectSchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const { platform, from } = parsed.data;
  const state = newConnectState();
  if (!cloud) {
    const { url, connectionId } = await startAdsLogin(platform, returnUrlOf(origin, from, state));
    rememberConnect(state, platform, connectionId);
    logStart(platform);
    return NextResponse.json({ url, state }, { headers: NO_STORE });
  }
  const { workspaceId, userId } = await requireStaffApi();
  const { baseUrl, secret } = cloudAuth();
  const { url, connectionId } = await startAdsLogin(platform, cloudReturnUrlOf(baseUrl, from, state));
  logStart(platform);
  const response = NextResponse.json({ url, state }, { headers: NO_STORE });
  response.cookies.set(CLOUD_CONNECT_COOKIE, sealCloudConnect(secret, { workspaceId, userId, state, platform, connectionId }), {
    ...cookieOptions(baseUrl),
    maxAge: CLOUD_CONNECT_MAX_AGE_S,
  });
  return response;
});

/**
 * How the login that the page started has ended. A state that this Madison did not make is a 404, and Zernio is not asked. In the
 * cloud the cookie of the login must name this state and the person's workspace, and Zernio is asked with the workspace's own key,
 * which reaches only its own connections. A result is read once; a login that has none yet can be asked about again. From the address of
 * the way back the page may add words of a fixed list, the reason of a refusal (`refusalWordsOf`). `last` says that
 * the page does not ask again.
 */
export const GET = withApiErrors('setup/connect/read', async (request: Request) => {
  const cloud = isCloudMode();
  const staff = cloud ? await requireStaffApi() : (await requireSetupApi(), null);
  const { searchParams } = new URL(request.url);
  const parsed = connectStateSchema.safeParse(searchParams.get('state'));
  if (!parsed.success) throw zodToApiError(parsed.error);
  const unknown = () => new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Madison did not start this login' });
  const last = searchParams.get('last') === '1';
  if (!staff) {
    const known = recallConnect(parsed.data);
    if (!known) throw unknown();
    const outcome = await readAdsLogin(known.platform, known.connectionId, refusalWordsOf(searchParams));
    logReturn(known.platform, outcome.status, last);
    return NextResponse.json({ platform: known.platform, ...outcome }, { headers: NO_STORE });
  }
  const { baseUrl, secret } = cloudAuth();
  // Every cookie of the name: another site of the same parent domain could set one too, and only ours opens.
  const where = { workspaceId: staff.workspaceId, userId: staff.userId, state: parsed.data };
  const known =
    (request.headers.get('cookie') ?? '')
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.startsWith(`${CLOUD_CONNECT_COOKIE}=`))
      .map((part) => openCloudConnect(secret, part.slice(CLOUD_CONNECT_COOKIE.length + 1), where))
      .find((login) => login !== null) ?? null;
  if (!known) throw unknown();
  const outcome = await readAdsLogin(known.platform, known.connectionId, refusalWordsOf(searchParams));
  logReturn(known.platform, outcome.status, last);
  const response = NextResponse.json({ platform: known.platform, ...outcome }, { headers: NO_STORE });
  // The page asks again while the login has no result, so its cookie stays until then.
  if (outcome.status === 'pending') return response;
  // Read once: a reload or a second tab does not ask again.
  response.cookies.set(CLOUD_CONNECT_COOKIE, '', { ...cookieOptions(baseUrl), maxAge: 0 });
  return response;
});
