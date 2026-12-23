import { type NextRequest, NextResponse } from 'next/server';

import { listScopeObjects, scopeQuerySchema } from '@madison/core/madison';

import { parseQuery } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/** The campaigns, ad sets or ads of an ad account by name, for the pickers of the rule form. */
export const GET = withApiErrors('rules/scope', async (req: NextRequest) => {
  const staff = await requireStaffApi();
  const input = parseQuery(req, scopeQuerySchema);
  return NextResponse.json(await listScopeObjects({ caller: staff, ...input }), { headers: NO_STORE });
});
