import { type NextRequest, NextResponse } from 'next/server';

import { exportChanges, madisonChangesExportQuerySchema } from '@madison/core/madison';

import { parseQuery } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/** Every account change under the Changes filters, as a CSV file to save: the whole list, never one page of it. */
export const GET = withApiErrors('changes/export', async (req: NextRequest) => {
  const staff = await requireStaffApi();
  const query = parseQuery(req, madisonChangesExportQuerySchema);
  const csv = await exportChanges({ ...query, workspaceId: staff.workspaceId });
  return new NextResponse(csv, {
    headers: {
      ...NO_STORE,
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="madison-changes-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
});
