import { exportWorkspace } from '@madison/core/madison/workspace-exit/export';

import { refuseOtherSite } from '@/libs/api/own-page';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { exportCaller } from '@/libs/workspace-exit';

/**
 * The whole workspace as one zip, to download: every row of it in every table, and its brain (workspace-exit/export.ts).
 * For its owner only (libs/workspace-exit.ts), and not by a link of another site. Each export leaves an audit row `workspace.exported`.
 */
export const GET = withApiErrors('workspace/export', async (request: Request) => {
  refuseOtherSite(request, 'Open the export from Madison itself');
  const { name, body } = await exportWorkspace(await exportCaller());
  return new Response(body, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${name}"`,
      'X-Content-Type-Options': 'nosniff',
      ...NO_STORE,
    },
  });
});
