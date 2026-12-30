import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { startChatUpload } from '@madison/core/madison';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';

const fileSchema = z.strictObject({
  name: z.string().min(1).max(1000),
  type: z.string().max(100),
  size: z.number().int().min(0),
});

/**
 * The link for one file that a person adds in the chat: their browser sends the file straight to Zernio's media storage with it. The answer
 * has no login and no key. The address that the file gets stays on the server until a message has the file.
 */
export const POST = withApiErrors('chat/uploads', async (req: NextRequest) => {
  const { userId } = await requireRight('chat');
  const input = await readJsonBody(req);
  const parsed = fileSchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  return NextResponse.json(await startChatUpload({ userId, ...parsed.data }), { status: 201, headers: NO_STORE });
});
