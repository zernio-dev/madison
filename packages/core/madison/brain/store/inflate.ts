import { pipeline, Readable } from 'node:stream';
import { createInflateRaw } from 'node:zlib';

/**
 * The unpacked bytes of `packed`, piece after piece, each made when the reader asks for it: a small file that unpacks to a very
 * large one never fills the memory. A reader that stops ends the unpack, and the read of `packed`.
 */
export async function* inflatePieces(packed: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const inflate = createInflateRaw({ chunkSize: 64 * 1024 });
  // The loop below gets the error of either one.
  pipeline(Readable.from(packed), inflate, () => {});
  for await (const piece of inflate as AsyncIterable<Buffer>) yield new Uint8Array(piece.buffer, piece.byteOffset, piece.byteLength);
}
