import type { NextRequest } from 'next/server';

import { listJobs, madisonJobsQuerySchema } from '@madison/core/madison';

import { respondWithList } from '@/libs/api/params';
import { withApiErrors } from '@/libs/api/route';

/** The Runs tab: Madison's jobs of the window, newest first. */
export const GET = withApiErrors('jobs', (req: NextRequest) =>
  respondWithList({
    req,
    querySchema: madisonJobsQuerySchema,
    list: ({ days, platform, timeZone, limit, skip }, staff) =>
      listJobs({ workspaceId: staff.workspaceId, days, platform, timeZone, limit, skip }),
  }),
);
