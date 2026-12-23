import { createHash } from 'node:crypto';

import { lookupOwnerProfile } from '@madison/core/madison';

/**
 * The email of the person of the owner's Zernio key, for the account area. It is shown only: the owner's record keeps its
 * internal id (`local-owner.ts`), so nothing needs a column or a migration. It lives in this process's memory, next to a
 * digest of the key it was read with, so another key never gets the email of the one before. It is asked for again after
 * `TTL_MS` and after a restart. Zernio often gives no email for an API key: that answer is kept for the same time, so a page
 * does not ask on every move.
 */
const TTL_MS = 10 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 1_500;
/** After no answer from Zernio. */
const RETRY_MS = 30 * 1000;

type Held = { keyDigest: string; email: string | null; at: number };

/** On the process, not in this module: Next can load the module once for the pages and once for the routes. */
const held = globalThis as { __madisonOwnerEmail?: Held };

const digestOf = (key: string) => createHash('sha256').update(key).digest('hex');

/** Called when a lookup of the owner's name already got the profile of the key: no second call. */
export function rememberOwnerEmail(key: string, email: string | null): void {
  held.__madisonOwnerEmail = { keyDigest: digestOf(key), email, at: Date.now() };
}

/** The email that Zernio gives for `key`, or null (none, no key, no answer). Never throws. */
export async function readOwnerEmail(key: string | undefined, now = Date.now()): Promise<string | null> {
  if (!key) return null;
  const known = held.__madisonOwnerEmail;
  const ofThisKey = known?.keyDigest === digestOf(key) ? known : undefined;
  if (ofThisKey && now - ofThisKey.at < TTL_MS) return ofThisKey.email;
  try {
    const profile = await lookupOwnerProfile(key, process.env, { timeoutMs: LOOKUP_TIMEOUT_MS });
    // No answer is not "no email": it is asked again soon, not at every page (a slow Zernio would hold each one for the timeout).
    if (!profile.answered) {
      held.__madisonOwnerEmail = { keyDigest: digestOf(key), email: ofThisKey?.email ?? null, at: now - TTL_MS + RETRY_MS };
      return ofThisKey?.email ?? null;
    }
    rememberOwnerEmail(key, profile.email);
    return profile.email;
  } catch {
    return ofThisKey?.email ?? null;
  }
}
