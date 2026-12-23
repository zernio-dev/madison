import { errorForLog } from '@madison/errors';

import { withWorkspace } from '@madison/core/db/client';
import { tryFailedRulesAgain } from '@madison/core/madison';
import { type MembersDb, MembersError, roleOf } from '@madison/core/madison/members/members';
import { ZERNIO_CONNECT_PATHS, type ZernioConnectFrom, type ZernioConnectResult } from '@madison/core/madison/setup/cloud-keys-contract';
import { exchangeZernioCode } from '@madison/core/madison/zernio-login/client';
import { connectHostedLogin, endZernioTokens } from '@madison/core/madison/zernio-login/hosted-login';
import { readZernioIdentity } from '@madison/core/madison/zernio-login/identity';
import { mayWrite, readZernioLogin } from '@madison/core/madison/zernio-login/login';
import { withMadisonRequest } from '@madison/core/madison/workspaces';

import { loginAddress } from '@/libs/addresses';
import { requireStaffApi } from '@/libs/auth';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { knownBrowserCookie } from '@/libs/auth/known-browser';
import { SIGNED_OUT } from '@/libs/auth/sign-in-errors';
import { endZernioConnect, openZernioConnect, ZERNIO_CONNECT_COOKIE, zernioConnectRedirect } from '@/libs/setup/zernio-connect';
import { zernioConnectOf } from '@/libs/setup/zernio-connect-config';

export const maxDuration = 60;

/** Where the login leads a new person (cloud-zernio.ts). */
const NEW_WORKSPACE = `${ZERNIO_CONNECT_PATHS.setup}?welcome=new`;

const cookieOf = (request: Request) =>
  (request.headers.get('cookie') ?? '')
    .split(/;\s*/)
    .find((one) => one.startsWith(`${ZERNIO_CONNECT_COOKIE}=`))
    ?.slice(ZERNIO_CONNECT_COOKIE.length + 1);

/**
 * Zernio sends the owner back here after "Connect Zernio". The person must still be signed in, in the same workspace, and still own
 * it. Whatever happens, they land on the page that they came from, which says what came of it (`?zernio=<result>`): a fixed word, never
 * text of the address.
 *
 * A login that went on to connect the workspace (`login`) comes back here too. It connects only the account that logged in, as a sign-in
 * does, and the person goes where the login leads. When it did not work, the set-up says why. Nothing here starts another round.
 */
export async function GET(request: Request): Promise<Response> {
  if (!isCloudMode()) return new Response('Not found', { status: 404 });
  const staff = await requireStaffApi().catch(() => null);
  const go = (to: string, cookies: string[] = []) => {
    const headers = new Headers({ Location: to, 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' });
    for (const cookie of cookies) headers.append('Set-Cookie', cookie);
    return new Response(null, { status: 303, headers });
  };
  // Which page they came from is sealed for the person of the session, who is not known here.
  if (!staff) return go(loginAddress({ error: SIGNED_OUT, next: ZERNIO_CONNECT_PATHS.settings }));
  const { workspaceId, userId } = staff;
  const config = await zernioConnectOf(workspaceId).catch(() => null);
  if (!config) return go(ZERNIO_CONNECT_PATHS.settings);
  const back = (result: ZernioConnectResult, from: ZernioConnectFrom, isNew = false) =>
    go(`${ZERNIO_CONNECT_PATHS[from]}?${isNew ? 'welcome=new&' : ''}zernio=${result}`, [endZernioConnect(config.baseUrl)]);

  const query = new URL(request.url).searchParams;
  const pending = openZernioConnect(config.secret, cookieOf(request), { workspaceId, userId, state: query.get('state') });
  // An old tab, perhaps: the cookie may be of a newer way to Zernio, which must still work.
  if (!pending) return go(`${ZERNIO_CONNECT_PATHS.settings}?zernio=expired`);
  const { from, verifier, login } = pending;
  // The set-up of a workspace that the login just made says so (setup/page.tsx), also when it is not connected.
  const isNew = login?.to === NEW_WORKSPACE;
  if (query.get('error')) return back(query.get('error') === 'access_denied' ? 'denied' : 'failed', from, isNew);
  const code = query.get('code');
  if (!code) return back('failed', from, isNew);
  try {
    const role = await withWorkspace(workspaceId, (db) => roleOf(db as unknown as MembersDb, workspaceId, userId));
    if (role !== 'owner') return back('not-owner', from, isNew);
    const answer = await exchangeZernioCode(config.client, {
      code,
      redirectUri: zernioConnectRedirect(config.baseUrl),
      codeVerifier: verifier,
    });
    if (!answer.ok) return back('failed', from, isNew);
    const { tokens } = answer;
    const identity = await readZernioIdentity(config.client.zernioUrl, tokens.accessToken);
    if (!identity) {
      await endZernioTokens(tokens, process.env);
      return back('failed', from, isNew);
    }
    if (login && login.zernioUserId !== identity.userId) {
      await endZernioTokens(tokens, process.env);
      return back('other-account', from, isNew);
    }
    const intent = login ? 'sign-in' : 'connect';
    // Only for the word on the page: a read that fails must not leave the new login behind, stored nowhere.
    const before = await withWorkspace(workspaceId, (db) => readZernioLogin(db, workspaceId, process.env)).catch(() => null);
    const outcome = await connectHostedLogin({ workspaceId, userId, tokens, identity, intent, settings: process.env });
    const couldOnlyRead = before !== null && before.state === 'connected' && !mayWrite(before.login);
    if (outcome === 'stored' && mayWrite(tokens))
      await withMadisonRequest(workspaceId, tryFailedRulesAgain, process.env, userId).catch((error: unknown) =>
        console.error('[settings/zernio-login] the rules are not tried again now:', errorForLog(error)),
      );
    if (!login && outcome === 'stored' && identity.workspace && before && 'login' in before) {
      const isSame = before.login.zernioWorkspaceId === identity.workspace.id;
      if (isSame) return back(couldOnlyRead && !mayWrite(tokens) ? 'still-read-only' : 'renewed', from);
    }
    if (!login || outcome === 'no-ads' || outcome === 'other-workspace') return back(outcome, from, isNew);
    const secure = new URL(config.baseUrl).protocol === 'https:';
    return go(login.to, [endZernioConnect(config.baseUrl), knownBrowserCookie(true, { secure })]);
  } catch (error) {
    if (error instanceof MembersError && error.problem === 'not-owner') return back('not-owner', from, isNew);
    console.error('[settings/zernio-login] the login was not stored:', errorForLog(error));
    return back('failed', from, isNew);
  }
}
