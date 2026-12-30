import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { purgeChatSession, readChatSession, removeChatSession, renameChatSession } from '@madison/core/madison';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { requireRight } from '@/libs/auth/member-level';
import { requirePurge } from '@/libs/chat/may-purge';
import { type IdSegment, parseSessionId, sessionNotFound } from '@/libs/chat/params';

const chatSessionQuerySchema = z.object({
  after: z.coerce.number().int().min(0).optional().default(0),
  limit: z.coerce.number().int().positive().max(1000).optional().default(500),
});

const renameChatSessionBodySchema = z.object({
  title: z.string().trim().min(1).max(200),
});

/** The chat and its stored events after `after`; the stream replays whatever is not stored yet. */
export const GET = withApiErrors('chat/session', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireStaffApi();
  const sessionId = await parseSessionId(segment);
  const input = Object.fromEntries(req.nextUrl.searchParams);
  const parsed = chatSessionQuerySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const { after, limit } = parsed.data;
  const detail = await readChatSession({ workspaceId: staff.workspaceId, sessionId, after, limit });
  if (!detail) throw sessionNotFound();
  return NextResponse.json(detail, { headers: NO_STORE });
});

export const PATCH = withApiErrors('chat/session/rename', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireRight('chat');
  const sessionId = await parseSessionId(segment);
  const input = await readJsonBody(req);
  const parsed = renameChatSessionBodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const { title } = parsed.data;
  if (!(await renameChatSession({ workspaceId: staff.workspaceId, sessionId, title }))) throw sessionNotFound();
  return NextResponse.json({ title }, { headers: NO_STORE });
});

/**
 * Moves the chat to Deleted, where it stays 30 days and can be restored. `?permanent=true` deletes a chat that is already in Deleted for
 * good, now: only the person who made it, or an owner (403); 404 for one that is not in Deleted.
 */
export const DELETE = withApiErrors('chat/session/delete', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireRight('chat');
  const sessionId = await parseSessionId(segment);
  const permanent = req.nextUrl.searchParams.get('permanent') === 'true';
  const done = permanent
    ? await purgeChatSession({ workspaceId: staff.workspaceId, sessionId, allow: requirePurge(staff, 'conversation') })
    : await removeChatSession({ workspaceId: staff.workspaceId, sessionId });
  if (!done) throw sessionNotFound();
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
});
