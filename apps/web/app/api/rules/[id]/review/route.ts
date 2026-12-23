import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { reviewUserRule } from '@madison/core/madison';

import { parseParams, parseQuery, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { ruleParams } from '@/libs/rule-params';

export const maxDuration = 150;

const querySchema = z.strictObject({ customerId: z.string().min(1).max(64) });

/** What a rule that changes ads would do now, and what it would have done in the last 30 days. It changes nothing. */
export const GET = withApiErrors('rules/review', async (req: NextRequest, segment: Segment) => {
  const staff = await requireStaffApi();
  const { id: ruleId } = await parseParams(segment, ruleParams);
  const { customerId } = parseQuery(req, querySchema);
  return NextResponse.json(await reviewUserRule({ caller: staff, ruleId, customerId }), { headers: NO_STORE });
});
