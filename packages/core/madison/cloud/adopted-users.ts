import { and, eq, isNull, ne, sql } from 'drizzle-orm';

import { type Database, withWorkspace } from '../../db/client';
import { madisonAdoptedUsers } from '../../db/schema/madison-adopted-users';
import { madisonAuthAccounts, madisonAuthUsers } from '../../db/schema/madison-auth';
import { recordAudit } from '../audit-log';
import { workspacesOfPerson } from './sign-up';

/** The two ways to sign in to a hosted Madison, as better-auth names their account rows. */
export type SignInProvider = 'google' | 'zernio';

/**
 * Whether the sign-in of a hosted Madison may add a sign-in account (better-auth's account row) of `provider` to the user `userId`:
 * - a user with no account and no adoption mark: a new user (the sign-in makes the user, then its account), or one whose
 *   first sign-in stopped between the two writes, which never got a session or a workspace and so heals here.
 * A Zernio account goes to a new user only: an existing one gets it with a sign-in of their own (`joinHeld` of zernio-join.ts). Google:
 * - a user of an adopted older Madison (adopt.ts), marked in madison_adopted_users at the user's present address, once,
 *   with or without an account: this call uses the mark up, so a second Google account at the same address does not link; or
 * - where Madison has a client at Zernio (`bothKnown`), a user with a Zernio account and no Google account, once.
 * Any other existing user gets no second account. better-auth links only the same address, and only for a user with the mark
 * `email_verified` (cloud-auth.ts).
 */
export async function mayAddAccount(
  db: Database,
  userId: string,
  provider: SignInProvider,
  { bothKnown, now = new Date() }: { bothKnown: boolean; now?: Date },
): Promise<boolean> {
  const accounts = await db
    .select({ provider: madisonAuthAccounts.providerId })
    .from(madisonAuthAccounts)
    .where(eq(madisonAuthAccounts.userId, userId));
  const has = (name: SignInProvider) => accounts.some((account) => account.provider === name);
  const [mark] = await db
    .select({ linkedAt: madisonAdoptedUsers.linkedAt })
    .from(madisonAdoptedUsers)
    .where(eq(madisonAdoptedUsers.userId, userId));
  if (accounts.length === 0 && !mark) return true;
  if (provider === 'zernio') return false;
  // An unused mark is for the first account that comes: it goes below, at the address that was marked only.
  if (bothKnown && has('zernio') && !has('google') && (!mark || mark.linkedAt)) return true;
  // One statement, so two sign-ins at once cannot both use the mark.
  const used = await db
    .update(madisonAdoptedUsers)
    .set({ linkedAt: now, updatedAt: now })
    .where(
      and(
        eq(madisonAdoptedUsers.userId, userId),
        isNull(madisonAdoptedUsers.linkedAt),
        eq(
          madisonAdoptedUsers.email,
          sql`(select lower(trim(${madisonAuthUsers.email})) from ${madisonAuthUsers} where ${madisonAuthUsers.id} = ${userId})`,
        ),
      ),
    )
    .returning({ userId: madisonAdoptedUsers.userId });
  return used.length === 1;
}

/**
 * After a new account row: when the person had one already, they have a second way to sign in now, and the audit log of each workspace
 * that they are in keeps that. Each row is written in its own workspace, as row-level security asks.
 */
export async function recordAddedSignIn(
  db: Database,
  { id, userId, providerId: provider }: { id: string; userId: string; providerId: string },
): Promise<void> {
  const a = madisonAuthAccounts;
  const [before] = await db
    .select({ id: a.id })
    .from(a)
    .where(and(eq(a.userId, userId), ne(a.id, id)))
    .limit(1);
  if (!before) return;
  for (const { workspaceId } of await workspacesOfPerson(db, userId))
    await withWorkspace(workspaceId, (tx) =>
      recordAudit(tx, { workspaceId, action: 'member.sign_in_added', actorUserId: userId, detail: { provider } }),
    );
}
