import { NextResponse } from 'next/server';

import { stopAutomaticRules } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';

export const maxDuration = 150;

/** Pauses every rule that changes ads without asking, from a click of a person. Nothing turns them all on again. */
export const POST = withApiErrors('rules/stop-automatic', async () => {
  const staff = await requireRight('chat');
  return NextResponse.json(await stopAutomaticRules({ caller: staff }), { headers: NO_STORE });
});
