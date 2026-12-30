import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { chatPermissionModeSchema, setChatMode } from '@madison/core/madison';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';
import { type IdSegment, parseSessionId, sessionNotFound } from '@/libs/chat/params';

const setChatModeBodySchema = z.object({
  permissionMode: chatPermissionModeSchema,
});

export const POST = withApiErrors('chat/mode', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireRight('chat');
  const sessionId = await parseSessionId(segment);
  const input = await readJsonBody(req);
  const parsed = setChatModeBodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const mode = await setChatMode({ workspaceId: staff.workspaceId, sessionId, permissionMode: parsed.data.permissionMode });
  if (!mode) throw sessionNotFound();
  return NextResponse.json(mode, { headers: NO_STORE });
});
