import { NextResponse } from 'next/server';

import { readBrain } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/**
 * The map of Madison's knowledge base, as madison-agentd reads it from its live checkout (a 503 when it cannot be reached,
 * which the Brain page words for staff). In the cloud: the map of the request workspace's R2 brain (brain/store/map.ts), and with
 * `?own=1` Madison's own files under it, for the Brain page.
 */
export const GET = withApiErrors('brain', async (request: Request) => {
  await requireStaffApi();
  return NextResponse.json(await readBrain({ own: new URL(request.url).searchParams.get('own') === '1' }), { headers: NO_STORE });
});
