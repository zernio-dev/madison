import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { agentBackend } from '@madison/core/madison';

import { withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { type IdSegment, parseSessionId, requireChatSession } from '@/libs/chat/params';

type ImageSegment = { params: Promise<{ id: string; messageId: string; index: string }> };

/** What madison-agentd keeps, and no other type is sent on: the bytes were checked when the message came in. */
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const imageNotFound = () => new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Image not found' });

/**
 * One image that a person attached to a message of a chat of theirs, for a browser that no longer has the file (a reload, another
 * tab). madison-agentd keeps the images on this computer, and the cloud in the workspace's own storage; a 404 where there is none. Signed
 * in, and the chat must be a live chat of the workspace. Nothing of the URL is a path here: the ids are checked, and the backend makes the path.
 */
export const GET = withApiErrors('chat/image', async (_req: Request, segment: ImageSegment) => {
  const staff = await requireStaffApi();
  const { messageId, index } = await segment.params;
  const sessionId = await parseSessionId(segment as unknown as IdSegment);
  // The agent's ids are 24 lowercase hex characters, and a message has at most five images.
  if (!/^[0-9a-f]{24}$/.test(messageId) || !/^[0-4]$/.test(index)) throw imageNotFound();
  await requireChatSession({ workspaceId: staff.workspaceId, sessionId });
  const upstream = await agentBackend().openImage({ sessionId, messageId, index: Number(index) });
  const type = upstream.headers.get('Content-Type') ?? '';
  if (!upstream.body || !IMAGE_TYPES.has(type)) {
    await upstream.body?.cancel();
    throw imageNotFound();
  }
  return new Response(upstream.body, {
    headers: {
      'Content-Type': type,
      'Content-Disposition': 'inline',
      // An image opened on its own page may run nothing and load nothing.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  });
});
