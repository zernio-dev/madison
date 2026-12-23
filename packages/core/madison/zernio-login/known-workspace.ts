import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';

import { madisonAuthUsers } from '../../db/schema/madison-auth';
import { madisonAudit } from '../../db/schema/madison-tenancy';
import { secretSavedAt } from '../repositories/secrets.repository';
import type { MadisonDb } from '../types';
import { readZernioLogin, ZERNIO_LOGIN_NAME, type ZernioLogin } from './login';
import type { ZernioSource } from '../workspace-chat-rpc';

type Settings = Record<string, string | undefined>;

const KEY = 'zernio-api-key';

/**
 * The Zernio workspace that this Madison works with: the one of its login, also of a login that ended; else the one of its key; else the
 * one of the last login or key that it worked with. The audit log says the last two. Null when nothing says it.
 */
export async function readKnownWorkspace(db: MadisonDb, workspaceId: string, settings: Settings): Promise<string | null> {
  const stored = await readZernioLogin(db, workspaceId, settings);
  if ('login' in stored) return stored.login.zernioWorkspaceId;
  const a = madisonAudit;
  const of = (name: string) => sql`${a.detail} ->> 'name' = ${name}`;
  // Older lines about a removal do not name the workspace: the line before them does.
  const named = sql`${a.detail} -> 'zernioWorkspaceId' is not null`;
  const aboutLogin = and(inArray(a.action, ['key.changed', 'key.removed']), of(ZERNIO_LOGIN_NAME), named);
  const saved = and(eq(a.action, 'key.changed'), of(KEY));
  // A key that a person removed names its workspace. One that went with a login names none: it was of another one.
  const any = or(saved, aboutLogin, and(eq(a.action, 'key.removed'), of(KEY), named));
  const hasKey = stored.state === 'none' && (await secretSavedAt(db, { workspaceId, name: KEY })) !== null;
  // A login that does not open is still the one that Madison worked with, and not a key beside it.
  const lines = stored.state !== 'none' ? aboutLogin : hasKey ? saved : any;
  const [last] = await db
    .select({ detail: a.detail })
    .from(a)
    .where(and(eq(a.workspaceId, workspaceId), lines))
    .orderBy(desc(a.createdAt))
    .limit(1);
  return idOf(last?.detail);
}

const idOf = (detail: Record<string, unknown> | null | undefined): string | null =>
  typeof detail?.zernioWorkspaceId === 'string' ? detail.zernioWorkspaceId : null;

/** The Zernio workspace of the stored API key, as the audit log names it. */
export async function readKeyWorkspace(db: MadisonDb, workspaceId: string): Promise<string | null> {
  const a = madisonAudit;
  const [last] = await db
    .select({ detail: a.detail })
    .from(a)
    .where(and(eq(a.workspaceId, workspaceId), eq(a.action, 'key.changed'), sql`${a.detail} ->> 'name' = ${KEY}`))
    .orderBy(desc(a.createdAt))
    .limit(1);
  return idOf(last?.detail);
}

/**
 * Whether this Madison ever had a login or a key, or a person who used it. Before that, the ad accounts of a new `madison.yaml` are only
 * text, and tie it to no Zernio workspace.
 */
export async function wasEverConnected(db: MadisonDb, workspaceId: string): Promise<boolean> {
  const a = madisonAudit;
  const of = inArray(sql`${a.detail} ->> 'name'`, [ZERNIO_LOGIN_NAME, KEY]);
  const [row] = await db
    .select({ id: a.id })
    .from(a)
    .where(and(eq(a.workspaceId, workspaceId), eq(a.action, 'key.changed'), of))
    .limit(1);
  if (row) return true;
  return (await db.select({ id: madisonAuthUsers.id }).from(madisonAuthUsers).limit(1)).length > 0;
}

/** The login decides when there is one, as for the token (workspace-credential.ts). Null without a login or key that opens. */
export async function readZernioSource(db: MadisonDb, workspaceId: string, settings: Settings): Promise<ZernioSource | null> {
  const stored = await readZernioLogin(db, workspaceId, settings);
  if ('login' in stored) return sourceOfLogin(stored.login);
  if (stored.state !== 'none') return null;
  const saved = await secretSavedAt(db, { workspaceId, name: KEY });
  return saved && { zernioWorkspaceId: await readKnownWorkspace(db, workspaceId, settings), since: saved.toISOString() };
}

export const sourceOfLogin = ({ zernioWorkspaceId, connectedAt }: ZernioLogin): ZernioSource => ({ zernioWorkspaceId, since: connectedAt });
