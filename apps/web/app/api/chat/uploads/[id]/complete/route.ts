import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { completeChatUpload } from '@madison/core/madison';

import { NO_STORE, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';

const paramsSchema = z.object({ id: z.uuid() });

/** The browser sent the whole file. Only then can a message have it. */
export const POST = withApiErrors('chat/uploads/complete', async (_req: NextRequest, segment: { params: Promise<{ id: string }> }) => {
  const { userId } = await requireRight('chat');
  const parsed = paramsSchema.safeParse(await segment.params);
  if (!parsed.success) throw zodToApiError(parsed.error);
  await completeChatUpload({ userId, id: parsed.data.id });
  return new Response(null, { status: 204, headers: NO_STORE });
});
