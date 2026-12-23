import type { NextRequest } from 'next/server';

import { listKeywordAudits, madisonKeywordAuditsQuerySchema } from '@madison/core/madison';

import { respondWithList } from '@/libs/api/params';
import { withApiErrors } from '@/libs/api/route';

export const GET = withApiErrors('keyword-audits', (req: NextRequest) =>
  respondWithList({
    req,
    querySchema: madisonKeywordAuditsQuerySchema,
    list: (query, staff) => listKeywordAudits({ ...query, workspaceId: staff.workspaceId }),
  }),
);
