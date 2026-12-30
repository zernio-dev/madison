import { createHmac, timingSafeEqual } from 'node:crypto';

/** A shorter secret keeps the way in off. */
const SECRET_MIN = 32;
const MOST_SECONDS_OFF = 300;
const WRONG_PER_MINUTE = 10;

/** The secret that the Zernio admin and a hosted Madison share, or null: then the way in is off. */
export function staffActionsSecret(env: Record<string, string | undefined> = process.env): string | null {
  const secret = env.MADISON_STAFF_ACTIONS_SECRET?.trim() ?? '';
  return secret.length >= SECRET_MIN ? secret : null;
}

/** `v1=` and the hex HMAC-SHA256 of `v1.<timestamp>.<body>`. */
function signatureOf(secret: string, timestamp: string, body: Uint8Array): string {
  return `v1=${createHmac('sha256', secret).update(`v1.${timestamp}.`).update(body).digest('hex')}`;
}

/** Whether the request has the right signature for these bytes, made at most five minutes from now. */
export function isSigned(headers: Headers, body: Uint8Array, secret: string, now = Date.now()): boolean {
  const timestamp = headers.get('x-madison-timestamp') ?? '';
  if (!/^\d{10}$/.test(timestamp)) return false;
  const given = Buffer.from(headers.get('x-madison-signature') ?? '');
  const right = Buffer.from(signatureOf(secret, timestamp, body));
  if (given.length !== right.length || !timingSafeEqual(given, right)) return false;
  return Math.abs(now / 1000 - Number(timestamp)) <= MOST_SECONDS_OFF;
}

/**
 * The wrong tries of each address in this minute, in the memory of this copy of the app. It is a brake: what protects the way in is the
 * length of the secret. The list starts again each minute, so it does not grow.
 */
export function wrongTries(now: () => number = () => Date.now()) {
  let minute = 0;
  const tries = new Map<string, number>();
  const count = (address: string): number => {
    const current = Math.floor(now() / 60_000);
    if (current !== minute) tries.clear();
    minute = current;
    return tries.get(address) ?? 0;
  };
  return {
    tooMany: (address: string): boolean => count(address) >= WRONG_PER_MINUTE,
    add: (address: string): void => void tries.set(address, count(address) + 1),
  };
}
