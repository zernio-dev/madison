import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { isValidObjectId } from '@madison/core/api/database-id';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { CHAT_IMAGES_MAX_TOTAL_BYTES, CHAT_IMAGES_PER_MESSAGE, CHAT_MESSAGE_MAX_LENGTH, sendChatMessage } from '@madison/core/madison';

import { afterAnswer } from '@/libs/api/after-answer';
import { BODY_LIMITS } from '@/libs/api/body';
import { NO_STORE, readFormData, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { type IdSegment, parseSessionId, sessionNotFound } from '@/libs/chat/params';

// Multipart, not JSON: the images travel as raw bytes so 4 MB of them stays under the 4.5 MB a web host can accept.
const sendChatMessageBodySchema = z
  .object({
    // Minted by the browser so it can keep its local previews of the images under the id the transcript event will carry.
    messageId: z.string().refine(isValidObjectId, { error: 'Invalid messageId format' }),
    text: z.string().max(CHAT_MESSAGE_MAX_LENGTH),
    images: z.array(z.instanceof(File, { error: 'images must be files' })).max(CHAT_IMAGES_PER_MESSAGE),
  })
  .refine((form) => form.text.trim().length > 0 || form.images.length > 0, { error: 'A message needs text or an image', path: ['text'] });

// The agent call allows 60 s for 4 MB of images; the default function limit could cut it.
export const maxDuration = 90;

export const POST = withApiErrors('chat/messages', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireStaffApi();
  const sessionId = await parseSessionId(segment);
  const form = await readFormData(req, BODY_LIMITS.CHAT_MESSAGE);
  const input = { messageId: form.get('messageId') ?? undefined, text: form.get('text') ?? '', images: form.getAll('images') };
  const parsed = sendChatMessageBodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const { messageId, text, images } = parsed.data;
  if (images.reduce((total, image) => total + image.size, 0) > CHAT_IMAGES_MAX_TOTAL_BYTES) {
    throw new ApiError({
      code: ErrorCodes.PAYLOAD_TOO_LARGE,
      status: 413,
      message: 'The images of one message can total at most 4 MB',
      param: 'images',
    });
  }
  const bytes = await Promise.all(images.map(async (image) => Buffer.from(await image.arrayBuffer())));
  const accepted = await sendChatMessage({
    workspaceId: staff.workspaceId,
    sessionId,
    messageId,
    text,
    images: bytes,
    userEmail: staff.email,
    later: afterAnswer,
  });
  if (!accepted) throw sessionNotFound();
  return NextResponse.json(accepted, { status: 202, headers: NO_STORE });
});
