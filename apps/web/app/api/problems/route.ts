import type { NextRequest } from 'next/server';

import { listProblems, madisonProblemsQuerySchema } from '@madison/core/madison';

import { respondWithList } from '@/libs/api/params';
import { withApiErrors } from '@/libs/api/route';

/** The Signals list: one page of the findings under the filters picked, with the live counts the charts draw. */
export const GET = withApiErrors('problems', (req: NextRequest) =>
  respondWithList({
    req,
    querySchema: madisonProblemsQuerySchema,
    list: (query, staff) => listProblems({ ...query, workspaceId: staff.workspaceId }),
  }),
);
