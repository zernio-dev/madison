import { type ZipLimits, ZIP_LIMITS } from '../zip';
import { openZip, wholeOf } from '../zip-read';

/** The files of a zip in memory, by the strict reader. `read`: the bytes of one. */
export async function readZip(zip: Uint8Array, limits: ZipLimits = ZIP_LIMITS) {
  const read = async (offset: number, length: number) =>
    new Blob([zip.subarray(offset, offset + length) as Uint8Array<ArrayBuffer>]).stream();
  const files = await openZip({ size: zip.length, sha256: '', read }, limits);
  return files.map(({ path, size, pieces }) => ({ path, size, read: () => wholeOf(pieces(), size) }));
}
