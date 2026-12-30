import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { isValidObjectId } from '@madison/core/api/database-id';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import {
  CHAT_IMAGES_MAX_TOTAL_BYTES,
  CHAT_IMAGES_PER_MESSAGE,
  CHAT_MESSAGE_MAX_LENGTH,
  sendChatMessage,
  sentFileSchema,
} from '@madison/core/madison';

import { afterAnswer } from '@/libs/api/after-answer';
import { BODY_LIMITS, IMAGES_TOO_LARGE } from '@/libs/api/body';
import { NO_STORE, readFormData, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireRight } from '@/libs/auth/member-level';
import { type IdSegment, parseSessionId, sessionNotFound } from '@/libs/chat/params';

// Multipart, not JSON: the images travel as raw bytes so 4 MB of them stays under the 4.5 MB a web host can accept.
const sendChatMessageBodySchema = z
  .object({
    // Minted by the browser so it can keep its local previews of the images under the id the transcript event will carry.
    messageId: z.string().refine(isValidObjectId, { error: 'Invalid messageId format' }),
    text: z.string().max(CHAT_MESSAGE_MAX_LENGTH),
    images: z.array(z.instanceof(File, { error: 'images must be files' })).max(CHAT_IMAGES_PER_MESSAGE),
    // One picture of a video, which the browser made.
    stills: z.array(z.instanceof(File, { error: 'stills must be files' })).max(CHAT_IMAGES_PER_MESSAGE),
    // The files by the ids of their uploads. An address is never read from the browser.
    files: z.array(sentFileSchema).max(CHAT_IMAGES_PER_MESSAGE),
  })
  .refine((form) => form.text.trim().length > 0 || form.images.length > 0 || form.files.length > 0, {
    error: 'A message needs text or a file',
    path: ['text'],
  });

function readFiles(field: FormDataEntryValue | null): unknown {
  if (typeof field !== 'string') return [];
  try {
    return JSON.parse(field);
  } catch {
    return null;
  }
}

// The agent call allows 60 s for 4 MB of images; the default function limit could cut it.
export const maxDuration = 90;

export const POST = withApiErrors('chat/messages', async (req: NextRequest, segment: IdSegment) => {
  const staff = await requireRight('chat');
  const sessionId = await parseSessionId(segment);
  const form = await readFormData(req, BODY_LIMITS.CHAT_MESSAGE);
  const input = {
    messageId: form.get('messageId') ?? undefined,
    text: form.get('text') ?? '',
    images: form.getAll('images'),
    stills: form.getAll('stills'),
    files: readFiles(form.get('files')),
  };
  const parsed = sendChatMessageBodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const { messageId, text, images, stills, files } = parsed.data;
  if ([...images, ...stills].reduce((total, image) => total + image.size, 0) > CHAT_IMAGES_MAX_TOTAL_BYTES) {
    throw new ApiError({
      code: ErrorCodes.PAYLOAD_TOO_LARGE,
      status: 413,
      message: IMAGES_TOO_LARGE,
      param: 'images',
    });
  }
  const bytesOf = (list: File[]) => Promise.all(list.map(async (image) => Buffer.from(await image.arrayBuffer())));
  const accepted = await sendChatMessage({
    workspaceId: staff.workspaceId,
    sessionId,
    messageId,
    text,
    images: await bytesOf(images),
    stills: await bytesOf(stills),
    files,
    userId: staff.userId,
    userEmail: staff.email,
    later: afterAnswer,
  });
  if (!accepted) throw sessionNotFound();
  return NextResponse.json(accepted, { status: 202, headers: NO_STORE });
});
