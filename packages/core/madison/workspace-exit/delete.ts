import { and, eq, getTableName, notLike } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { waitForOpenWork } from '../../db/client';
import { madisonAuthSessions } from '../../db/schema/madison-auth';
import { madisonAudit, madisonUsage, madisonWorkspaces } from '../../db/schema/madison-tenancy';
import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { logger } from '../../logger';
import { recordAudit } from '../audit-log';
import type { MadisonQueries } from '../types';
import { assertOwner, type InWorkspace } from './export';
import type { WorkspaceStores } from './stores';
import { STAFF_AUDIT, WORKSPACE_TABLES, workspaceColumn } from './tables';

/**
 * The table whose rows a delete keeps: the workspace's dollars, turns and jobs of each day, as numbers only. The kill switch
 * adds up today's rows of all workspaces (limits/kill-switch.ts), so a delete must not take spend out of that sum.
 */
export const KEPT_TABLES: readonly PgTable[] = [madisonUsage];

/**
 * Every row of the workspace in every table, but those of KEPT_TABLES and the audit rows of STAFF_AUDIT, which the owner must not be able to wipe by
 * deleting the workspace. The number of rows removed, by table. The
 * workspace's own row is not removed but emptied: it stays as a tombstone, status `deleting`, so that its id (which a person
 * chose) is never given to a new workspace, which would then see what was left under that id (files written late, old sessions).
 */
export async function deleteWorkspaceRows(db: MadisonQueries, workspaceId: string): Promise<Record<string, number>> {
  const removed: Record<string, number> = {};
  for (const table of WORKSPACE_TABLES) {
    if (KEPT_TABLES.includes(table)) continue;
    const own = eq(workspaceColumn(table), workspaceId);
    const { rowCount } = await db.delete(table).where(table === madisonAudit ? and(own, notLike(madisonAudit.action, STAFF_AUDIT)) : own);
    removed[getTableName(table)] = rowCount ?? 0;
  }
  await db
    .update(madisonWorkspaces)
    .set({ name: workspaceId, logo: null, metadata: null, zernioWorkspaceId: null, status: 'deleting', updatedAt: new Date() })
    .where(eq(madisonWorkspaces.id, workspaceId));
  return removed;
}

/**
 * Whether a hosted Madison took this workspace over from an older install (cloud/adopt.ts). Such a workspace is a whole
 * install's data, and is not deleted from the app.
 */
export async function isAdopted(db: MadisonQueries, workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: madisonAudit.id })
    .from(madisonAudit)
    .where(and(eq(madisonAudit.workspaceId, workspaceId), eq(madisonAudit.action, 'workspace.adopted')))
    .limit(1);
  return row !== undefined;
}

/**
 * Locks the workspace's row until the transaction ends, so that two deletes at once go one after the other, and says whether an
 * earlier one, by this same person, came to its end: that one is then the answer, and its audit row stays as it is.
 */
async function lockAndLook(db: MadisonQueries, workspaceId: string, userId: string): Promise<{ deleted: boolean }> {
  await db.select({ id: madisonWorkspaces.id }).from(madisonWorkspaces).where(eq(madisonWorkspaces.id, workspaceId)).for('update');
  const [record] = await db
    .select({ id: madisonAudit.id })
    .from(madisonAudit)
    .where(
      and(eq(madisonAudit.workspaceId, workspaceId), eq(madisonAudit.action, 'workspace.deleted'), eq(madisonAudit.actorUserId, userId)),
    )
    .limit(1);
  return { deleted: record !== undefined };
}

/**
 * Deletes a hosted workspace for good, for its owner, who typed its id to confirm (`confirm`). In this order, so that a delete
 * that fails halfway can be run again and goes on:
 *
 * 1. The workspace's status turns `deleting`: new work for it stops, and its members lose their access at once (the owner
 *    check is in the same step, and the check that it is no adopted workspace).
 * 2. Its runs stop, and its Durable Object state and its sandbox go (`stores.state`).
 * 3. Once the transactions that were open before the mark have ended (`waitForOpenWork`), its files in R2 go: the brain, its images, the saved agent sessions (`stores.brain`).
 * 4. In one transaction: every row of the workspace in every table (tables.ts), its members and invites among them, and one
 *    audit row `workspace.deleted` with the number of rows removed by table. What stays holds nothing of the workspace's data:
 *    that audit row (the record of who deleted it, and when), staff's `limits.*` audit rows, and the workspace's own row, emptied,
 *    as a tombstone that keeps its id from being used again (status `deleting` for good), and its usage of each day in numbers
 *    (KEPT_TABLES). Every session in the workspace ends. The sign-up's record (`madison_signups`) stays too:
 *    it says when the Google account may have a new free workspace (cloud/new-workspace.ts).
 * 5. Its Zernio login ends at Zernio (`takeLogin` read it in step 4), and its files go again: a request that was under way in step 3 may have written one since. The rows are gone by then, so a
 *    failure here is logged and does not fail the delete.
 *
 * A delete that fails before step 4 leaves the workspace `deleting`, with its owner: the same call again goes on. Two calls at
 * once are safe: the one that comes second to step 4 finds the work done, and answers as the first.
 *
 * Work that began before the delete writes nothing after it: every transaction of a workspace refuses one that is `deleting`
 * (`WorkspaceDeletedError` of db/client.ts), the rule set-up asks before each write to Zernio (services/sync-rules.ts), a change of
 * the brain clears what it wrote (brain/store/r2.ts), and the Durable Object is closed.
 */
export async function deleteWorkspace({
  workspaceId,
  confirm,
  owner,
  inWorkspace,
  stores,
  takeLogin,
}: {
  workspaceId: string;
  /** What the owner typed: it must be the workspace's id. */
  confirm: unknown;
  /** Only a hosted workspace is deleted here: a self-hosted owner drops their own database and folder. */
  owner: { kind: 'member-row'; userId: string };
  inWorkspace: InWorkspace;
  stores: WorkspaceStores;
  /**
   * Reads the workspace's Zernio login in the transaction that removes it, and gives what ends it at Zernio after the commit: whether
   * Zernio confirmed it. A delete that fails before keeps the login for the next try.
   */
  takeLogin: (db: MadisonQueries) => Promise<() => Promise<boolean>>;
}): Promise<{ removed: Record<string, number>; loginEnded: boolean }> {
  if (confirm !== workspaceId)
    throw new ApiError({
      code: ErrorCodes.INVALID_FIELD_VALUE,
      status: 400,
      param: 'confirm',
      message: 'Type the id of the workspace to confirm that it goes, with all its data',
    });
  const before = await inWorkspace(workspaceId, async (db) => {
    if ((await lockAndLook(db, workspaceId, owner.userId)).deleted) return { removed: {}, loginEnded: true };
    await assertOwner(db, workspaceId, owner);
    if (await isAdopted(db, workspaceId))
      throw new ApiError({
        code: ErrorCodes.INVALID_RESOURCE_STATE,
        status: 409,
        message: 'This workspace came from an older Madison, and cannot be deleted here',
      });
    const marked = await db
      .update(madisonWorkspaces)
      .set({ status: 'deleting', updatedAt: new Date() })
      .where(eq(madisonWorkspaces.id, workspaceId))
      .returning({ id: madisonWorkspaces.id });
    if (marked.length === 0) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'No such workspace' });
    return null;
  });
  if (before) return before;
  await stores.state.destroy(workspaceId);
  // MadisonQueries names no `execute`; every drizzle transaction has it.
  await inWorkspace(workspaceId, (db) =>
    db.transaction((tx) => waitForOpenWork(tx as unknown as Parameters<typeof waitForOpenWork>[0], workspaceId)),
  );
  await stores.brain.deleteAll(workspaceId);
  const { removed, endLogin } = await inWorkspace(workspaceId, (db) =>
    db.transaction(async (tx) => {
      if ((await lockAndLook(tx, workspaceId, owner.userId)).deleted) return { removed: {}, endLogin: async () => true };
      await assertOwner(tx, workspaceId, owner);
      const end = await takeLogin(tx);
      const counts = await deleteWorkspaceRows(tx, workspaceId);
      await tx.delete(madisonAuthSessions).where(eq(madisonAuthSessions.activeOrganizationId, workspaceId));
      await recordAudit(tx, { workspaceId, action: 'workspace.deleted', actorUserId: owner.userId, detail: { removed: counts } });
      return { removed: counts, endLogin: end };
    }),
  );
  const loginEnded = await endLogin().catch(() => false);
  if (!loginEnded) logger.warn(`[workspace/delete] Zernio did not confirm that the login of ${workspaceId} ended`);
  await stores.brain.deleteAll(workspaceId).catch((error: unknown) => {
    logger.error(`[workspace/delete] the last look for files of ${workspaceId} failed`, { error });
  });
  return { removed, loginEnded };
}
