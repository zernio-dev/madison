import { z } from 'zod';
import { createZernioApi } from '../../zernio-api';

type Env = Record<string, string | undefined>;

/** Short: the name is a nicety, and a sign-in must not wait for it. */
const TIMEOUT_MS = 4_000;
export const DEFAULT_OWNER_NAME = 'Owner';

// Zernio gives this only in API v1 (`GET /api/v1/users/me`). v1 is supported until 7 Mar 2027; the move to v2 is still to do.
const meSchema = z.object({ name: z.string().nullish(), email: z.string().nullish(), image: z.string().nullish().catch(null) });

const IMAGE_MAX = 2_000;
/** A small picture inline (a made-up one in tests and in the fake Zernio): no script can run from a raster image. */
const INLINE_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;

/** The profile picture of the person, when it is a plain https address (or a small inline raster image); anything else is no picture. */
export function safeImageUrl(value: string | null | undefined): string | null {
  const url = value?.trim();
  if (!url || url.length > IMAGE_MAX) return null;
  if (INLINE_IMAGE.test(url)) return url;
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : null;
}

/** As much of a person's name as Madison keeps: 80 characters, and never half of one that takes two places. */
export const shortName = (name: string): string => [...name.slice(0, 160)].slice(0, 80).join('');

/** "ana.example@mail.test" reads "ana.example". */
const localPartOf = (email: string | null | undefined): string => email?.split('@')[0]?.trim() ?? '';

export type OwnerProfile = { name: string | null; email: string | null; image: string | null };

/**
 * Who a Zernio key belongs to (`GET /api/v1/users/me`): their name, else the start of their email, their email when Zernio
 * gives one (it leaves the email out for an API key), and their profile picture (`image`). Each is null when Zernio gives nothing or does not answer: a caller
 * that already has a name keeps it then. `answered` is false for no answer, so a caller can tell "no email" from "not asked".
 * It never throws, and no error or log of it holds the key.
 */
export async function lookupOwnerProfile(
  key: string,
  env: Env = process.env,
  { timeoutMs = TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<OwnerProfile & { answered: boolean }> {
  try {
    const baseUrl = env.ZERNIO_URL || 'https://zernio.com';
    if (!URL.canParse(baseUrl) || !/^https?:$/.test(new URL(baseUrl).protocol))
      return { name: null, email: null, image: null, answered: false };
    const me = await createZernioApi({ baseUrl, apiKey: key, timeoutMs }).get('/api/v1/users/me', {}, meSchema);
    const email = me.email?.trim().slice(0, 200) || null;
    return { name: shortName(me.name?.trim() || localPartOf(me.email)) || null, email, image: safeImageUrl(me.image), answered: true };
  } catch {
    return { name: null, email: null, image: null, answered: false };
  }
}

/** The name of the person of a Zernio key; see `lookupOwnerProfile`. */
export async function lookupOwnerName(key: string, env: Env = process.env, options: { timeoutMs?: number } = {}): Promise<string | null> {
  return (await lookupOwnerProfile(key, env, options)).name;
}

/** The name to show for the owner of a self-hosted Madison: the name of the person of the Zernio key, else "Owner". */
export async function readOwnerName(key: string, env: Env = process.env, options: { timeoutMs?: number } = {}): Promise<string> {
  return (await lookupOwnerName(key, env, options)) ?? DEFAULT_OWNER_NAME;
}
