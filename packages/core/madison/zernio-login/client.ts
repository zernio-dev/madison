import { z } from 'zod';

/**
 * Zernio's OAuth server, for "Log in with Zernio": the calls that swap a code, refresh a login, end it, and say whose it is.
 * Plain `fetch`, no database and no settings: the caller brings the client. A hosted Madison has one client with a secret; a
 * self-hosted install registers its own, without one (PKCE).
 *
 * Only a good answer holds tokens. A refusal or an error here holds no token, no code and no text of Zernio.
 */
export interface ZernioOAuthClient {
  /** `https://zernio.com`. */
  zernioUrl: string;
  clientId: string;
  /** Null for a client that has none (a self-hosted install). */
  clientSecret: string | null;
}

/**
 * What Madison asks for. Its rules and "connect ads" are in Zernio's `accounts` area, the rest in `ads`; `email` gives the
 * verified address. Zernio leaves "write" for Ads off until the person turns it on, so a login may come back read only.
 * No `resource` is asked for: a token bound to one address would not open the API and the MCP server both.
 */
export const ZERNIO_LOGIN_SCOPES = 'accounts:read accounts:write ads:read ads:write email';
/** For an owner who chose "Read only" in Settings: Zernio's page then offers no more, so nothing rises by itself. */
export const ZERNIO_READ_SCOPES = 'accounts:read ads:read email';
/** For a person who only signs in: Madison learns who they are, and gets no access to ads. */
export const ZERNIO_IDENTITY_SCOPES = 'accounts:read email';

export interface ZernioTokens {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: Date;
  scope: string;
}

/**
 * `refused`: Zernio said a clear no to this login, and the same request will not work again. Only this may end a login.
 * `client`: Zernio does not know this Madison (a wrong secret, or its registration is gone). That says nothing of the login: in a
 * hosted Madison one wrong setting would otherwise end the login of every workspace.
 * `unavailable`: no answer, or one that says nothing (a time-out, a 5xx, a rate limit, a text that is not the expected JSON).
 */
export type ZernioRefusal = { ok: false; why: 'refused'; kind: RefusalKind } | { ok: false; why: 'client' | 'unavailable' };
export type ZernioTokensAnswer = { ok: true; tokens: ZernioTokens } | ZernioRefusal;

export interface OAuthDeps {
  fetch?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
}

const TIMEOUT_MS = 10_000;
/** The answers of the token endpoint (RFC 6749 §5.2) that will not change by trying again. */
const FINAL: Record<string, 'refused' | 'client'> = { invalid_grant: 'refused', invalid_client: 'client' };

const tokensSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
  scope: z.string(),
});
const errorSchema = z.object({ error: z.string() });

/** What Zernio says first in `error_description` when it refuses a refresh token, and its kind for the log. Its own text is never kept. */
const REFUSAL_KINDS = {
  'Invalid refresh token': 'unknown token',
  'client_id mismatch': 'other client',
  'Refresh token expired': 'expired',
  'Refresh token reused': 'reused',
  'Refresh token revoked': 'revoked',
  'Authorization revoked': 'authorization revoked',
  'Refresh token is no longer valid': 'no longer valid',
} as const;
export type RefusalKind = (typeof REFUSAL_KINDS)[keyof typeof REFUSAL_KINDS] | 'other';

/** One of the kinds above, else `other`: a new text of Zernio could hold anything. */
function refusalKindOf(body: unknown): RefusalKind {
  const said = z.object({ error_description: z.string() }).safeParse(body);
  if (!said.success) return 'other';
  const found = Object.entries(REFUSAL_KINDS).find(([text]) => said.data.error_description.split('. ', 1)[0] === text);
  return found?.[1] ?? 'other';
}

type Answer = { status: number; body: unknown } | null;

/** One request with a time limit. Null when nothing came back that can be read. A redirect is not followed: it would carry the token. */
export async function send(url: URL, init: RequestInit, deps: OAuthDeps): Promise<Answer> {
  try {
    const response = await (deps.fetch ?? fetch)(url.toString(), {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  } catch {
    return null;
  }
}

/** RFC 6749 §2.3.1: the id and the secret are form-encoded before they are joined. */
const basic = (id: string, secret: string) => `Basic ${btoa(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`)}`;

function post(client: ZernioOAuthClient, path: string, fields: Record<string, string>, deps: OAuthDeps): Promise<Answer> {
  const body = new URLSearchParams(fields);
  const headers: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' };
  if (client.clientSecret === null) body.set('client_id', client.clientId);
  else headers.Authorization = basic(client.clientId, client.clientSecret);
  return send(new URL(path, client.zernioUrl), { method: 'POST', headers, body: body.toString() }, deps);
}

async function tokensOf(client: ZernioOAuthClient, fields: Record<string, string>, deps: OAuthDeps): Promise<ZernioTokensAnswer> {
  // Taken before the call, so the way here does not count. A pair that Zernio gives a second time (within 60 s) is up to 60 s older.
  const asked = (deps.now ?? (() => new Date()))();
  const answer = await post(client, '/api/oauth/token', fields, deps);
  if (!answer) return { ok: false, why: 'unavailable' };
  if (answer.status !== 200) {
    const error = errorSchema.safeParse(answer.body);
    const final = answer.status < 500 && answer.status !== 429 && error.success ? FINAL[error.data.error] : undefined;
    return final === 'refused' ? { ok: false, why: final, kind: refusalKindOf(answer.body) } : { ok: false, why: final ?? 'unavailable' };
  }
  const parsed = tokensSchema.safeParse(answer.body);
  if (!parsed.success) return { ok: false, why: 'unavailable' };
  const { access_token, refresh_token, expires_in, scope } = parsed.data;
  return {
    ok: true,
    tokens: {
      accessToken: access_token,
      refreshToken: refresh_token,
      accessExpiresAt: new Date(asked.getTime() + expires_in * 1000),
      scope,
    },
  };
}

/** Swaps the code of the callback for the first tokens. A code works once. */
export const exchangeZernioCode = (
  client: ZernioOAuthClient,
  { code, redirectUri, codeVerifier }: { code: string; redirectUri: string; codeVerifier: string },
  deps: OAuthDeps = {},
): Promise<ZernioTokensAnswer> =>
  tokensOf(client, { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: codeVerifier }, deps);

/**
 * New tokens for a refresh token, which Zernio then replaces. Only the process that holds the workspace's lease calls it
 * (fresh-token.ts). Zernio takes the replaced token again for a short time, so a lost answer can be asked again.
 */
export const refreshZernioTokens = (client: ZernioOAuthClient, refreshToken: string, deps: OAuthDeps = {}): Promise<ZernioTokensAnswer> =>
  tokensOf(client, { grant_type: 'refresh_token', refresh_token: refreshToken }, deps);

/**
 * Ends a login at Zernio: the grant of this one consent and every token of it, and no other login of the person. False when
 * Zernio did not confirm it.
 */
export async function revokeZernioToken(client: ZernioOAuthClient, token: string, deps: OAuthDeps = {}): Promise<boolean> {
  return (await post(client, '/api/oauth/revoke', { token }, deps))?.status === 200;
}
