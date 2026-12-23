import { getDb } from '@madison/core/db';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { findChatSession, updateChatSession } from '../repositories/chat.repository';
import { requireModel } from '../services/require-model';
import { agentBackend } from './agent-backend';
import { sniffImageType } from './sniff-image-type';
import { writeChatTitle } from './write-title';

const TITLE_LENGTH = 80;

/** Runs work after the answer is sent, as Next's `after` in a route of the web app. Without it (a Worker, a script) the work runs now. */
export type Later = (task: () => Promise<void>) => void;

const titleOf = (text: string) => text.trim().split('\n')[0].slice(0, TITLE_LENGTH) || 'Image';

function toInlineImage(bytes: Buffer, index: number) {
  const mediaType = sniffImageType(bytes);
  if (!mediaType) {
    throw new ApiError({
      code: ErrorCodes.INVALID_FIELD_VALUE,
      message: 'Unsupported image; use PNG, JPEG, GIF or WebP',
      param: `images.${index}`,
    });
  }
  return { data: bytes.toString('base64'), mediaType };
}

/**
 * Null when the session does not exist. The images go straight through to madison-agentd and are stored nowhere in the web app; a
 * self-hosted madison-agentd keeps them on its own computer (apps/server/src/chat-images.ts), and the cloud in the workspace's part of the
 * brain bucket (brain/store/chat-images.ts).
 */
export async function sendChatMessage({
  workspaceId,
  sessionId,
  messageId,
  text,
  images,
  userEmail,
  later,
  signal,
}: {
  workspaceId: string;
  sessionId: string;
  messageId: string;
  text: string;
  images: Buffer[];
  userEmail: string;
  later?: Later;
  /** Aborted, the message is not sent; one that is on its way already goes on. */
  signal?: AbortSignal;
}): Promise<{ messageId: string; seq: number } | null> {
  const db = getDb();
  const session = await findChatSession(db, { workspaceId, sessionId });
  if (!session) return null;
  await requireModel({ workspaceId, sessionId });
  const backend = agentBackend();
  signal?.throwIfAborted();
  const { seq } = await backend.sendMessage({ sessionId, messageId, text, images: images.map(toInlineImage), userEmail });
  if (!session.title) {
    const placeholder = titleOf(text);
    await updateChatSession(db, { workspaceId, sessionId, state: { title: placeholder } });
    if (text.trim()) {
      const title = () => writeChatTitle({ workspaceId, sessionId, text, placeholder });
      if (later) later(title);
      else await title();
    }
  }
  return { messageId, seq };
}
