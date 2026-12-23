import type { NextRequest } from 'next/server';

import { listHistory, madisonHistoryQuerySchema } from '@madison/core/madison';

import { respondWithList } from '@/libs/api/params';
import { withApiErrors } from '@/libs/api/route';

export const GET = withApiErrors('history', (req: NextRequest) =>
  respondWithList({
    req,
    querySchema: madisonHistoryQuerySchema,
    list: (query, staff) => listHistory({ ...query, workspaceId: staff.workspaceId }),
  }),
);
