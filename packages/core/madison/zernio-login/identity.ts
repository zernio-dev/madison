import { z } from 'zod';
import { zernioV2Url } from '../../zernio-api/client';
import { type OAuthDeps, send } from './client';

/** Whose a Zernio token is, as Zernio itself says. */
export interface ZernioIdentity {
  /** Zernio's id of the person: the same one in both answers below, and the account id of a Madison sign-in. */
  userId: string;
  /** Lower case. Null when the token was granted without `email`. */
  email: string | null;
  /** True only when Zernio says so. */
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
  /** The workspace the token acts in. Null while the person has none, or Zernio cannot read it. */
  workspace: { id: string; name: string } | null;
}

const userinfoSchema = z.object({
  sub: z.string().min(1),
  email: z.string().min(1).nullish(),
  email_verified: z.boolean().nullish(),
  name: z.string().nullish(),
  picture: z.string().nullish(),
});
const verifySchema = z.object({
  user: z.object({ id: z.string().min(1) }),
  workspace: z.object({ id: z.string().min(1), name: z.string() }).nullable(),
});

const get = (url: string, token: string, deps: OAuthDeps) =>
  send(new URL(url), { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } }, deps);

/** The person and the workspace of an API key or a login's token. Null when Zernio does not say it now. */
export async function readZernioTokenOwner(
  zernioUrl: string,
  token: string,
  deps: OAuthDeps = {},
): Promise<Pick<ZernioIdentity, 'userId' | 'workspace'> | null> {
  const answer = await get(`${zernioV2Url({ ZERNIO_URL: zernioUrl })}/auth/verify`, token, deps);
  const parsed = answer?.status === 200 ? verifySchema.safeParse(answer.body) : null;
  return parsed?.success ? { userId: parsed.data.user.id, workspace: parsed.data.workspace } : null;
}

/** Whether Zernio says a clear no to this token now. No answer is no such no. */
export async function zernioRefusesToken(zernioUrl: string, token: string, deps: OAuthDeps = {}): Promise<boolean> {
  return (await get(`${zernioV2Url({ ZERNIO_URL: zernioUrl })}/auth/verify`, token, deps))?.status === 401;
}

/**
 * Who just signed in: the OpenID Connect userinfo, for the verified email, and the token's workspace. Both answers must name the
 * same person. Null when one is missing: a sign-in must not guess.
 */
export async function readZernioIdentity(zernioUrl: string, accessToken: string, deps: OAuthDeps = {}): Promise<ZernioIdentity | null> {
  const [answer, owner] = await Promise.all([
    get(new URL('/api/oauth/userinfo', zernioUrl).toString(), accessToken, deps),
    readZernioTokenOwner(zernioUrl, accessToken, deps),
  ]);
  const parsed = answer?.status === 200 ? userinfoSchema.safeParse(answer.body) : null;
  if (!parsed?.success || !owner || owner.userId !== parsed.data.sub) return null;
  const { sub, email, email_verified, name, picture } = parsed.data;
  return {
    userId: sub,
    email: email?.trim().toLowerCase() || null,
    emailVerified: email_verified === true,
    name: name ?? null,
    picture: picture ?? null,
    workspace: owner.workspace,
  };
}
