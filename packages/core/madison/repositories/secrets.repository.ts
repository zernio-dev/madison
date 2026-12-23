import { and, eq, ne } from 'drizzle-orm';
import { madisonSecrets } from '../../db/schema/madison-secrets';
import { type AuditDetail, recordAudit } from '../audit-log';
import { holdWorkspace } from '../hold-workspace';
import { workspaceContext } from '../workspace-context';
import type { MadisonDb } from '../types';

const t = madisonSecrets;

/** The workspace of a row that is of the whole install and holds nothing sealed (zernio-login/install-owner.ts). No company can have this id. */
export const NO_WORKSPACE_ID = '*';
/** That row: the install waits for a new owner (scripts/new-owner). The one row of this table that is not sealed. */
export const OWNER_OPEN = 'zernio-owner-open';

interface Secret {
  workspaceId: string;
  name: string;
}

export async function findSecret(db: MadisonDb, { workspaceId, name }: Secret): Promise<{ sealed: string; last4: string } | null> {
  const [row] = await db
    .select({ sealed: t.sealed, last4: t.last4 })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.name, name)))
    .limit(1);
  return row ?? null;
}

/** When the value was saved. Null when there is none. */
export async function secretSavedAt(db: MadisonDb, { workspaceId, name }: Secret): Promise<Date | null> {
  const [row] = await db
    .select({ at: t.updatedAt })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.name, name)))
    .limit(1);
  return row?.at ?? null;
}

/** A workspace other than `workspaceId` that has the secret `name`, or null when none has. */
export async function findSecretElsewhere(db: MadisonDb, { workspaceId, name }: Secret): Promise<string | null> {
  const [row] = await db
    .select({ workspaceId: t.workspaceId })
    .from(t)
    .where(and(ne(t.workspaceId, workspaceId), eq(t.name, name)))
    .orderBy(t.workspaceId)
    .limit(1);
  return row?.workspaceId ?? null;
}

/** A key's row (`zernio-api-key`, `openai-api-key`...), not a setting kept in the same table (`model-choice`): its changes are audited. */
const isKey = (name: string) => name.endsWith('-key');

/** The person of the request in a hosted workspace (`withMadisonRequest`), whom the audit names when the caller names nobody. */
const requestPerson = (): string | null => workspaceContext()?.userId ?? null;

/**
 * A new value replaces the old one, which is then gone. A key's change also writes an audit row (`key.changed`, with its name and
 * last 4 characters), in the same transaction. `actorUserId`: the person; by default the one of the request, if any. `about`: more plain facts
 * for that row.
 */
export async function putSecret(
  db: MadisonDb,
  {
    workspaceId,
    name,
    sealed,
    last4,
    actorUserId = requestPerson(),
    about,
  }: Secret & { sealed: string; last4: string; actorUserId?: string | null; about?: AuditDetail },
): Promise<void> {
  await db.transaction(async (tx) => {
    await holdWorkspace(tx, workspaceId);
    await tx
      .insert(t)
      .values({ workspaceId, name, sealed, last4 })
      .onConflictDoUpdate({ target: [t.workspaceId, t.name], set: { sealed, last4, updatedAt: new Date() } });
    if (isKey(name)) await recordAudit(tx, { workspaceId, action: 'key.changed', actorUserId, detail: { ...about, name, last4 } });
  });
}

/**
 * Writes a value only when the workspace has none of this name: of two writers at the same moment, in one process or in two, the
 * row's primary key lets one through. True for the one that wrote. Not for a key: it writes no audit row.
 */
export async function putSecretOnce(
  db: MadisonDb,
  { workspaceId, name, sealed, last4 }: Secret & { sealed: string; last4: string },
): Promise<boolean> {
  const written = await db.insert(t).values({ workspaceId, name, sealed, last4 }).onConflictDoNothing().returning({ name: t.name });
  return written.length > 0;
}

/** Replaces a value only while it is still the one that the caller read. False when another writer was first. Not for a key, as above. */
export async function replaceSecret(
  db: MadisonDb,
  { workspaceId, name }: Secret,
  { was, sealed }: { was: string; sealed: string },
): Promise<boolean> {
  const written = await db
    .update(t)
    .set({ sealed, updatedAt: new Date() })
    .where(and(eq(t.workspaceId, workspaceId), eq(t.name, name), eq(t.sealed, was)))
    .returning({ name: t.name });
  return written.length > 0;
}

/** Removes a value. Nothing happens when there is none; a key that was there leaves an audit row (`key.removed`, with `about`). */
export async function deleteSecret(
  db: MadisonDb,
  { workspaceId, name, actorUserId = requestPerson(), about }: Secret & { actorUserId?: string | null; about?: AuditDetail },
): Promise<void> {
  await db.transaction(async (tx) => {
    const removed = await tx
      .delete(t)
      .where(and(eq(t.workspaceId, workspaceId), eq(t.name, name)))
      .returning({ name: t.name });
    if (removed.length > 0 && isKey(name))
      await recordAudit(tx, { workspaceId, action: 'key.removed', actorUserId, detail: { ...about, name } });
  });
}
