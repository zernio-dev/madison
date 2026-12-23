import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { newDatabaseId } from '../../api/database-id';
import type { Database } from '../../db/client';
import { madisonAuthAccounts, madisonAuthUsers, madisonAuthVerifications } from '../../db/schema/madison-auth';

/**
 * A Zernio login joins an existing user of a hosted Madison after one sign-in with Google, the way that they used before. When a
 * sign-in with Zernio meets the address of a user, `holdJoin` keeps it: for one browser (the token is its cookie, the table has only the
 * SHA-256), one Zernio account and that one user, for ten minutes. A sign-in with Google as that user, in the same browser, then
 * uses it up (`joinHeld`), once.
 */
const HELD_MS = 10 * 60 * 1000;
export const HELD_SECONDS = HELD_MS / 1000;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const KEY_PATTERN = /^zernio-join:[0-9a-f]{64}$/;
const heldSchema = z.object({ zernioUserId: z.string().min(1), userId: z.string().min(1) });

/** The name of a held join in madison_auth_verifications, from the token of the browser; null for no such token. */
export const heldKeyOf = (token: string): string | null =>
  TOKEN_PATTERN.test(token) ? `zernio-join:${createHash('sha256').update(token).digest('hex')}` : null;

/** Keeps the join, and gives the token for the browser. Null when nobody has the address. */
export async function holdJoin(
  db: Database,
  { zernioUserId, email }: { zernioUserId: string; email: string },
  now = new Date(),
): Promise<string | null> {
  const [user] = await db
    .select({ id: madisonAuthUsers.id })
    .from(madisonAuthUsers)
    .where(eq(madisonAuthUsers.email, email.trim().toLowerCase()))
    .limit(1);
  if (!user) return null;
  const token = randomBytes(32).toString('base64url');
  await db.insert(madisonAuthVerifications).values({
    id: newDatabaseId(),
    identifier: heldKeyOf(token)!,
    value: JSON.stringify({ zernioUserId, userId: user.id }),
    expiresAt: new Date(now.getTime() + HELD_MS),
    createdAt: now,
    updatedAt: now,
  });
  return token;
}

const v = madisonAuthVerifications;
const live = (key: string, now: Date) => and(eq(v.identifier, key), gt(v.expiresAt, now));

/** Whether the join is still held: the sign-in with Google asks before it starts. */
export async function isHeld(db: Database, key: string, now = new Date()): Promise<boolean> {
  if (!KEY_PATTERN.test(key)) return false;
  return (await db.select({ id: v.id }).from(v).where(live(key, now)).limit(1)).length > 0;
}

export type Joined =
  | { kind: 'joined'; account: { id: string; userId: string; providerId: 'zernio' } }
  /** It is over, or was used. */
  | { kind: 'ended' }
  /** Another user signed in than the one of the address. The join stays held. */
  | { kind: 'other-user' }
  /** That user has a Zernio account already, or that Zernio account a user. */
  | { kind: 'taken' };

/** The user who just signed in with Google gets the held Zernio account. One transaction: the join is used up with the new row, or not at all. */
export async function joinHeld(db: Database, { key, userId }: { key: string; userId: string }, now = new Date()): Promise<Joined> {
  if (!KEY_PATTERN.test(key)) return { kind: 'ended' };
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ id: v.id, value: v.value }).from(v).where(live(key, now)).for('update').limit(1);
    if (!row) return { kind: 'ended' } as const;
    const held = heldSchema.parse(JSON.parse(row.value));
    if (held.userId !== userId) return { kind: 'other-user' } as const;
    await tx.delete(v).where(eq(v.id, row.id));
    const [account] = await tx
      .insert(madisonAuthAccounts)
      .values({ id: newDatabaseId(), accountId: held.zernioUserId, providerId: 'zernio', userId, createdAt: now, updatedAt: now })
      // The unique indexes of the table: one Zernio account per user, and one user per Zernio account.
      .onConflictDoNothing()
      .returning({ id: madisonAuthAccounts.id });
    if (!account) return { kind: 'taken' } as const;
    return { kind: 'joined', account: { id: account.id, userId, providerId: 'zernio' } } as const;
  });
}

/** The Zernio account that this user signs in with, or null. */
export async function zernioAccountOf(db: Database, userId: string): Promise<string | null> {
  const a = madisonAuthAccounts;
  const [row] = await db
    .select({ id: a.accountId })
    .from(a)
    .where(and(eq(a.userId, userId), eq(a.providerId, 'zernio')))
    .limit(1);
  return row?.id ?? null;
}

/**
 * How many users have a Google login and no Zernio login yet. Where people sign in with Zernio alone, the sign-in with Google stays
 * open for them, and for nobody else: at zero it is closed.
 */
export async function countGoogleOnly(db: Database): Promise<number> {
  const google = madisonAuthAccounts;
  const zernio = alias(madisonAuthAccounts, 'zernio');
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(google)
    .where(
      and(
        eq(google.providerId, 'google'),
        notExists(
          db
            .select({ id: zernio.id })
            .from(zernio)
            .where(and(eq(zernio.userId, google.userId), eq(zernio.providerId, 'zernio'))),
        ),
      ),
    );
  return row?.count ?? 0;
}
