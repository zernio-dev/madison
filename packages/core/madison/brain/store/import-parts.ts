// Client-safe and Workers-safe: no node imports. An import of a zip that is too big for one request to a Worker (r2.ts): the
// browser reads the zip on the person's computer, asks the store to check the whole list, then sends it in parts, each a small
// zip of its own with some of the files, packed as they were. The store trusts nothing of this: each part gets every check of an
// import, and is taken only over the versions that the person saw.

import { brainPathsOf } from './brain-paths';
import { MAX_PATH_DEPTH } from './paths';
import { directoryStart, readDirectory, unpack, ZIP_LIMITS, ZIP_TAIL, type ZipEntry, ZipError, type ZipLimits } from './zip';

const MB = 1024 * 1024;
/** The limits of one zip that the cloud imports in one request. */
export const PART_LIMITS: ZipLimits = {
  ...ZIP_LIMITS,
  // One file of the biggest size, stored, and what a zip has around it.
  zipBytes: 26 * MB,
  totalBytes: 50 * MB,
  fileBytes: 25 * MB,
  // As the store for a new file.
  depth: MAX_PATH_DEPTH,
  caseMatters: true,
};
/** The most files that one change of the brain writes or removes: each costs a few R2 calls, and a Worker has a limit of them per request. */
export const MAX_CHANGE_FILES = 1000;
/** The files that the browser puts in one part: under the store's limit of one change, and few enough R2 calls. */
const PART_FILES = 500;
/** The most files of one zip in parts, as many as a brain may have. */
export const MAX_IMPORT_FILES = 5000;
/** A zip on the person's computer: its size and its files are held to the brain's limits by the store's check, not here. */
const BIG_LIMITS: ZipLimits = { ...PART_LIMITS, zipBytes: 0xffffffff, totalBytes: Infinity, fileBytes: Infinity };

/** One file of the list that the store checks before the first part. */
export type ImportFile = { path: string; size: number; sha256: string };
/** What the import of a list would do. `versions`: of the files that it replaces, as they are now. `started`: some of its parts are in. */
export type ImportCheck = {
  added: string[];
  changed: string[];
  unchanged: number;
  skipped: string[];
  versions: Record<string, string>;
  started: boolean;
};

const hexOf = async (data: Uint8Array): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');

/** The name of an import in parts: the same zip, chosen again, is the same import. */
export const importId = (list: ImportFile[]): Promise<string> =>
  hexOf(
    new TextEncoder().encode(
      list
        .map(({ path, sha256 }) => `${path}\0${sha256}`)
        .sort()
        .join('\n'),
    ),
  );

/** What the person saw of the files of one part, as one hash: the version that each replaces, or none for a new file. */
export const seenHash = (paths: string[], versions: Record<string, string>): Promise<string> =>
  hexOf(
    new TextEncoder().encode(
      [...paths]
        .sort()
        .map((path) => `${path}\0${Object.hasOwn(versions, path) ? versions[path] : ''}`)
        .join('\n'),
    ),
  );

/** `brainPath`: the entry's path in the brain. */
export type BigZipFile = ZipEntry & { brainPath: string };
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

/** The files of a zip on the person's computer, from its directory only. The zip is refused as the store refuses one. */
export async function openBigZip(zip: Blob): Promise<BigZipFile[]> {
  if (zip.size > BIG_LIMITS.zipBytes) throw new ZipError('the zip is bigger than 4 GB');
  const tail = await bytesOf(zip.slice(Math.max(0, zip.size - ZIP_TAIL)));
  const start = directoryStart(tail, zip.size);
  const { entries } = readDirectory(await bytesOf(zip.slice(start)), start, BIG_LIMITS);
  const inBrain = brainPathsOf(entries.map(({ path }) => path));
  return entries.map((entry) => ({ ...entry, brainPath: inBrain(entry.path) }));
}

/** Whether a zip is small enough for one request. It goes in one when it also changes at most MAX_CHANGE_FILES. */
export const fitsOneRequest = (zip: Blob, files: BigZipFile[]): boolean =>
  zip.size <= PART_LIMITS.zipBytes && files.reduce((sum, { size }) => sum + size, 0) <= PART_LIMITS.totalBytes;

/** The bytes of a file as they are packed in the zip. */
async function packedOf(zip: Blob, { offset, packed, path }: BigZipFile): Promise<Blob> {
  const local = await bytesOf(zip.slice(offset, offset + 30));
  const view = new DataView(local.buffer);
  if (local.length < 30 || view.getUint32(0, true) !== 0x04034b50) throw new ZipError(`the zip is damaged at ${path}`);
  const start = offset + 30 + view.getUint16(26, true) + view.getUint16(28, true);
  return zip.slice(start, start + packed);
}

/** The list for the store's check: every file is unpacked once here, checked and hashed. */
export async function listOf(zip: Blob, files: BigZipFile[], onProgress?: (done: number) => void): Promise<ImportFile[]> {
  const list: ImportFile[] = [];
  for (const file of files) {
    // One too big for the brain is not read: the store's check refuses it by its size.
    const readable = file.size <= PART_LIMITS.fileBytes;
    const sha256 = readable ? await hexOf(await unpack(file, await bytesOf(await packedOf(zip, file)))) : '0'.repeat(64);
    list.push({ path: file.brainPath, size: file.size, sha256 });
    onProgress?.(list.length);
  }
  return list;
}

/** The files to send, in parts that each fit one request. */
export function partsOf(files: BigZipFile[]): BigZipFile[][] {
  const parts: BigZipFile[][] = [];
  let zipBytes = 0;
  let bytes = 0;
  for (const file of files) {
    // Two headers and the name twice, a name of at most 4 bytes a character; the end of the zip.
    const packed = file.packed + 76 + 8 * file.brainPath.length;
    const last = parts.at(-1);
    if (last && last.length < PART_FILES && zipBytes + packed + 22 <= PART_LIMITS.zipBytes && bytes + file.size <= PART_LIMITS.totalBytes) {
      last.push(file);
      zipBytes += packed;
      bytes += file.size;
    } else {
      parts.push([file]);
      zipBytes = packed;
      bytes = file.size;
    }
  }
  return parts;
}

/** One part as a zip: the files as they are packed in the big one, under their paths in the brain. */
export async function partZip(zip: Blob, files: BigZipFile[]): Promise<Blob> {
  const pieces: Array<Blob | ArrayBuffer | Uint8Array<ArrayBuffer>> = [];
  const central: typeof pieces = [];
  let offset = 0;
  let centralSize = 0;
  for (const file of files) {
    const name = new TextEncoder().encode(file.brainPath);
    const local = new DataView(new ArrayBuffer(30));
    const entry = new DataView(new ArrayBuffer(46));
    local.setUint32(0, 0x04034b50, true);
    entry.setUint32(0, 0x02014b50, true);
    // Unix, version 2.0, and the mode of a regular file.
    entry.setUint16(4, (3 << 8) | 20, true);
    entry.setUint32(38, (0o100644 << 16) >>> 0, true);
    entry.setUint32(42, offset, true);
    // The fields that both headers have, from the version on.
    for (const [view, at] of [
      [local, 4],
      [entry, 6],
    ] as const) {
      view.setUint16(at, 20, true);
      view.setUint16(at + 2, 0x800, true);
      view.setUint16(at + 4, file.method, true);
      view.setUint16(at + 8, (1 << 5) | 1, true);
      view.setUint32(at + 10, file.crc, true);
      view.setUint32(at + 14, file.packed, true);
      view.setUint32(at + 18, file.size, true);
      view.setUint16(at + 22, name.length, true);
    }
    pieces.push(local.buffer, name, await packedOf(zip, file));
    central.push(entry.buffer, name);
    offset += 30 + name.length + file.packed;
    centralSize += 46 + name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...pieces, ...central, end.buffer], { type: 'application/zip' });
}
