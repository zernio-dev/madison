import { withWorkspace } from '@madison/core/db/client';
import type { ZernioOAuthClient } from '@madison/core/madison/zernio-login/client';
import { hostedZernioClient } from '@madison/core/madison/zernio-login/hosted-client';
import { readZernioLogin } from '@madison/core/madison/zernio-login/login';

import { cloudSignIn, isCloudAuth, readAuthConfig } from '@/libs/auth/config';

/** Whether every workspace of this Madison can connect Zernio: people sign in with it, alone or beside Google. */
export const offersZernioLogin = (): boolean => isCloudAuth() && cloudSignIn() !== 'google';

/**
 * What "Connect Zernio" needs, or null where there is none: this Madison signs people in with Google only, and this workspace has no
 * login of Zernio. A workspace that has one can connect it again also after the way back to Google.
 */
export async function zernioConnectOf(workspaceId: string): Promise<{ client: ZernioOAuthClient; baseUrl: string; secret: string } | null> {
  const auth = readAuthConfig();
  const client = hostedZernioClient(process.env);
  if (auth.mode !== 'cloud' || !client) return null;
  if (auth.signIn === 'google') {
    const { state } = await withWorkspace(workspaceId, (db) => readZernioLogin(db, workspaceId, process.env));
    if (state === 'none') return null;
  }
  return { client, baseUrl: auth.baseUrl, secret: auth.secret };
}
