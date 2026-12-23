import { describe, expect, it } from 'vitest';
import { dropChatImages, readChatImage, saveChatImages } from '../chat-images';
import { FakeR2 } from './fake-r2';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 2]);

describe('the images of a cloud chat', () => {
  it("keeps the images of a message in their order, in the workspace's part of the bucket and outside its brain", async () => {
    const bucket = new FakeR2();
    await saveChatImages(bucket, 'ws1', 'chat-1', 'm1', [PNG, JPEG]);
    expect([...bucket.objects.keys()].sort()).toEqual(['ws/ws1/chat-images/chat-1/m1.0.png', 'ws/ws1/chat-images/chat-1/m1.1.jpg']);
    expect(await readChatImage(bucket, 'ws1', 'chat-1', 'm1', 1)).toEqual({ mediaType: 'image/jpeg', data: JPEG });
    // Not kept: another number, message, chat or workspace.
    for (const [ws, chat, message, index] of [
      ['ws1', 'chat-1', 'm1', 2],
      ['ws1', 'chat-1', 'm', 1],
      ['ws1', 'chat-2', 'm1', 1],
      ['ws2', 'chat-1', 'm1', 1],
    ] as const)
      expect(await readChatImage(bucket, ws, chat, message, index)).toBeNull();
  });

  it('ends only when no image is being written any more, also when one fails', async () => {
    const bucket = new FakeR2();
    const put = bucket.put.bind(bucket);
    bucket.put = async (key, ...rest) => {
      if (key.endsWith('.0.png')) throw new Error('R2 is down');
      await new Promise((resolve) => setTimeout(resolve, 5));
      return put(key, ...rest);
    };
    await expect(saveChatImages(bucket, 'ws1', 'chat-1', 'm1', [PNG, JPEG])).rejects.toThrow('R2 is down');
    expect([...bucket.objects.keys()]).toEqual(['ws/ws1/chat-images/chat-1/m1.1.jpg']);
  });

  it('removes the images of one chat only', async () => {
    const bucket = new FakeR2();
    for (const [ws, chat, message] of [
      ['ws1', 'chat-1', 'm1'],
      ['ws1', 'chat-1', 'm10'],
      ['ws1', 'chat-10', 'm1'],
      ['ws2', 'chat-1', 'm1'],
    ] as const)
      await saveChatImages(bucket, ws, chat, message, [PNG]);
    await dropChatImages(bucket, 'ws1', 'chat-1');
    expect([...bucket.objects.keys()].sort()).toEqual(['ws/ws1/chat-images/chat-10/m1.0.png', 'ws/ws2/chat-images/chat-1/m1.0.png']);
  });

  it('takes no id that is a path, and no file that is not an image', async () => {
    const bucket = new FakeR2();
    for (const id of ['../brain', 'a/b', '', 'a.b']) {
      await expect(saveChatImages(bucket, 'ws1', id, 'm1', [PNG])).rejects.toThrow();
      await expect(readChatImage(bucket, 'ws1', 'chat-1', id, 0)).rejects.toThrow();
      await expect(dropChatImages(bucket, 'ws1', id)).rejects.toThrow();
    }
    await expect(saveChatImages(bucket, 'ws1', 'chat-1', 'm1', [new TextEncoder().encode('<svg/>')])).rejects.toThrow();
    expect(bucket.objects.size).toBe(0);
  });
});
