import { and, eq, gt, notExists, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { getDb } from '../../db';
import { madisonState } from '../../db/schema/madison-state';
import { madisonAudit } from '../../db/schema/madison-tenancy';
import { activeWorkspaceId } from '../active-workspace';

/** The row of `madison_state` that says the person pressed "Open Madison" on the set-up page. No ad account has this id, and its other columns stay empty. */
export const SETUP_DONE = 'install:setup-done';
/**
 * Whether the person finished the set-up page. From then on a missing step never hides the app. A mark from before the cloud
 * adopted the workspace (its `workspace.adopted` audit row, cloud/adopt.ts) does not count: the adoption starts its ad accounts
 * again, so its owner goes through the set-up once more. A Done after the adoption counts.
 */
export async function wasSetupDone(): Promise<boolean> {
  const rows = await getDb()
    .select({ id: madisonState.customerId })
    .from(madisonState)
    .where(
      and(
        eq(madisonState.workspaceId, activeWorkspaceId()),
        eq(madisonState.customerId, SETUP_DONE),
        notExists(adoptedAfter(madisonState.updatedAt)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** The adoption of the workspace, when it is newer than the row that the query looks at, by the time in this column of it. */
export const adoptedAfter = (time: AnyPgColumn) =>
  getDb()
    .select({ id: madisonAudit.id })
    .from(madisonAudit)
    .where(
      and(
        eq(madisonAudit.workspaceId, activeWorkspaceId()),
        eq(madisonAudit.action, 'workspace.adopted'),
        gt(madisonAudit.createdAt, time),
      ),
    );

/**
 * Marks the set-up as finished now: a second press moves the time of the mark, so that a Done after an adoption counts. True for the
 * first press only, also with two tabs at once: one of them makes the row.
 */
export async function markSetupDone(): Promise<boolean> {
  const [row] = await getDb()
    .insert(madisonState)
    .values({ workspaceId: activeWorkspaceId(), customerId: SETUP_DONE })
    .onConflictDoUpdate({ target: [madisonState.workspaceId, madisonState.customerId], set: { updatedAt: new Date() } })
    .returning({ first: sql<boolean>`(xmax = 0)` });
  return row?.first === true;
}
