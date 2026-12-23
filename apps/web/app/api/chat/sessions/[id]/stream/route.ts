import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { getDb } from '@madison/core/db';
import { isWorkspaceDeleted } from '@madison/core/db/workspace-deleted';
import { logger } from '@madison/core/logger';
import { agentBackend } from '@madison/core/madison';
import { cloudMode } from '@madison/core/madison/install-mode';
import { type MembersDb, roleOf } from '@madison/core/madison/members/members';

import { withApiErrors, zodToApiError } from '@/libs/api/route';
import { openSessionLook, requireStaffApi } from '@/libs/auth';
import { closeAfter } from '@/libs/chat/close-after';
import { type IdSegment, parseSessionId, requireChatSession } from '@/libs/chat/params';

const chatStreamQuerySchema = z.object({
  after: z.coerce.number().int().min(0).optional().default(0),
});

/** The status nginx logs for a request its client closed; nobody receives it. */
const CLIENT_CLOSED = 499;

// The stream stays open for live events, then ends itself; the browser reconnects from the last seq it saw, and the login is checked again.
// A web host that limits the time of a request gets that time from `maxDuration`, and the stream ends before it.
export const maxDuration = 300;
const RELAY_MS = 285_000;

/** The answer of a look, true when it fails: that ends no chat, and the log says so when none works. */
const lookAt = (what: string, look: Promise<boolean>) =>
  look.catch((error: unknown) => {
    if (isWorkspaceDeleted(error)) return false;
    logger.warn(`[chat/stream] could not check the ${what}`, { error: error instanceof Error ? error.name : 'unknown' });
    return true;
  });

/** Whether the person is still in the hosted workspace: the answer began before they were taken out, or before its delete. */
const isMember = ({ workspaceId, userId }: { workspaceId: string; userId: string }) =>
  roleOf(getDb() as unknown as MembersDb, workspaceId, userId).then((role) => role !== null);

/**
 * The chat's event stream, relayed as is: every stored event after `after`, then live ones. madison-agentd's, or in the cloud
 * the workspace object's, in the same format (chat/agent-backend.ts).
 */
export const GET = withApiErrors('chat/stream', async (req: NextRequest, segment: IdSegment) => {
  // maxDuration counts from the request, so the relay's time does too: auth and the agent's answer come out of it.
  const deadline = Date.now() + RELAY_MS;
  const staff = await requireStaffApi();
  const sessionId = await parseSessionId(segment);
  const input = Object.fromEntries(req.nextUrl.searchParams);
  const parsed = chatStreamQuerySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  await requireChatSession({ workspaceId: staff.workspaceId, sessionId });
  const isOpen = await openSessionLook(req.headers);
  let upstream: Response;
  try {
    upstream = await agentBackend().openEventStream({ sessionId, after: parsed.data.after, signal: req.signal, userId: staff.userId });
  } catch (error) {
    // The browser left (a reload, another chat) before the agent answered: nobody reads the answer, and it is no error.
    if (req.signal.aborted) return new Response(null, { status: CLIENT_CLOSED });
    throw error;
  }
  // The answer outlives a log out in the same browser or another one, and in the cloud also a membership.
  const stays = async () =>
    isOpen !== null && (await lookAt('session', isOpen())) && (!cloudMode() || (await lookAt('member', isMember(staff))));
  return new NextResponse(upstream.body ? closeAfter(upstream.body, deadline - Date.now(), stays) : null, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' },
  });
});
