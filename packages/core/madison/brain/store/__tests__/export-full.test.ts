import { crc32 } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { R2BrainStore, type R2BucketLike, type R2ObjectBodyLike } from '../r2';

const KB = 1024;
const MB = KB * KB;
/** The storage cap of a workspace, in CI. A small part of it on a person's machine. */
const FULL = Boolean(process.env.CI);
const BIG = FULL ? 12 : 1;
const SMALL = FULL ? 4988 : 400;
const SMALL_BYTES = 41 * KB;
const CHUNK = 64 * KB;

/** The bytes of every file, made when they are read: nothing of the brain is stored. */
const NOISE = randomBytes(CHUNK + 256);
const pieceOf = (file: number, at: number, size: number) => {
  const start = (file + at / CHUNK) % 256;
  return NOISE.subarray(start, start + Math.min(CHUNK, size - at));
};

it(`exports a brain of ${FULL ? '500 MB and 5,000 files' : 'many files'}, whole, with a few MB in memory`, async () => {
  const files = new Map<string, { index: number; size: number }>();
  for (let i = 0; i < BIG + SMALL; i += 1)
    files.set(`ws/w1/brain/assets/${i < BIG ? 'big' : 'small'}-${String(i).padStart(4, '0')}.png`, {
      index: i,
      size: i < BIG ? 25 * MB : SMALL_BYTES,
    });
  const keys = [...files.keys()].sort();
  const total = [...files.values()].reduce((sum, { size }) => sum + size, 0);
  if (FULL) expect(total).toBeGreaterThan(499 * MB);

  /** The bytes read to be sent, and the most of them that the reader did not have yet. A big file's first read is for its CRC. */
  let read = 0;
  let received = 0;
  let mostAhead = 0;
  const count = (bytes: number) => {
    read += bytes;
    mostAhead = Math.max(mostAhead, read - received);
  };
  const opened = new Map<string, number>();
  const meta = (key: string) => ({ key, size: files.get(key)!.size, etag: 'e', uploaded: new Date(1_700_000_000_000) });
  const bucket = {
    async get(key: string): Promise<R2ObjectBodyLike> {
      const { index, size } = files.get(key)!;
      const times = (opened.get(key) ?? 0) + 1;
      opened.set(key, times);
      const sent = size === SMALL_BYTES || times > 1;
      let at = 0;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (at >= size) return controller.close();
            const piece = pieceOf(index, at, size);
            at += piece.length;
            if (sent) count(piece.length);
            controller.enqueue(piece);
          },
        },
        { highWaterMark: 0 },
      );
      return { ...meta(key), body, arrayBuffer: () => new Response(body).arrayBuffer() };
    },
    async list({ cursor }: { cursor?: string }) {
      const start = Number(cursor ?? 0);
      const truncated = start + 1000 < keys.length;
      return { objects: keys.slice(start, start + 1000).map(meta), truncated, cursor: truncated ? String(start + 1000) : undefined };
    },
  } as unknown as R2BucketLike;

  const reader = (await new R2BrainStore({ bucket, workspaceId: 'w1' }).exportZip()).body.getReader();
  let rest: Buffer = Buffer.alloc(0);
  /** The next `size` bytes of the zip, piece by piece. */
  async function* next(size: number): AsyncGenerator<Buffer> {
    for (let left = size; left > 0;) {
      if (rest.length === 0) {
        const { done, value } = await reader.read();
        if (done) throw new Error('the zip ended early');
        received += value.length;
        rest = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      }
      const piece = rest.subarray(0, left);
      rest = rest.subarray(piece.length);
      left -= piece.length;
      yield piece;
    }
  }
  const whole = async (size: number) => {
    const pieces: Buffer[] = [];
    for await (const piece of next(size)) pieces.push(piece);
    return Buffer.concat(pieces);
  };

  // Every file in its turn: its name, its size, and its bytes by a CRC that is not the store's own.
  const wrong: string[] = [];
  for (const key of keys) {
    const { index, size } = files.get(key)!;
    const header = await whole(30);
    const name = (await whole(header.readUInt16LE(26))).toString();
    let crc = 0;
    for await (const piece of next(header.readUInt32LE(18))) crc = crc32(piece, crc);
    let expected = 0;
    for (let at = 0; at < size; at += CHUNK) expected = crc32(pieceOf(index, at, size), expected);
    if (`ws/w1/brain/${name}` !== key || header.readUInt32LE(22) !== size || crc !== expected || header.readUInt32LE(14) !== expected)
      wrong.push(key);
  }
  expect(wrong).toEqual([]);
  for (const key of keys) {
    const entry = await whole(46);
    expect(entry.readUInt32LE(0)).toBe(0x02014b50);
    if (`ws/w1/brain/${(await whole(entry.readUInt16LE(28))).toString()}` !== key) wrong.push(key);
  }
  const end = await whole(22);
  expect(end.readUInt16LE(10)).toBe(keys.length);
  expect(rest.length).toBe(0);
  expect((await reader.read()).done).toBe(true);
  expect(wrong).toEqual([]);
  expect(read).toBe(total);
  expect(mostAhead).toBeLessThan(16 * MB);
}, 60_000);
