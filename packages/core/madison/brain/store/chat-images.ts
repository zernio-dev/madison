// Workers-safe: no node imports. The images that people attach to a message of a cloud chat, in the brain bucket (R2):
//   ws/<id>/chat-images/<chat>/<message>.<n>.<ext>
// Outside `ws/<id>/brain/`, as the staged files (chat-staged.ts): no sandbox mount shows them. They go with the chat
// (`dropChatImages`), and with the workspace: its delete takes every object under `ws/<id>/`. Its export has no chat images, and says so.

import type { ChatImageType } from '../../chat/contract';
import { sniffImageType } from '../../chat/sniff-image-type';
import { checkWorkspaceId } from './paths';
import type { R2BucketLike } from './r2';

const EXTENSION: Record<ChatImageType, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

/** An id as it may stand in an R2 key: the object's own rule (infra/worker/src/config.ts PLAIN_ID). */
const plain = (id: string): string => {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error('the id does not name an image');
  return id;
};
const folderOf = (workspaceId: string, chatId: string): string => `ws/${checkWorkspaceId(workspaceId)}/chat-images/${plain(chatId)}/`;
/** `.`: no message id has one, so the images of one message are never those of another. */
const prefixOf = (workspaceId: string, chatId: string, messageId: string, index: number): string =>
  `${folderOf(workspaceId, chatId)}${plain(messageId)}.${index}.`;

/** Keeps the images of one message, in their order. The type is read from the bytes. Also when one fails, nothing is being written at its end. */
export async function saveChatImages(
  bucket: R2BucketLike,
  workspaceId: string,
  chatId: string,
  messageId: string,
  images: Uint8Array[],
): Promise<void> {
  const puts = await Promise.allSettled(
    images.map(async (data, index) => {
      const type = sniffImageType(data);
      if (!type) throw new Error('not a PNG, JPEG, GIF or WebP');
      await bucket.put(`${prefixOf(workspaceId, chatId, messageId, index)}${EXTENSION[type]}`, data);
    }),
  );
  const failed = puts.find((put) => put.status === 'rejected');
  if (failed) throw failed.reason;
}

/** One image of a message, or null when it is not kept. */
export async function readChatImage(
  bucket: R2BucketLike,
  workspaceId: string,
  chatId: string,
  messageId: string,
  index: number,
): Promise<{ mediaType: ChatImageType; data: Uint8Array } | null> {
  const page = await bucket.list({ prefix: prefixOf(workspaceId, chatId, messageId, index), limit: 1 });
  const key = page.objects[0]?.key;
  const object = key ? await bucket.get(key) : null;
  if (!object) return null;
  const data = new Uint8Array(await object.arrayBuffer());
  const mediaType = sniffImageType(data);
  return mediaType ? { mediaType, data } : null;
}

/** Removes the images of a chat. */
export async function dropChatImages(bucket: R2BucketLike, workspaceId: string, chatId: string): Promise<void> {
  const prefix = folderOf(workspaceId, chatId);
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, ...(cursor ? { cursor } : {}), limit: 1000 });
    if (page.objects.length > 0) await bucket.delete(page.objects.map(({ key }) => key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
