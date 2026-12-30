import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { isValidObjectId } from '@madison/core/api/database-id';
import { logger } from '@madison/core/logger';
import {
  chatModelChoiceSchema,
  chatPermissionModeSchema,
  createChatSession,
  listChatSessions,
  requireNewChatModel,
} from '@madison/core/madison';
import { settleAdChanges } from '@madison/core/madison/chat/settle-ad-changes';

import { afterAnswer } from '@/libs/api/after-answer';
import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { requireRight } from '@/libs/auth/member-level';

const chatSessionsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional().default(50),
  skip: z.coerce.number().int().min(0).optional().default(0),
  routineId: z.string().refine(isValidObjectId, { error: 'Invalid routineId format' }).optional(),
});

const createChatSessionBodySchema = z.object({
  permissionMode: chatPermissionModeSchema.optional().default('default'),
  choice: chatModelChoiceSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
});

export const GET = withApiErrors('chat/sessions', async (req: NextRequest) => {
  const staff = await requireStaffApi();
  const input = Object.fromEntries(req.nextUrl.searchParams);
  const parsed = chatSessionsQuerySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const { limit, skip, routineId } = parsed.data;
  const page = await listChatSessions({ workspaceId: staff.workspaceId, limit, skip, routineId });
  // A confirmed ad change can fail when nobody has its chat open: the mark of the chat comes with the next read.
  afterAnswer(() => settleAdChanges({ workspaceId: staff.workspaceId }));
  return NextResponse.json(page, { headers: NO_STORE });
});

// The start and end of each new chat are logged (no email), so a new chat that hangs shows where: the first step of a
// chat. An error is logged by withApiErrors, with the id that the person sees.
export const POST = withApiErrors('chat/sessions/create', async (req: NextRequest) => {
  const started = Date.now();
  logger.info('[chat/sessions/create] start');
  const staff = await requireRight('chat');
  const input = await readJsonBody(req);
  const parsed = createChatSessionBodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const { permissionMode, choice, title } = parsed.data;
  // A name from the browser is never trusted.
  const checked = choice && (await requireNewChatModel({ workspaceId: staff.workspaceId, userId: staff.userId }, choice));
  const session = await createChatSession({
    workspaceId: staff.workspaceId,
    userEmail: staff.email,
    permissionMode,
    choice: checked,
    title,
  });
  logger.info('[chat/sessions/create] end', { workspaceId: staff.workspaceId, chatId: session.id, ms: Date.now() - started });
  return NextResponse.json({ session }, { status: 201, headers: NO_STORE });
});
