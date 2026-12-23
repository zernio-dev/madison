import { eq } from 'drizzle-orm';
import { madisonWorkspaces } from '../../db/schema/madison-tenancy';
import { WorkspaceDeletedError } from '../../db/workspace-deleted';
import { cloudMode } from '../install-mode';
import type { MadisonQueries } from '../types';

/**
 * Right before a write to Zernio, in a hosted Madison: work can take minutes, and the owner can delete the workspace meanwhile.
 * Nothing is made or changed in Zernio for a workspace that is being deleted.
 */
export async function refuseDeleted(db: Pick<MadisonQueries, 'select'>, workspaceId: string): Promise<void> {
  if (!cloudMode()) return;
  const [workspace] = await db
    .select({ status: madisonWorkspaces.status })
    .from(madisonWorkspaces)
    .where(eq(madisonWorkspaces.id, workspaceId))
    .limit(1);
  if (workspace?.status === 'deleting') throw new WorkspaceDeletedError();
}
