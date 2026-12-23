import { desc, eq, inArray, sql } from 'drizzle-orm';

import type { Database } from '../../db/client';
import { madisonAuthAccounts } from '../../db/schema/madison-auth';
import { madisonSignups } from '../../db/schema/madison-signups';

/** Google's own id, as the sign-ups have always kept it; Zernio's with its name before it, so the two cannot meet. */
const subjectOf = ({ provider, accountId }: { provider: string; accountId: string }): string | null =>
  !accountId ? null : provider === 'google' ? accountId : provider === 'zernio' ? `zernio:${accountId}` : null;

/**
 * The key of a person's one free workspace (`madison_signups.google_subject`), from the accounts that they sign in with. A person with
 * both a Google and a Zernio account has one place, not two: the key that has a sign-up already, else Google's. Null for a user
 * with no such account.
 */
export async function signUpSubjectOf(db: Database, userId: string): Promise<string | null> {
  const accounts = await db
    .select({ provider: madisonAuthAccounts.providerId, accountId: madisonAuthAccounts.accountId })
    .from(madisonAuthAccounts)
    .where(eq(madisonAuthAccounts.userId, userId));
  const subjects = accounts
    .sort((a, b) => a.provider.localeCompare(b.provider))
    .map(subjectOf)
    .filter((subject) => subject !== null);
  if (subjects.length < 2) return subjects[0] ?? null;
  const [earlier] = await db
    .select({ subject: madisonSignups.googleSubject })
    .from(madisonSignups)
    .where(inArray(madisonSignups.googleSubject, subjects))
    .orderBy(desc(sql`${madisonSignups.workspaceAt} is not null`), madisonSignups.googleSubject)
    .limit(1);
  return earlier?.subject ?? subjects[0]!;
}
