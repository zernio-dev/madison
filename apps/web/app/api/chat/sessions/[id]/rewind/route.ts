import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { isValidObjectId } from '@madison/core/api/database-id';
import { rewindChatSession } from '@madison/core/madison';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';
import { type IdSegment, parseSessionId, sessionNotFound } from '@/libs/chat/params';

const rewindBodySchema = z.object({
  messageId: z.string().refine(isValidObjectId, { error: 'Invalid messageId format' }),
  /** The same message goes out once more: refused when Madison did something for it. */
  ifNothingDone: z.boolean().optional(),
});

/** Editing a message: the chat goes back to just before it, then the browser sends the edited text as a new message. */
export const POST = withApiErrors('chat/rewind', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireRight('chat');
  const sessionId = await parseSessionId(segment);
  const input = await readJsonBody(req);
  const parsed = rewindBodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const rewound = await rewindChatSession({ workspaceId: staff.workspaceId, sessionId, ...parsed.data });
  if (!rewound) throw sessionNotFound();
  return NextResponse.json(rewound, { headers: NO_STORE });
});
