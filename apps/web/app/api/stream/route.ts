import type { NextRequest } from 'next/server';

import { listStream, madisonStreamQuerySchema } from '@madison/core/madison';

import { respondWithList } from '@/libs/api/params';
import { withApiErrors } from '@/libs/api/route';

export const GET = withApiErrors('stream', (req: NextRequest) =>
  respondWithList({
    req,
    querySchema: madisonStreamQuerySchema,
    list: (query, staff) => listStream({ ...query, workspaceId: staff.workspaceId }),
  }),
);
