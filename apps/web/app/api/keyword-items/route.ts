import type { NextRequest } from 'next/server';

import { listKeywordItems, madisonKeywordItemsQuerySchema } from '@madison/core/madison';

import { respondWithList } from '@/libs/api/params';
import { withApiErrors } from '@/libs/api/route';

export const GET = withApiErrors('keyword-items', (req: NextRequest) =>
  respondWithList({
    req,
    querySchema: madisonKeywordItemsQuerySchema,
    list: (query, staff) => listKeywordItems({ ...query, workspaceId: staff.workspaceId }),
  }),
);
