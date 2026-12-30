/**
 * One action of staff that comes from Zernio's own admin (apps/web/app/api/staff/workspace-actions): the same functions as the admin
 * page (admin.ts), each request once. The caller checks who sends it.
 */
import { createHash } from 'node:crypto';

import { type Database, withWorkspace } from '../db/client';
import { madisonAudit } from '../db/schema/madison-tenancy';
import { clearFlag, resumeWorkspace, setWorkspaceCaps, suspendWorkspace } from './admin';
import type { WorkspaceStatus } from './enforce';
import { PgLimitsRepository } from './pg';
import type { CapOverrides } from './policy';

export type StaffRequest = {
  /** A new one for each click. A second request with the same one is refused, for any workspace. */
  requestId: string;
  workspaceId: string;
  /** Who, as the audit log keeps it: a member of Zernio's staff is no person of Madison. */
  actor: `zernio:${string}`;
  reason: string;
} & ({ action: 'pause' | 'resume' | 'clear_flag' } | { action: 'set_caps'; caps: Record<string, unknown>; clear: string[] });

export type StaffRequestResult = { id: string; status: WorkspaceStatus; caps: CapOverrides; flagged: boolean };

/** Does it and gives the state of the workspace after it, or `null` when this request id was done before. An error leaves nothing: neither a change nor the id. */
export function runStaffRequest(request: StaffRequest): Promise<StaffRequestResult | null> {
  const { requestId, workspaceId, actor: actorUserId, reason, action } = request;
  // One transaction for the id, the change and its rows. Also for a workspace that is being deleted, as on the admin page.
  const once = (db: Database) =>
    db.transaction(async (tx) => {
      const id = createHash('sha256').update(`staff-request:${requestId}`).digest('hex').slice(0, 24);
      // A second request with this id that runs at the same time waits here for the end of the first.
      const claimed = await tx
        .insert(madisonAudit)
        .values({ id, workspaceId, action: 'limits.staff_request', actorUserId, detail: { action, reason, requestId } })
        .onConflictDoNothing({ target: madisonAudit.id })
        .returning({ id: madisonAudit.id });
      if (claimed.length === 0) return null;

      const repo = new PgLimitsRepository(tx as unknown as Database);
      const input = { workspaceId, actorUserId, reason };
      if (request.action === 'set_caps') await setWorkspaceCaps(repo, { ...input, caps: request.caps, clear: request.clear });
      else if (request.action === 'pause') await suspendWorkspace(repo, input);
      else if (request.action === 'resume') await resumeWorkspace(repo, input);
      else await clearFlag(repo, input);

      const after = (await repo.read(workspaceId))!;
      return { id: workspaceId, status: after.status, caps: after.overrides, flagged: after.flaggedAt !== null };
    });
  return withWorkspace(workspaceId, (db) => once(db as unknown as Database), undefined, { deleting: true });
}
