import { eq } from 'drizzle-orm';
import { ErrorCodes } from '../api/error-codes';
import { ApiError } from '../api/errors';
import { madisonWorkspaces } from '../db/schema/madison-tenancy';
import { cloudMode } from './install-mode';
import type { MadisonQueries } from './types';

/**
 * For a write in a transaction that makes a hosted workspace a used one (a key, an ad account): the workspace stays until the
 * transaction ends. The swap of an unused workspace (members/unused-workspace.ts) locks the same row. So the swap sees what this
 * write put there, or this write sees that the workspace went, and fails: nothing is saved into a workspace that is gone.
 */
export async function holdWorkspace(tx: Pick<MadisonQueries, 'select'>, workspaceId: string): Promise<void> {
  if (!cloudMode()) return;
  const w = madisonWorkspaces;
  const [row] = await tx.select({ status: w.status }).from(w).where(eq(w.id, workspaceId)).for('share');
  if (row?.status === 'deleting')
    throw new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'This workspace is gone. Reload the page.' });
}
