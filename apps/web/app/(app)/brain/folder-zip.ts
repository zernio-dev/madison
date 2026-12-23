// A folder that the person picks in the browser (`<input webkitdirectory>`), packed as one zip for the import route. The server
// never reads a path the person types: it gets this zip and checks it as it checks every zip of a brain (paths, sizes). A link in
// the folder is not seen here: the browser gives the file it points to, as a regular file of the person's own choice. Every entry
// of this zip is a regular file. The files are stored, not packed smaller: the zip is at most MAX_BRAIN_ZIP_BYTES.

import { MAX_BRAIN_ZIP_BYTES } from '@madison/core/madison/brain/brain-transfer-types';

/** A file of the folder: its path inside the picked folder, with `/`, and its bytes. */
export type FolderFile = { path: string; data: Uint8Array };

/** A folder that cannot be packed, with the reason for the person. */
export class FolderZipError extends Error {}

/** The most files of one import (madison-agentd's own limit, apps/server/src/zip.ts). */
const MAX_FILES = 5000;

/**
 * A part of a path that the brain does not have: `.git`, `.env`, `.DS_Store`, a Mac's `__MACOSX` (the import leaves such files
 * out), and a name with a control character, such as the `Icon\r` of a Mac folder with its own icon (the import refuses it).
 */
const outOfBrain = (path: string) => path.split('/').some((part) => part.startsWith('.') || part === '__MACOSX' || /\p{Cc}/u.test(part));

/** The path as the import takes it, or a reason: no `..`, no `.`, no empty part, no absolute path, no drive, no backslash. */
function checkPath(path: string): void {
  const parts = path.split('/');
  if (
    path === '' ||
    path.startsWith('/') ||
    path.includes('\\') ||
    /^[a-z]:/i.test(path) ||
    /\p{Cc}/u.test(path) ||
    parts.some((part) => part === '' || part === '.' || part === '..')
  )
    throw new FolderZipError(`${path} is not a path inside the folder`);
}

/**
 * The files to send: hidden ones left out, every path checked, and at most MAX_BRAIN_ZIP_BYTES together. `relativePath` is the
 * browser's `webkitRelativePath`, which starts with the picked folder's name: the import takes that top folder away when it holds
 * `madison.yaml` or `CLAUDE.md`.
 */
export function folderFiles(files: Array<{ relativePath: string; size: number }>): Array<{ index: number; path: string }> {
  const chosen: Array<{ index: number; path: string }> = [];
  let total = 0;
  files.forEach(({ relativePath, size }, index) => {
    if (outOfBrain(relativePath)) return;
    checkPath(relativePath);
    total += size;
    if (total > MAX_BRAIN_ZIP_BYTES)
      throw new FolderZipError(`The folder is bigger than ${MAX_BRAIN_ZIP_BYTES / 1024 / 1024} MB, the limit of an import`);
    chosen.push({ index, path: relativePath });
  });
  if (chosen.length === 0) throw new FolderZipError('The folder has no file of a brain');
  if (chosen.length > MAX_FILES) throw new FolderZipError(`The folder has more than ${MAX_FILES} files, the limit of an import`);
  return chosen;
}

let table: Uint32Array | undefined;
/** The CRC-32 of zip (IEEE). */
export function crc32(data: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of data) crc = table[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Bit 11: the name is UTF-8. */
const FLAG_UTF8 = 0x800;
/** Unix, version 2.0: the type and the mode of a regular file go in the upper half of the external attributes. */
const MADE_BY = (3 << 8) | 20;
const REGULAR_FILE = 0o100644;

/** The files as one zip, stored, with UTF-8 names. Throws when the zip would be over the limit of the import. */
export function zipFolder(files: FolderFile[]): Blob {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const { path, data } of files) {
    checkPath(path);
    const name = encoder.encode(path);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, FLAG_UTF8, true);
    local.setUint16(8, 0, true);
    // 1980-01-01 00:00: the time of a file is not part of the brain.
    local.setUint16(10, 0, true);
    local.setUint16(12, (1 << 5) | 1, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.byteLength, true);
    local.setUint32(22, data.byteLength, true);
    local.setUint16(26, name.byteLength, true);
    local.setUint16(28, 0, true);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, MADE_BY, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, FLAG_UTF8, true);
    entry.setUint16(10, 0, true);
    entry.setUint16(12, 0, true);
    entry.setUint16(14, (1 << 5) | 1, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.byteLength, true);
    entry.setUint32(24, data.byteLength, true);
    entry.setUint16(28, name.byteLength, true);
    entry.setUint32(38, (REGULAR_FILE << 16) >>> 0, true);
    entry.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    central.push(new Uint8Array(entry.buffer), name);
    offset += 30 + name.byteLength + data.byteLength;
    if (offset > MAX_BRAIN_ZIP_BYTES)
      throw new FolderZipError(`The folder is bigger than ${MAX_BRAIN_ZIP_BYTES / 1024 / 1024} MB, the limit of an import`);
  }
  const centralSize = central.reduce((sum, part) => sum + part.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  if (offset + centralSize + 22 > MAX_BRAIN_ZIP_BYTES)
    throw new FolderZipError(`The folder is bigger than ${MAX_BRAIN_ZIP_BYTES / 1024 / 1024} MB, the limit of an import`);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)] as BlobPart[], { type: 'application/zip' });
}

/** The picked folder as a zip: the browser's files, read one after the other. */
export async function zipPickedFolder(list: FileList | File[]): Promise<Blob> {
  const files = Array.from(list);
  const chosen = folderFiles(files.map((file) => ({ relativePath: file.webkitRelativePath || file.name, size: file.size })));
  const read: FolderFile[] = [];
  for (const { index, path } of chosen) read.push({ path, data: new Uint8Array(await files[index]!.arrayBuffer()) });
  return zipFolder(read);
}
