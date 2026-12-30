import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { isValidObjectId } from '@madison/core/api/database-id';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { madisonStreamFeedbackBodySchema, setStreamFeedback } from '@madison/core/madison';

import { parseBody, parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';

const streamFeedbackParamsSchema = z.object({
  id: z.string().refine(isValidObjectId, { error: 'Invalid item id format' }),
});

/** A staff member agrees or disagrees with a feed item, with an optional note; a blank note is no note. */
export const POST = withApiErrors('stream/feedback', async (req: NextRequest, segment: Segment) => {
  const staff = await requireRight('chat');
  const { id } = await parseParams(segment, streamFeedbackParamsSchema);
  const { feedback, note } = await parseBody(req, madisonStreamFeedbackBodySchema);
  const item = await setStreamFeedback({ workspaceId: staff.workspaceId, itemId: id, feedback, note: note || null, actor: staff.email });
  if (!item) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'No such item', param: 'id' });
  return NextResponse.json({ item }, { headers: NO_STORE });
});
