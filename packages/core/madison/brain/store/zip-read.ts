// For the server (inflate.ts is on node:zlib). The strict reader of a zip that lies in a bucket: it reads the directory, then one
// file after the other in small pieces, so neither the zip nor a file of it is ever whole in a Worker's memory. The rules are those
// of madison-agentd's reader (apps/server/src/zip.ts), with two differences: the header of a file is checked when the file is read,
// so one that an import leaves out is not looked at, and the directory has a limit of its own.

import { crc32 } from 'node:zlib';

import { inflatePieces } from './inflate';
import {
  checkedPieces,
  directoryStart,
  type LocalHeader,
  localHeader,
  readDirectory,
  ZIP_TAIL,
  type ZipEntry,
  ZipError,
  type ZipLimits,
} from './zip';

/** A zip that is read by ranges. `sha256`: of all its bytes. */
export type ZipSource = { size: number; sha256: string; read: (offset: number, length: number) => Promise<ReadableStream<Uint8Array>> };

/** A file of a zip that passed every check of the directory. `pieces` unpacks it, and checks its header, its size and its CRC. */
export type ZipFile = { path: string; size: number; pieces: () => AsyncGenerator<Uint8Array> };

/** The names of a zip and where its files are: this is in memory as a whole. */
const MAX_DIRECTORY = 4 * 1024 * 1024;
/** Read at once, so that many small files next to each other cost one read. */
const AHEAD = 1024 * 1024;
const MAX_EXTRA = 0xffff;

const SHARED = 'the zip is damaged: two entries share their bytes';
const damaged = (path: string) => new ZipError(`the zip is damaged at ${JSON.stringify(path.slice(0, 120))}`);

const PIECE = 64 * 1024;
/** The bytes of a stream as they come. A Worker gives them 4 KB at a time to a reader that brings no buffer of its own. */
export async function* piecesOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = readerOf(stream);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

type Read = { done: true; value?: Uint8Array } | { done: false; value: Uint8Array };
function readerOf(stream: ReadableStream<Uint8Array>): { read: () => Promise<Read>; cancel: () => Promise<void> } {
  let reader: ReadableStreamBYOBReader;
  try {
    reader = stream.getReader({ mode: 'byob' });
  } catch {
    // Not a stream of bytes.
    return stream.getReader();
  }
  return { read: async () => (await reader.read(new Uint8Array(PIECE))) as Read, cancel: () => reader.cancel() };
}

/** The bytes of a small part, whole. */
export async function wholeOf(pieces: AsyncIterable<Uint8Array>, size: number): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(size);
  let at = 0;
  for await (const piece of pieces) {
    if (at + piece.length > size) throw new Error('more bytes than asked for');
    out.set(piece, at);
    at += piece.length;
  }
  if (at !== size) throw new Error('fewer bytes than asked for');
  return out;
}

/** The files of a zip, in the order of their bytes. The whole zip is refused at the first entry of its directory that is not right. */
export async function openZip(zip: ZipSource, limits: ZipLimits): Promise<ZipFile[]> {
  if (zip.size > limits.zipBytes) throw new ZipError(`the zip is bigger than ${Math.round(limits.zipBytes / 1024 / 1024)} MB`);
  const bytes = async (offset: number, length: number) => wholeOf(piecesOf(await zip.read(offset, length)), length);
  const tailAt = Math.max(0, zip.size - ZIP_TAIL);
  const tail = await bytes(tailAt, zip.size - tailAt);
  const start = directoryStart(tail, zip.size);
  if (zip.size - start > MAX_DIRECTORY + ZIP_TAIL) throw new ZipError('the list of files in the zip is bigger than 4 MB');
  const directory = start >= tailAt ? tail.subarray(start - tailAt) : await bytes(start, zip.size - start);
  const { entries } = readDirectory(directory, start, limits);
  entries.sort((a, b) => a.offset - b.offset);

  let ahead: { at: number; bytes: Uint8Array } = { at: 0, bytes: new Uint8Array() };
  /** The bytes from `offset` on, at most `length`. */
  async function* from(offset: number, length: number): AsyncGenerator<Uint8Array> {
    if (length > AHEAD) {
      yield* piecesOf(await zip.read(offset, length));
      return;
    }
    if (offset < ahead.at || offset + length > ahead.at + ahead.bytes.length) {
      const size = Math.min(AHEAD, zip.size - offset);
      ahead = { at: offset, bytes: await bytes(offset, size) };
    }
    yield ahead.bytes.subarray(offset - ahead.at, offset - ahead.at + length);
  }

  /** The packed bytes of a file. `end`: where the next one, or the directory, starts. */
  async function* packedOf(entry: ZipEntry, end: number): AsyncGenerator<Uint8Array> {
    const { path, offset, name, packed } = entry;
    if (offset + 30 + name.length + packed > end) throw end === start ? damaged(path) : new ZipError(SHARED);
    const most = Math.min(end - offset, 30 + name.length + MAX_EXTRA + packed);
    let head = new Uint8Array();
    let header: LocalHeader | null = null;
    let left = packed;
    for await (const piece of from(offset, most)) {
      let data = piece;
      if (!header) {
        const joined = new Uint8Array(head.length + piece.length);
        joined.set(head);
        joined.set(piece, head.length);
        head = joined;
        header = localHeader(head, entry);
        if (!header) continue;
        if (header.length + packed > end - offset) throw end === start ? damaged(path) : new ZipError(SHARED);
        data = head.subarray(header.length);
        head = new Uint8Array();
      }
      if (data.length > left) data = data.subarray(0, left);
      left -= data.length;
      if (data.length > 0) yield data;
      if (left === 0) return;
    }
    throw damaged(path);
  }

  return entries.map((entry, index) => ({
    path: entry.path,
    size: entry.size,
    pieces: () => checkedPieces(entry, packedOf(entry, entries[index + 1]?.offset ?? start), { inflate: inflatePieces, crc32 }),
  }));
}
