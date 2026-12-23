import { eq } from 'drizzle-orm';
import { ErrorCodes } from '../api/error-codes';
import { ApiError } from '../api/errors';
import { withWorkspace } from '../db/client';
import { madisonWorkspaces } from '../db/schema/madison-tenancy';
import { activeWorkspaceId } from './active-workspace';
import { stoppedByStaff } from '../limits/pg';
import { stoppedByDeploy } from '../limits/service-stop';
import { cloudMode } from './install-mode';

const SUSPENDED =
  'This workspace is suspended, so nothing was changed. You can still pause a rule and read everything. Write to zernio.com/support.';

const STOPPED =
  'Madison is stopped for everyone for now, so nothing was changed. You can still pause a rule and read everything. Try again later.';

const refused = (message: string) => new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message });

/**
 * Before a write that changes the ads or a rule on them, in a hosted Madison with many workspaces: refuses it when staff suspended the
 * workspace or stopped the whole service, or while the workspace is being deleted. Reads and a pause do not call it. A status that
 * cannot be read throws, so nothing is written. A self-hosted install has no status.
 */
export async function requireActiveWorkspace(settings: Record<string, string | undefined> = process.env): Promise<void> {
  if (!cloudMode(settings)) return;
  if (stoppedByDeploy(settings.MADISON_SERVICE_STOPPED)) throw refused(STOPPED);
  const workspaceId = activeWorkspaceId();
  await withWorkspace(
    workspaceId,
    async (db) => {
      const [row] = await db
        .select({ status: madisonWorkspaces.status })
        .from(madisonWorkspaces)
        .where(eq(madisonWorkspaces.id, workspaceId))
        .limit(1);
      if (row?.status !== 'active') throw refused(row?.status === 'suspended' ? SUSPENDED : 'This workspace is being deleted.');
      if (await stoppedByStaff(db)) throw refused(STOPPED);
    },
    settings,
  );
}
