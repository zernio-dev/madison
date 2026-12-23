/**
 * Zernio's OAuth server, as much of it as "Log in with Zernio" needs: open registration of a public client, the one client with a secret
 * of a hosted Madison (`HOSTED`), the page where a person
 * says yes (it answers at once, with no page), PKCE, one-time codes, and refresh tokens that are replaced at each use. A login that
 * ended is refused with `invalid_grant`, and an unknown client with `invalid_client`, as in Zernio's app/api/oauth.
 *
 * `scenario.login` says who is at the page: { person, workspace?, readOnly?, refuse?, accessSeconds? }. Not set: "Example Person", who allows all.
 */
import { createHash, randomUUID } from 'node:crypto';

const PERSON = 'Example Person';
const WORKSPACE = 'Example workspace';
const REQUIRED = { response_type: 'code', code_challenge_method: 'S256' };

/** The id that Zernio gives for a person or a workspace of the fake. */
export const idOf = (name) => createHash('sha256').update(name).digest('hex').slice(0, 24);
export const profileOf = (person) => ({ name: person, email: `${person.toLowerCase().replaceAll(' ', '.')}@example.test` });
/** What `/v2/auth/verify` says of a key or a token: whose it is. */
export const ownerOf = ({ person = PERSON, workspace = WORKSPACE } = {}) => ({
  user: { id: idOf(person), email: 'example.person@example.test' },
  workspace: { id: idOf(workspace), name: workspace },
});

/** The client of the hosted Madison of e2e/compose.yaml. It proves itself with its secret (`client_secret_basic`), as at Zernio. */
const HOSTED = {
  id: 'e2e-zernio-client',
  secret: 'e2e-zernio-secret',
  redirectUris: ['http://127.0.0.1:3100/api/auth/callback/zernio', 'http://127.0.0.1:3100/api/settings/zernio-login/callback'],
};
const clients = new Map([[HOSTED.id, HOSTED]]);
const codes = new Map();
/** Each login that a person gave: its present refresh token, the ones before it, its access tokens with their end, and who. */
let grants = [];
/** The tokens that Madison ended, in order. */
const revoked = [];

export function resetOAuth() {
  clients.clear();
  clients.set(HOSTED.id, HOSTED);
  codes.clear();
  grants = [];
  revoked.length = 0;
}
/** Every login ends, as when the person takes Madison away in Zernio. */
export const endLogins = () => void (grants = []);

/** For a test: how many logins are open, and the tokens that Madison ended. */
export const loginsNow = () => ({ open: grants.length, ended: [...revoked] });

/** The login of an access token that did not end, or undefined. */
export const loginOf = (token) => grants.find(({ access }) => (access.get(token) ?? 0) > Date.now());

const invalid = (error) => [400, { error, error_description: `The fake Zernio refuses this: ${error}` }];

function newTokens(grant) {
  const access = `fake-access-${randomUUID()}`;
  if (grant.refresh) grant.replaced.add(grant.refresh);
  grant.refresh = `fake-refresh-${randomUUID()}`;
  grant.access.set(access, Date.now() + grant.seconds * 1000);
  return [200, { access_token: access, refresh_token: grant.refresh, token_type: 'Bearer', expires_in: grant.seconds, scope: grant.scope }];
}

/** The id of the client that asks, or undefined. One with a secret must send it, and in the header. */
function clientOf(form, authorization = '') {
  const [, given] = /^Basic (.+)$/.exec(authorization) ?? [];
  if (!given) return clients.get(form.get('client_id'))?.secret === undefined ? (form.get('client_id') ?? undefined) : undefined;
  const [id, secret] = Buffer.from(given, 'base64').toString('utf8').split(':').map(decodeURIComponent);
  return secret && clients.get(id)?.secret === secret ? id : undefined;
}

function token(form, authorization) {
  const clientId = clientOf(form, authorization);
  if (!clients.has(clientId)) return invalid('invalid_client');
  if (form.get('grant_type') === 'refresh_token') {
    const grant = grants.find(({ refresh }) => refresh === form.get('refresh_token'));
    return grant?.clientId === clientId ? newTokens(grant) : invalid('invalid_grant');
  }
  const code = codes.get(form.get('code'));
  codes.delete(form.get('code'));
  const challenge = createHash('sha256')
    .update(form.get('code_verifier') ?? '')
    .digest('base64url');
  if (!code || code.clientId !== clientId || code.redirectUri !== form.get('redirect_uri') || code.challenge !== challenge)
    return invalid('invalid_grant');
  const { person = PERSON, workspace = WORKSPACE, readOnly = false, accessSeconds = 3600 } = code.login;
  const scope = readOnly ? code.scope.replace('ads:write', '').replace(/ +/g, ' ').trim() : code.scope;
  const grant = { clientId, person, workspace, scope, seconds: accessSeconds, access: new Map(), replaced: new Set() };
  grants.push(grant);
  return newTokens(grant);
}

/** A loopback address, compared without its port (RFC 8252), as Zernio does. */
const samePlace = (a, b) => {
  const [one, two] = [new URL(a), new URL(b)];
  return one.protocol === two.protocol && one.hostname === two.hostname && one.pathname === two.pathname;
};

/** `GET /oauth/authorize`: the person says yes at once, or no. Gives the status and where the browser goes. */
export function authorize(query, login) {
  const client = clients.get(query.get('client_id'));
  const redirectUri = query.get('redirect_uri') ?? '';
  // Zernio shows its own error page then: it sends nobody to an address that the client did not register.
  if (!client || !URL.canParse(redirectUri) || !client.redirectUris.some((uri) => samePlace(uri, redirectUri)))
    return [400, 'Unknown client'];
  for (const [name, value] of Object.entries(REQUIRED)) if (query.get(name) !== value) return [400, `No ${name}=${value}`];
  const back = new URL(redirectUri);
  back.searchParams.set('state', query.get('state') ?? '');
  if (login?.refuse) back.searchParams.set('error', 'access_denied');
  else {
    const code = randomUUID();
    codes.set(code, {
      clientId: query.get('client_id'),
      redirectUri,
      challenge: query.get('code_challenge'),
      scope: query.get('scope') ?? '',
      login: login ?? {},
    });
    back.searchParams.set('code', code);
  }
  return [302, back.toString()];
}

/** The answers of `/api/oauth/*`: [status, body], or undefined for another path. */
export function oauth({ method, pathname, text, bearer, authorization }) {
  if (method === 'POST' && pathname === '/api/oauth/register') {
    const { redirect_uris: redirectUris, token_endpoint_auth_method: how, grant_types: grantTypes = [] } = JSON.parse(text || '{}');
    if (how !== 'none' || !grantTypes.includes('refresh_token') || !Array.isArray(redirectUris)) return invalid('invalid_client_metadata');
    const clientId = `fake-client-${randomUUID()}`;
    clients.set(clientId, { redirectUris });
    return [201, { client_id: clientId, redirect_uris: redirectUris }];
  }
  if (method === 'POST' && pathname === '/api/oauth/token') return token(new URLSearchParams(text), authorization);
  if (method === 'POST' && pathname === '/api/oauth/revoke') {
    const form = new URLSearchParams(text);
    if (authorization && !clientOf(form, authorization)) return invalid('invalid_client');
    const given = form.get('token');
    revoked.push(given);
    // Any token of a login ends all of it, a replaced one too.
    grants = grants.filter(({ refresh, replaced, access }) => refresh !== given && !replaced.has(given) && !access.has(given));
    return [200, {}];
  }
  if (pathname === '/api/oauth/userinfo') {
    const login = loginOf(bearer);
    if (!login) return [401, { error: 'invalid_token' }];
    return [200, { sub: idOf(login.person), ...profileOf(login.person), email_verified: true }];
  }
  return undefined;
}
