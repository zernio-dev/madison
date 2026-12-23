import { NextResponse } from 'next/server';

import { readBrainText } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/** `?path=knowledge/guidelines.md`: the text of one file of the Brain page's map, the company's or Madison's own, as JSON. Read-only. */
export const GET = withApiErrors('brain/text', async (request: Request) => {
  await requireStaffApi();
  const path = new URL(request.url).searchParams.get('path') ?? '';
  return NextResponse.json(await readBrainText({ path }), { headers: NO_STORE });
});
