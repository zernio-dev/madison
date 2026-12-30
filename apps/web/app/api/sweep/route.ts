import { type NextRequest, NextResponse } from 'next/server';

import { madisonSweepBodySchema, requestSweep } from '@madison/core/madison';

import { parseBody } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';

// A daily sweep walks every delivering campaign at 12 calls a minute, so the relay waits minutes.
export const maxDuration = 300;

/** Has the scheduler run a sweep now, of the account in view or of every account, and relays how it ended. */
export const POST = withApiErrors('sweep', async (req: NextRequest) => {
  await requireRight('chat');
  const { kind, platform } = await parseBody(req, madisonSweepBodySchema);
  return NextResponse.json(await requestSweep({ kind, platform }), { headers: NO_STORE });
});
