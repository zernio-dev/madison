import { errorForLog } from '@madison/errors';

import { withWorkspace } from '@madison/core/db/client';
import { tryFailedRulesAgain } from '@madison/core/madison';
import { type MembersDb, MembersError, roleOf } from '@madison/core/madison/members/members';
import {
  ZERNIO_CONNECT_PATHS,
  type ZernioConnectFrom,
  type ZernioConnectResult,
  type ZernioConnectWish,
} from '@madison/core/madison/setup/cloud-keys-contract';
import { exchangeZernioCode } from '@madison/core/madison/zernio-login/client';
import { connectHostedLogin, endZernioTokens } from '@madison/core/madison/zernio-login/hosted-login';
import { readZernioIdentity } from '@madison/core/madison/zernio-login/identity';
import { mayWrite, readZernioLoginStatus, type ZernioLoginStatus } from '@madison/core/madison/zernio-login/login';
import { withMadisonRequest } from '@madison/core/madison/workspaces';

import { loginAddress, setupAfterLogin } from '@/libs/addresses';
import { firstConnection } from '@/libs/ads-tracking/report';
import { requireStaffApi } from '@/libs/auth';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { knownBrowserCookie } from '@/libs/auth/known-browser';
import { SIGNED_OUT } from '@/libs/auth/sign-in-errors';
import { endZernioConnect, openZernioConnect, ZERNIO_CONNECT_COOKIE, zernioConnectRedirect } from '@/libs/setup/zernio-connect';
import { zernioConnectOf } from '@/libs/setup/zernio-connect-config';

export const maxDuration = 60;

const cookieOf = (request: Request) =>
  (request.headers.get('cookie') ?? '')
    .split(/;\s*/)
    .find((one) => one.startsWith(`${ZERNIO_CONNECT_COOKIE}=`))
    ?.slice(ZERNIO_CONNECT_COOKIE.length + 1);

/** What a new login of the same Zernio workspace changed: what Zernio gave counts, and not what the person pressed. */
function renewedAs(
  { state, mayWrite: could, readOnlyChosen }: ZernioLoginStatus,
  can: boolean,
  wish: ZernioConnectWish,
): ZernioConnectResult {
  if (can) return could ? 'renewed' : 'now-may-write';
  // The right went, whatever was pressed: the login of before had ended, or the person asked for less.
  if (could) return 'now-read-only';
  // They got what they asked for: "Connect again" with "Read only" chosen asks for no more.
  if (wish === 'read-only' || (wish === 'connect' && readOnlyChosen)) return 'renewed';
  return state === 'connected' || wish === 'allow' ? 'still-read-only' : 'renewed';
}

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
  const back = (result: ZernioConnectResult, from: ZernioConnectFrom, to?: string) =>
    go(to === undefined ? `${ZERNIO_CONNECT_PATHS[from]}?zernio=${result}` : setupAfterLogin(to, result), [
      endZernioConnect(config.baseUrl),
    ]);

  const query = new URL(request.url).searchParams;
  const pending = openZernioConnect(config.secret, cookieOf(request), { workspaceId, userId, state: query.get('state') });
  // An old tab, perhaps: the cookie may be of a newer way to Zernio, which must still work.
  if (!pending) return go(`${ZERNIO_CONNECT_PATHS.settings}?zernio=expired`);
  const { from, verifier, login, wish } = pending;
  if (query.get('error')) return back(query.get('error') === 'access_denied' ? 'denied' : 'failed', from, login?.to);
  const code = query.get('code');
  if (!code) return back('failed', from, login?.to);
  try {
    const role = await withWorkspace(workspaceId, (db) => roleOf(db as unknown as MembersDb, workspaceId, userId));
    if (role !== 'owner') return back('not-owner', from, login?.to);
    const answer = await exchangeZernioCode(config.client, {
      code,
      redirectUri: zernioConnectRedirect(config.baseUrl),
      codeVerifier: verifier,
    });
    if (!answer.ok) return back('failed', from, login?.to);
    const { tokens } = answer;
    const identity = await readZernioIdentity(config.client.zernioUrl, tokens.accessToken);
    if (!identity) {
      await endZernioTokens(tokens, process.env);
      return back('failed', from, login?.to);
    }
    if (login && login.zernioUserId !== identity.userId) {
      await endZernioTokens(tokens, process.env);
      return back('other-account', from, login?.to);
    }
    const intent = login ? 'sign-in' : wish;
    // Only for the word on the page: a read that fails must not leave the new login behind, stored nowhere.
    const before = await withWorkspace(workspaceId, (db) => readZernioLoginStatus(db, workspaceId, process.env)).catch(() => null);
    const connectedFirst = await firstConnection(request.headers, workspaceId);
    const outcome = await connectHostedLogin({ workspaceId, userId, tokens, identity, intent, settings: process.env });
    if (outcome === 'stored') connectedFirst();
    if (outcome === 'stored' && mayWrite(tokens))
      await withMadisonRequest(workspaceId, tryFailedRulesAgain, process.env, userId).catch((error: unknown) =>
        console.error('[settings/zernio-login] the rules are not tried again now:', errorForLog(error)),
      );
    if (!login && outcome === 'stored' && identity.workspace && before?.zernioWorkspaceId === identity.workspace.id)
      return back(renewedAs(before, mayWrite(tokens), wish), from);
    if (!login || outcome === 'no-ads' || outcome === 'other-workspace') return back(outcome, from, login?.to);
    const secure = new URL(config.baseUrl).protocol === 'https:';
    return go(login.to, [endZernioConnect(config.baseUrl), knownBrowserCookie(true, { secure })]);
  } catch (error) {
    if (error instanceof MembersError && error.problem === 'not-owner') return back('not-owner', from, login?.to);
    // Zernio had said yes, and answers with a value when it fails: what throws is Madison's own.
    console.error('[settings/zernio-login] the login was not stored:', errorForLog(error));
    return back('not-saved', from, login?.to);
  }
}
