import { installKind } from '@madison/core/madison/install-mode';

type Env = Record<string, string | undefined>;

export interface AdsTracking {
  key: string;
  profileId: string;
}

/** `-` is a secret that a deploy switched off (cloud-deploy.yml). */
const valueOf = (setting: string | undefined) => (setting?.trim() === '-' ? '' : setting?.trim()) || null;

/** A key with a space or a line break in it was pasted badly. `fetch` refuses it with an error that shows it, so it counts as not set. */
const WHOLE_KEY = /^[\x21-\x7e]+$/;

/**
 * Where the hosted service reports what its ads bring, or null when it reports nothing. All three are needed: the cloud (`installKind`),
 * `ZERNIO_TRACKING_KEY` and `ZERNIO_TRACKING_PROFILE_ID`. A self-hosted install never reports, also when somebody sets them there.
 */
export function adsTracking(env: Env = process.env): AdsTracking | null {
  if (installKind(env) !== 'cloud') return null;
  const key = valueOf(env.ZERNIO_TRACKING_KEY);
  const profileId = valueOf(env.ZERNIO_TRACKING_PROFILE_ID);
  return key && WHOLE_KEY.test(key) && profileId ? { key, profileId } : null;
}
