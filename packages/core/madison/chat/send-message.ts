import { getDb } from '@madison/core/db';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { cloudMode } from '../install-mode';
import { isHeldToWorkspaceModel } from '../members/workspace-model';
import { findChatSession, updateChatSession } from '../repositories/chat.repository';
import { requireModel } from '../services/require-model';
import { agentBackend } from './agent-backend';
import { withFilesOfMessage, type SentFile } from './chat-uploads';
import { adChangeNews } from './settle-ad-changes';
import { sniffImageType } from './sniff-image-type';
import { writeChatTitle } from './write-title';

const TITLE_LENGTH = 80;

/** Runs work after the answer is sent, as Next's `after` in a route of the web app. Without it (a Worker, a script) the work runs now. */
export type Later = (task: () => Promise<void>) => void;

const titleOf = (text: string, name = 'Image') => (text.trim().split('\n')[0] || name).slice(0, TITLE_LENGTH);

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
  stills = [],
  files: sent = [],
  userId = '',
  userEmail,
  fromApp,
  later,
  signal,
}: {
  workspaceId: string;
  sessionId: string;
  messageId: string;
  text: string;
  images: Buffer[];
  /** One picture of a video, for the chat to show. The model does not get it. */
  stills?: Buffer[];
  /** The files that the person added, in their order. */
  files?: SentFile[];
  /** Who added the files. */
  userId?: string;
  userEmail: string;
  /** The app that sent it through the MCP address, by the name of its key. */
  fromApp?: string;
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
  const inline = images.map(toInlineImage);
  const inlineStills = stills.map(toInlineImage);
  const note = await adChangeNews({ workspaceId, sessionId });
  // Each message of a person goes through here, also of a routine that they run by hand.
  const onWorkspaceModel = cloudMode() && (await isHeldToWorkspaceModel(db, workspaceId, { email: userEmail }));
  signal?.throwIfAborted();
  const { seq, firstFile } = await withFilesOfMessage({ userId, sessionId, sent, images, stills }, async (files) => {
    const { seq } = await backend.sendMessage({
      sessionId,
      messageId,
      text,
      images: inline,
      ...(files.length > 0 ? { files, stills: inlineStills } : {}),
      ...(note ? { note } : {}),
      ...(fromApp === undefined ? {} : { fromApp }),
      ...(onWorkspaceModel ? { onWorkspaceModel } : {}),
      userEmail,
    });
    return { seq, firstFile: files[0]?.name };
  });
  if (!session.title) {
    const placeholder = titleOf(text, firstFile);
    await updateChatSession(db, { workspaceId, sessionId, state: { title: placeholder } });
    if (text.trim()) {
      const title = () => writeChatTitle({ workspaceId, sessionId, text, placeholder });
      if (later) later(title);
      else await title();
    }
  }
  return { messageId, seq };
}
