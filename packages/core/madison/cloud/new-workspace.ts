import { and, desc, eq, gte, inArray, sql, sum } from 'drizzle-orm';

import type { Database } from '../../db';
import { madisonAudit, madisonUsage, madisonWorkspaces } from '../../db/schema/madison-tenancy';
import { WORKSPACE_SETTING } from '../../db/workspace-setting';
import { windowKey } from '../../limits/counters';
import { lastCapsSet } from '../../limits/pg';
import { type Caps, type CapOverrides, USER_CAP_NAMES } from '../../limits/policy';
import type { MadisonQueries } from '../types';

/**
 * When a Google account may have its next free workspace.
 * - `now`: it had none.
 * - `tomorrow`: the last one was made today (UTC): an account takes at most one place a day of the sign-ups that everyone shares.
 * - `next-month`: the account's workspaces together used up this month's infrastructure limit. sign-up.ts writes what the last one
 *   spent (`spentUsd`) to the new one's usage, so this rule sees the sum. The limit of a running workspace counts only its own
 *   spend (its Durable Object's counters).
 * - `suspended`: staff suspended the last one, and did not resume it, or set its limit to 0. A delete does not undo that.
 * - `still-there`: the last one is not deleted; the person was removed from it.
 */
export type NewWorkspace = 'now' | 'tomorrow' | 'next-month' | 'suspended' | 'still-there';

/** Whether staff suspended this workspace and did not resume it. Read from the audit log, which a delete keeps. */
export async function isSuspendedByStaff(db: Pick<MadisonQueries, 'select'>, workspaceId: string): Promise<boolean> {
  const [last] = await db
    .select({ action: madisonAudit.action })
    .from(madisonAudit)
    .where(and(eq(madisonAudit.workspaceId, workspaceId), inArray(madisonAudit.action, ['limits.suspended', 'limits.resumed'])))
    .orderBy(desc(madisonAudit.createdAt))
    .limit(1);
  return last?.action === 'limits.suspended';
}

/** The limits that staff had set for this workspace under the install's, without the ones that its own people set. */
async function lowerLimits(db: Pick<MadisonQueries, 'select'>, workspaceId: string, base: Caps): Promise<CapOverrides> {
  const own = await lastCapsSet(db, workspaceId);
  for (const name of Object.keys(own) as (keyof CapOverrides)[])
    if (USER_CAP_NAMES.includes(name) || own[name]! >= base[name]) delete own[name];
  return own;
}

/**
 * The rule of a new free workspace, for the sign-in (sign-up.ts) and for the page after a delete. `last` is the account's row in
 * `madison_signups`. All that it reads stays after a delete: the workspace's emptied row, staff's audit rows and the numbers of
 * each day. `db` is a transaction: it is left in the last workspace, for row-level security.
 */
export async function whenNewWorkspace(
  db: Pick<Database, 'select' | 'execute'>,
  last: { freeWorkspaceId: string | null; workspaceAt: Date | null } | undefined,
  { caps, now = new Date() }: { caps: Caps; now?: Date },
): Promise<{ when: NewWorkspace; spentUsd: number; limits: CapOverrides }> {
  const none = (when: NewWorkspace) => ({ when, spentUsd: 0, limits: {} });
  if (!last?.workspaceAt) return none('now');
  const { freeWorkspaceId: workspaceId, workspaceAt } = last;
  if (!workspaceId) return none('still-there');
  const w = madisonWorkspaces;
  const [workspace] = await db.select({ status: w.status }).from(w).where(eq(w.id, workspaceId));
  if (workspace && workspace.status !== 'deleting') return none('still-there');
  await db.execute(sql`select set_config(${WORKSPACE_SETTING}, ${workspaceId}, true)`);
  if (await isSuspendedByStaff(db as unknown as MadisonQueries, workspaceId)) return none('suspended');
  const u = madisonUsage;
  const [month] = await db
    .select({ usd: sum(u.costUsd) })
    .from(u)
    .where(and(eq(u.workspaceId, workspaceId), gte(u.day, `${windowKey('month', now)}-01`)));
  const spentUsd = Number(month?.usd ?? 0);
  // The last one was held to its own limits, and the new one keeps the lower ones.
  const limits = await lowerLimits(db as unknown as MadisonQueries, workspaceId, caps);
  // Staff allowed it no spend at all: no month ends that.
  if (limits.infraUsdPerMonth === 0) return none('suspended');
  if (spentUsd >= (limits.infraUsdPerMonth ?? caps.infraUsdPerMonth)) return { when: 'next-month', spentUsd, limits };
  return { when: windowKey('day', workspaceAt) >= windowKey('day', now) ? 'tomorrow' : 'now', spentUsd, limits };
}
