import { eq } from 'drizzle-orm';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

import { getDb, madisonAuthAccounts } from '@madison/core/db';
import { cloudMode } from '@madison/core/madison/install-mode';

import { isLocalAuth } from './config';
import { getAuth } from './index';

type Env = Record<string, string | undefined>;

const processSettings = (): Env => process.env;

/**
 * A hosted Madison with many workspaces (`cloudMode` of install-mode.ts), never with local sign-in. A wrong MADISON_MODE,
 * which the settings check refuses at start, counts as not cloud here: the page stays hidden.
 */
export function isCloudMode(settings: Env = processSettings()): boolean {
  try {
    return cloudMode(settings) && settings.MADISON_AUTH !== 'local';
  } catch {
    return false;
  }
}

/**
 * `MADISON_STAFF_EMAILS`: whole addresses only, lower case. A `@domain` entry is dropped: staff of the admin page are
 * named one by one, so a new address on the company's domain is not staff by itself.
 */
export function cloudStaffEmails(env: Env = process.env): string[] {
  return (env.MADISON_STAFF_EMAILS ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => /^[^@\s]+@[^@\s]+$/.test(entry));
}

/** `MADISON_STAFF_ZERNIO_IDS`: the Zernio accounts of staff, each by its id at Zernio (24 characters, 0-9 and a-f). */
export function cloudStaffZernioIds(env: Env = process.env): string[] {
  return (env.MADISON_STAFF_ZERNIO_IDS ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => /^[0-9a-f]{24}$/.test(entry));
}

/** One way to sign in of a user: a row of better-auth's account table. */
export type SignInAccount = { providerId: string; accountId: string; idToken: string | null };

/**
 * The address of a Google account, from the id token of its last sign-in here: Google sent it straight to the server, which keeps it
 * in the account row. Null when Google does not say that it is verified, and when the token is of another account.
 */
function googleAddress({ accountId, idToken }: SignInAccount): string | null {
  try {
    const claims = JSON.parse(Buffer.from(idToken?.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
    if (claims.sub !== accountId || claims.email_verified !== true || typeof claims.email !== 'string') return null;
    return claims.email.trim().toLowerCase();
  } catch {
    return null;
  }
}

/**
 * The rule of the admin page: cloud mode, and each way to sign in that the person has is one of staff. A Google account counts by its
 * own address, on `MADISON_STAFF_EMAILS`; a Zernio account by its id, on `MADISON_STAFF_ZERNIO_IDS`. Only these two lists
 * count.
 */
export function isCloudStaff(accounts: readonly SignInAccount[], env: Env = process.env): boolean {
  if (!isCloudMode(env) || accounts.length === 0) return false;
  const emails = cloudStaffEmails(env);
  const zernioIds = cloudStaffZernioIds(env);
  return accounts.every((account) => {
    if (account.providerId === 'google') return emails.includes(googleAddress(account) ?? '');
    return account.providerId === 'zernio' && zernioIds.includes(account.accountId);
  });
}

export type CloudStaff = { userId: string; email: string; name: string };

/**
 * For the admin page and each of its server actions: the staff member, or a 404 for anyone else (signed out, not staff,
 * or a self-hosted install), so the page does not show that it exists. Each server action calls it again: an action is a
 * request of its own.
 */
export async function requireCloudStaff(): Promise<CloudStaff> {
  if (!isCloudMode() || isLocalAuth()) notFound();
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) notFound();
  const { providerId, accountId, idToken, userId } = madisonAuthAccounts;
  const accounts = await getDb().select({ providerId, accountId, idToken }).from(madisonAuthAccounts).where(eq(userId, session.user.id));
  if (!isCloudStaff(accounts)) {
    // A member of staff with one more account, such as the Zernio one of an older Madison: the log names it. Ask the person
    // for the id of their Zernio account, and add that one to MADISON_STAFF_ZERNIO_IDS; a Google account needs its address on the
    // other list.
    const missing = accounts.filter((account) => !isCloudStaff([account]));
    if (missing.length < accounts.length)
      console.warn(
        '[admin] not opened, an account of this person does not count as staff:',
        missing.map((one) => `${one.providerId} ${one.accountId}`).join(', '),
      );
    notFound();
  }
  return { userId: session.user.id, email: session.user.email, name: session.user.name };
}
