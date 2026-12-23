import { asc, eq, inArray, sql } from 'drizzle-orm';

import type { Database } from '../../db/client';
import { madisonAuthAccounts, madisonAuthUsers } from '../../db/schema/madison-auth';
import { madisonMembers } from '../../db/schema/madison-tenancy';

/** A person of a workspace, as the staff page shows them. */
export interface AdminPerson {
  userId: string;
  name: string;
  email: string;
  role: string;
  /** They signed in with Google with this address. */
  signedInWithGoogle: boolean;
  /** How they sign in: `google`, `zernio`. */
  signIns: string[];
}

/** The people of these workspaces, by workspace, oldest first. It reads across workspaces: give it the staff login. */
export async function listAdminPeople(db: Database, workspaceIds: readonly string[]): Promise<Map<string, AdminPerson[]>> {
  const people = new Map<string, AdminPerson[]>();
  if (workspaceIds.length === 0) return people;
  const m = madisonMembers;
  const u = madisonAuthUsers;
  const a = madisonAuthAccounts;
  const rows = await db
    .select({
      workspaceId: m.organizationId,
      userId: u.id,
      name: u.name,
      email: u.email,
      role: m.role,
      verified: u.emailVerified,
      signIns: sql<string[]>`coalesce(array_agg(${a.providerId} order by ${a.providerId}) filter (where ${a.id} is not null), '{}')`,
    })
    .from(m)
    .innerJoin(u, eq(u.id, m.userId))
    .leftJoin(a, eq(a.userId, u.id))
    .where(inArray(m.organizationId, [...workspaceIds]))
    .groupBy(m.id, m.organizationId, m.role, m.createdAt, u.id, u.name, u.email, u.emailVerified)
    .orderBy(asc(m.createdAt), asc(u.id));
  for (const { workspaceId, verified, ...person } of rows) {
    const signedInWithGoogle = verified && person.signIns.includes('google');
    people.set(workspaceId, [...(people.get(workspaceId) ?? []), { ...person, signedInWithGoogle }]);
  }
  return people;
}
