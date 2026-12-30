import { createHash, randomBytes } from 'node:crypto';

import { and, asc, count, eq, isNull, lt, or } from 'drizzle-orm';

import { ErrorCodes } from '../../api/error-codes';
import { ApiError } from '../../api/errors';
import { madisonAppKeys, type MadisonAppKeyRow } from '../../db/schema/madison-app-keys';
import { madisonAuthUsers } from '../../db/schema/madison-auth';
import { installKind } from '../install-mode';
import type { MadisonDb } from '../types';
import { APP_KEYS_MAX, type AppKeyView, type NewAppKey } from './contract';

/**
 * Whether Madison has an MCP address, where a coding agent talks to it with a key: only a self-hosted install, and only where its owner
 * turned it on (MADISON_MCP_ADDRESS=true). Everywhere else the address and the routes of the keys answer 404.
 */
export const mcpAddressOn = (settings: Record<string, string | undefined> = process.env): boolean =>
  installKind(settings) === 'self-hosted' && settings.MADISON_MCP_ADDRESS === 'true';

const KEY = /^mdk_[A-Za-z0-9_-]{43}$/;
const LAST_USE_STEP_MS = 60_000;

/** What the database knows a key by; null for a text that is no key of Madison. The key has 256 random bits, so a plain hash is enough. */
export const appKeyHash = (key: string): string | null => (KEY.test(key) ? createHash('sha256').update(key).digest('hex') : null);

const toView = ({ id, name, createdAt, lastUsedAt }: MadisonAppKeyRow): AppKeyView => ({
  id,
  name,
  createdAt: createdAt.toISOString(),
  lastUsedAt: lastUsedAt?.toISOString() ?? null,
});

export async function listAppKeys(db: MadisonDb, { workspaceId }: { workspaceId: string }): Promise<AppKeyView[]> {
  const rows = await db.select().from(madisonAppKeys).where(eq(madisonAppKeys.workspaceId, workspaceId)).orderBy(asc(madisonAppKeys.id));
  return rows.map(toView);
}

/** A new key of this person. The answer is the only place that ever has it. */
export async function createAppKey(
  db: MadisonDb,
  { workspaceId, userId, name }: { workspaceId: string; userId: string; name: string },
): Promise<NewAppKey> {
  const [row] = await db.select({ found: count() }).from(madisonAppKeys).where(eq(madisonAppKeys.workspaceId, workspaceId));
  if ((row?.found ?? 0) >= APP_KEYS_MAX)
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: `Madison keeps at most ${APP_KEYS_MAX} keys. Remove one first.`,
    });
  const key = `mdk_${randomBytes(32).toString('base64url')}`;
  const [made] = await db
    .insert(madisonAppKeys)
    .values({ workspaceId, userId, name, keyHash: appKeyHash(key)! })
    .returning();
  return { key, view: toView(made) };
}

/** False when there is no such key. */
export async function removeAppKey(db: MadisonDb, { workspaceId, id }: { workspaceId: string; id: string }): Promise<boolean> {
  const gone = await db
    .delete(madisonAppKeys)
    .where(and(eq(madisonAppKeys.workspaceId, workspaceId), eq(madisonAppKeys.id, id)))
    .returning({ id: madisonAppKeys.id });
  return gone.length > 0;
}

/** Every key of this install ends, as its sessions do: the owner is another one now, or the key that signs them in is. */
export async function endAppKeys(db: Pick<MadisonDb, 'delete'>): Promise<void> {
  await db.delete(madisonAppKeys);
}

export interface AppKeyOwner {
  id: string;
  name: string;
  user: { id: string; email: string; emailVerified: boolean };
}

/** The key with this hash and the person it acts as; null when nobody has it (any more). The caller checks that the person may still use Madison. */
export async function findAppKey(
  db: MadisonDb,
  { workspaceId, keyHash }: { workspaceId: string; keyHash: string },
): Promise<AppKeyOwner | null> {
  const [row] = await db
    .select({
      id: madisonAppKeys.id,
      name: madisonAppKeys.name,
      user: { id: madisonAuthUsers.id, email: madisonAuthUsers.email, emailVerified: madisonAuthUsers.emailVerified },
    })
    .from(madisonAppKeys)
    .innerJoin(madisonAuthUsers, eq(madisonAuthUsers.id, madisonAppKeys.userId))
    .where(and(eq(madisonAppKeys.workspaceId, workspaceId), eq(madisonAppKeys.keyHash, keyHash)))
    .limit(1);
  return row ?? null;
}

export async function noteAppKeyUse(
  db: MadisonDb,
  { workspaceId, id, now = new Date() }: { workspaceId: string; id: string; now?: Date },
): Promise<void> {
  const t = madisonAppKeys;
  await db
    .update(t)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(t.workspaceId, workspaceId),
        eq(t.id, id),
        or(isNull(t.lastUsedAt), lt(t.lastUsedAt, new Date(now.getTime() - LAST_USE_STEP_MS))),
      ),
    );
}
