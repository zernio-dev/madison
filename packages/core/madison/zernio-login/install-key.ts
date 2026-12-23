import { z } from 'zod';

import { zernioV2Url } from '../../zernio-api/client';
import { type OAuthDeps, send } from './client';

/** What Zernio says of an API key that somebody typed: whose it is, and whether it may do all that a login with every right may do. */
export interface TypedKey {
  zernioUserId: string;
  zernioWorkspaceId: string | null;
  /** It reads and writes, in every profile, with no part of Zernio turned off, and is not one that Zernio took over from a person who left. */
  full: boolean;
}

const schema = z.object({
  user: z.object({ id: z.string().min(1) }),
  workspace: z.object({ id: z.string().min(1) }).nullable(),
  key: z.object({ permission: z.string(), scope: z.string(), disabledResourceGroups: z.array(z.string()) }).nullable(),
  // A key of a person who left the team works for its owner for a while, in the owner's name: only this says that it is limited.
  access: z.object({ restricted: z.boolean() }),
});

/**
 * `no-key`: Zernio does not take the text, or it is no API key: an access token that some app got for this person. Such a token is no
 * proof that the person is here, whatever it may do. `unknown`: no clear answer now.
 */
export async function readTypedKey(zernioUrl: string, key: string, deps: OAuthDeps = {}): Promise<TypedKey | 'no-key' | 'unknown'> {
  const answer = await send(
    new URL(`${zernioV2Url({ ZERNIO_URL: zernioUrl })}/auth/verify`),
    { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${key}` } },
    deps,
  );
  if (answer?.status === 401) return 'no-key';
  const parsed = answer?.status === 200 ? schema.safeParse(answer.body) : null;
  if (!parsed?.success) return 'unknown';
  const { user, workspace, key: about, access } = parsed.data;
  if (!about) return 'no-key';
  const full =
    about.permission === 'read-write' && about.scope === 'full' && about.disabledResourceGroups.length === 0 && !access.restricted;
  return { zernioUserId: user.id, zernioWorkspaceId: workspace?.id ?? null, full };
}
