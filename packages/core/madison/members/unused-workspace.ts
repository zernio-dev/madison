import { and, count, eq, getTableName, gt, like, ne, not, type SQL, sql } from 'drizzle-orm';
import {
  madisonAudit,
  madisonChatEvents,
  madisonChatReports,
  madisonChatRoutines,
  madisonChatSessions,
  madisonInvites,
  madisonMembers,
  madisonOwnRules,
  madisonRuleFollows,
  madisonRulesSetup,
  madisonRuleSuggestionDenials,
  madisonSecrets,
  madisonSignups,
  madisonState,
  madisonUsage,
  madisonWorkspaceLimits,
  madisonWorkspaces,
  madisonWorkspaceSettings,
} from '../../db';
import { WORKSPACE_SETTING } from '../../db/workspace-setting';
import { recordAudit } from '../audit-log';
import type { MadisonQueries } from '../types';
import { deleteWorkspaceRows } from '../workspace-exit/delete';
import { WORKSPACE_TABLES, workspaceColumn } from '../workspace-exit/tables';
import { ZERNIO_LOGIN_NAME } from '../zernio-login/login';

import type { RunsStatements } from './waiting-invites';

// A hosted Madison makes a workspace at a person's first sign-in, and a person has one. So joining another replaces theirs, and only
// one that nobody ever used. The sign-in never loads this file: only the join from the offer's page does (apps/web/libs/join.ts).

/** What a workspace holds, in the words of the page that says so. `data` is anything that this list does not name. */
export type WorkspaceUse = 'key' | 'accounts' | 'brain' | 'chat' | 'rules' | 'people' | 'data';

const CHAT = new Set<string>([madisonChatReports, madisonChatEvents, madisonChatSessions, madisonChatRoutines].map(getTableName));
const RULES = new Set<string>([madisonOwnRules, madisonRuleFollows, madisonRuleSuggestionDenials, madisonRulesSetup].map(getTableName));
/**
 * The tables whose rows alone do not mean that somebody used the workspace. Each is looked at by itself in `usesOf`, but the
 * limits that staff set and the audit. A row in ANY other table counts, so a new table counts until somebody decides otherwise.
 */
const LOOKED_AT = new Set<string>(
  [madisonMembers, madisonInvites, madisonWorkspaceSettings, madisonState, madisonUsage, madisonWorkspaceLimits, madisonAudit].map(
    getTableName,
  ),
);
/** The sign-in with Zernio connects the workspace by itself, so its login alone is no use of it: the person connects again anywhere. */
const notTheLogin = (table: (typeof WORKSPACE_TABLES)[number]) =>
  table === madisonSecrets ? ne(madisonSecrets.name, ZERNIO_LOGIN_NAME) : undefined;
const useOfTable = (table: string): WorkspaceUse =>
  table === getTableName(madisonSecrets) ? 'key' : CHAT.has(table) ? 'chat' : RULES.has(table) ? 'rules' : 'data';

/**
 * What the workspace holds that a person would miss, but for the brain, which is not in Postgres. Empty for one that nobody
 * used. `db` is the workspace's (row-level security).
 */
export async function usesOf(db: MadisonQueries, workspaceId: string, now = new Date()): Promise<Set<WorkspaceUse>> {
  const uses = new Set<WorkspaceUse>();
  const [settings] = await db
    .select({ settings: madisonWorkspaceSettings.settings })
    .from(madisonWorkspaceSettings)
    .where(eq(madisonWorkspaceSettings.workspaceId, workspaceId));
  const accounts = settings?.settings.accounts;
  if (Array.isArray(accounts) ? accounts.length > 0 : accounts !== undefined && accounts !== null) uses.add('accounts');
  for (const table of WORKSPACE_TABLES) {
    const name = getTableName(table);
    if (LOOKED_AT.has(name)) continue;
    const [row] = await db
      .select({ count: count() })
      .from(table)
      .where(and(eq(workspaceColumn(table), workspaceId), notTheLogin(table)));
    if ((row?.count ?? 0) > 0) uses.add(useOfTable(name));
  }
  const some = async (table: typeof madisonMembers | typeof madisonInvites | typeof madisonState | typeof madisonUsage, where?: SQL) => {
    const [row] = await db.select({ count: count() }).from(table).where(where);
    return row?.count ?? 0;
  };
  if ((await some(madisonMembers, eq(madisonMembers.organizationId, workspaceId))) > 1) uses.add('people');
  const i = madisonInvites;
  if ((await some(i, and(eq(i.organizationId, workspaceId), eq(i.status, 'pending'), gt(i.expiresAt, now)))) > 0) uses.add('people');
  // `install:` rows are the place in the set-up; any other row is of an ad account.
  if ((await some(madisonState, and(eq(madisonState.workspaceId, workspaceId), not(like(madisonState.customerId, 'install:%'))))) > 0)
    uses.add('data');
  // Not the dollars: the row of a new workspace can have what the person's last one spent this month (cloud/sign-up.ts).
  const u = madisonUsage;
  if ((await some(u, and(eq(u.workspaceId, workspaceId), sql`(${u.turns} > 0 or ${u.jobs} > 0)`))) > 0) uses.add('chat');
  return uses;
}

/** The free workspace that the sign-up made for this person: the only one that a join may replace. */
export async function isOwnFreeWorkspace(db: Pick<MadisonQueries, 'select'>, workspaceId: string, userId: string): Promise<boolean> {
  const s = madisonSignups;
  const [row] = await db
    .select({ id: s.googleSubject })
    .from(s)
    .where(and(eq(s.freeWorkspaceId, workspaceId), eq(s.userId, userId)))
    .limit(1);
  return row !== undefined;
}

/**
 * Removes the person's own workspace that nobody used, inside the transaction of a join, so that both happen or none. It takes
 * only the workspace that the sign-up made for this person: an adopted one, a test one or another person's never. False when it
 * is not that, or holds anything: the caller must then end the transaction with an error. The lock on the workspace's row keeps
 * a key and an ad account out until the end (hold-workspace.ts). The rows go as in a workspace's delete (workspace-exit/delete.ts),
 * whose counts are a second look at every other table. The brain is not in Postgres: `brainIsEmpty` reads it, as the last step.
 * The sign-up's record stays as it is: from the next day, the person may have a new free workspace (cloud/new-workspace.ts). The
 * transaction is left in this workspace. `takeLogin` reads its Zernio login, which the caller ends at Zernio after the commit.
 */
export async function removeUnusedWorkspace(
  tx: MadisonQueries & RunsStatements,
  {
    workspaceId,
    userId,
    brainIsEmpty,
    takeLogin,
  }: {
    workspaceId: string;
    userId: string;
    brainIsEmpty: () => Promise<boolean>;
    takeLogin: (db: MadisonQueries) => Promise<void>;
  },
  now = new Date(),
): Promise<boolean> {
  await tx.execute(sql`select set_config(${WORKSPACE_SETTING}, ${workspaceId}, true)`);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('madison_people'), hashtext(${workspaceId}))`);
  const w = madisonWorkspaces;
  const [workspace] = await tx.select({ status: w.status }).from(w).where(eq(w.id, workspaceId)).for('update');
  if (workspace?.status !== 'active') return false;
  if (!(await isOwnFreeWorkspace(tx, workspaceId, userId))) return false;
  if ((await usesOf(tx, workspaceId, now)).size > 0) return false;
  await takeLogin(tx);
  await tx.delete(madisonSecrets).where(and(eq(madisonSecrets.workspaceId, workspaceId), eq(madisonSecrets.name, ZERNIO_LOGIN_NAME)));
  const removed = await deleteWorkspaceRows(tx, workspaceId);
  const late = Object.entries(removed).some(([table, rows]) => rows > 0 && !LOOKED_AT.has(table));
  if (late || removed[getTableName(madisonMembers)] !== 1) return false;
  await recordAudit(tx, { workspaceId, action: 'workspace.deleted', actorUserId: userId, detail: { unused: true, removed } });
  return brainIsEmpty();
}
