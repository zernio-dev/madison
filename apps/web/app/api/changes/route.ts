import type { NextRequest } from 'next/server';

import { listChanges, madisonChangesQuerySchema } from '@madison/core/madison';

import { respondWithList } from '@/libs/api/params';
import { withApiErrors } from '@/libs/api/route';

export const GET = withApiErrors('changes', (req: NextRequest) =>
  respondWithList({
    req,
    querySchema: madisonChangesQuerySchema,
    list: (query, staff) => listChanges({ ...query, workspaceId: staff.workspaceId }),
  }),
);
