// Workers-safe: no node imports. The zip of the cloud brain: a writer that streams, and the strict checks of a zip that is read, the
// same as madison-agentd's (apps/server/src/zip.ts), for the browser (import-parts.ts) and the server (zip-read.ts). The
// readers have the same rules (zip-read.ts names two differences); a change to one is a change to the other.

/** The limits of a zip that is read: the same as madison-agentd's. A written one is limited only by the zip format (fitsOneZip). */
export const ZIP_LIMITS = {
  zipBytes: 50 * 1024 * 1024,
  totalBytes: 200 * 1024 * 1024,
  fileBytes: 50 * 1024 * 1024,
  files: 5000,
  entries: 10_000,
  pathLength: 1024,
  depth: 20,
} as const;

/** `caseMatters`: `A.md` and `a.md` are two files, as in R2. Else such a zip is refused, as a Mac or Windows folder has one of them. */
export type ZipLimits = { [K in keyof typeof ZIP_LIMITS]: number } & { caseMatters?: boolean };

/** A zip that is refused, with the reason for the person. */
export class ZipError extends Error {}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const END_SIZE = 22;
const MAX_COMMENT = 0xffff;
const FLAG_ENCRYPTED = 0x1;
const FLAG_UTF8 = 0x800;
const STORED = 0;
const DEFLATE = 8;
const TYPE_MASK = 0o170000;
const TYPE_FILE = 0o100000;
const TYPE_FOLDER = 0o040000;
const DOS_FOLDER = 0x10;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** The CRC-32 of zip (IEEE), over pieces of data that come one after the other. */
export class Crc32 {
  private state = 0xffffffff;
  add(data: Uint8Array): this {
    let crc = this.state;
    for (let i = 0; i < data.length; i += 1) crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
    this.state = crc;
    return this;
  }
  get value(): number {
    return (this.state ^ 0xffffffff) >>> 0;
  }
}
const crc32 = (data: Uint8Array): number => new Crc32().add(data).value;

/** The bytes of a stream, at most `limit`: past it, null. */
async function collect(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return concat(chunks, length);
}

function concat(chunks: Uint8Array[], length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)): Uint8Array {
  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** One pass of `data` through a (de)compression stream. Written and read at the same time, so a big file never blocks. */
function through(data: Uint8Array, stream: CompressionStream | DecompressionStream, limit: number): Promise<Uint8Array | null> {
  const writer = stream.writable.getWriter();
  const written = writer
    .write(data as Uint8Array<ArrayBuffer>)
    .then(() => writer.close())
    .catch(() => {});
  return Promise.all([collect(stream.readable, limit), written]).then(([out]) => out);
}

const deflate = async (data: Uint8Array): Promise<Uint8Array> =>
  (await through(data, new CompressionStream('deflate-raw'), Number.MAX_SAFE_INTEGER))!;

/** MS-DOS time and date, as zip keeps them. Before 1980 is 1980. */
function dosTime(when: Date): { time: number; date: number } {
  const year = Math.max(when.getFullYear(), 1980);
  return {
    time: (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate(),
  };
}

/**
 * A file for writeZip: its bytes, or for a big one its size, its CRC-32 (the header comes before the bytes) and its bytes as a
 * stream, which goes out as it comes in.
 */
export type ZipInput = { path: string; modified?: Date } & (
  | { data: Uint8Array }
  | { size: number; crc: number; body: ReadableStream<Uint8Array> }
);

/** What zip without zip64 can hold: the bytes of the whole zip, and the files. */
const MAX_ZIP_BYTES = 0xffffffff;
const MAX_ZIP_FILES = 0xfffe;

/** Whether these files fit in one zip, whatever their bytes: a zip that cannot be finished must not start. */
export function fitsOneZip(files: Array<{ path: string; size: number }>): boolean {
  const name = (path: string) => new TextEncoder().encode(path).length;
  return (
    files.length <= MAX_ZIP_FILES && files.reduce((sum, { path, size }) => sum + size + 76 + 2 * name(path), END_SIZE) <= MAX_ZIP_BYTES
  );
}

/** File types that are packed already: deflate takes CPU and wins nothing. */
const PACKED = /\.(?:png|jpe?g|gif|webp|avif|heic|mp4|mov|webm|mp3|m4a|ogg|woff2?|zip|gz|7z|rar|pdf|docx|xlsx|pptx)$/i;

/**
 * The zip of `files`, one piece after the other: a file is read only when its turn comes. A file given as bytes is deflated,
 * or stored when that is not smaller; one given as a stream is stored. Names are UTF-8, and each file is a regular file (mode
 * 0644).
 */
export async function* writeZip(files: AsyncIterable<ZipInput> | Iterable<ZipInput>): AsyncGenerator<Uint8Array> {
  const central: Uint8Array[] = [];
  let offset = 0;
  let count = 0;
  for await (const file of files) {
    const { path, modified = new Date() } = file;
    const name = new TextEncoder().encode(path);
    const packed = 'data' in file && !PACKED.test(path) ? await deflate(file.data) : null;
    const deflated = packed !== null && 'data' in file && packed.length < file.data.length ? packed : null;
    const size = 'data' in file ? file.data.length : file.size;
    const crc = 'data' in file ? crc32(file.data) : file.crc;
    const packedSize = deflated?.length ?? size;
    const method = deflated ? DEFLATE : STORED;
    const { time, date } = dosTime(modified);
    if (offset + 30 + name.length + packedSize > MAX_ZIP_BYTES || count >= MAX_ZIP_FILES) {
      if ('body' in file) await file.body.cancel().catch(() => {});
      throw new ZipError('the files are too big for one zip');
    }
    const local = new Uint8Array(30);
    const l = new DataView(local.buffer);
    l.setUint32(0, LOCAL, true);
    l.setUint16(4, 20, true);
    l.setUint16(6, FLAG_UTF8, true);
    l.setUint16(8, method, true);
    l.setUint16(10, time, true);
    l.setUint16(12, date, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, packedSize, true);
    l.setUint32(22, size, true);
    l.setUint16(26, name.length, true);
    const entry = new Uint8Array(46);
    const e = new DataView(entry.buffer);
    e.setUint32(0, CENTRAL, true);
    e.setUint16(4, (3 << 8) | 20, true);
    e.setUint16(6, 20, true);
    e.setUint16(8, FLAG_UTF8, true);
    e.setUint16(10, method, true);
    e.setUint16(12, time, true);
    e.setUint16(14, date, true);
    e.setUint32(16, crc, true);
    e.setUint32(20, packedSize, true);
    e.setUint32(24, size, true);
    e.setUint16(28, name.length, true);
    e.setUint32(38, ((TYPE_FILE | 0o644) << 16) >>> 0, true);
    e.setUint32(42, offset, true);
    central.push(entry, name);
    offset += local.length + name.length + packedSize;
    count += 1;
    if ('data' in file) {
      yield concat([local, name]);
      // The bytes as they are, not copied behind their header: a file can be big for a Worker's memory.
      if (packedSize > 0) yield deflated ?? file.data;
      continue;
    }
    const reader = file.body.getReader();
    let sent = 0;
    try {
      yield concat([local, name]);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        sent += value.byteLength;
        if (sent > size) throw new ZipError(`${shown(path)} is not the size it had`);
        yield value;
      }
      if (sent !== size) throw new ZipError(`${shown(path)} is not the size it had`);
    } finally {
      // The download was stopped, or the file did not end as it should: its read ends too.
      await reader.cancel().catch(() => {});
    }
  }
  const directory = concat(central);
  const end = new Uint8Array(END_SIZE);
  const d = new DataView(end.buffer);
  d.setUint32(0, END, true);
  d.setUint16(8, count, true);
  d.setUint16(10, count, true);
  d.setUint32(12, directory.length, true);
  d.setUint32(16, offset, true);
  yield concat([directory, end]);
}

/**
 * A zip as the body of an answer: the next piece is made when the reader asks for it, and a stopped download ends the work. `failed`:
 * told why it cannot go on, as the answer has started by then and the reader sees only a download that ends.
 */
export function zipStream(
  files: AsyncIterable<ZipInput> | Iterable<ZipInput>,
  failed?: (error: unknown) => void,
): ReadableStream<Uint8Array> {
  const pieces = writeZip(files);
  let cancelled = false;
  // Nothing is read before the reader asks: a body that is only checked and cancelled costs no read of a file.
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await pieces.next();
          // Stopped while the piece was made: there is no reader for it.
          if (cancelled) return;
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (error) {
          if (cancelled) return;
          controller.error(error);
          failed?.(error);
        }
      },
      async cancel() {
        cancelled = true;
        await pieces.return(undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

const refuse = (message: string): never => {
  throw new ZipError(message);
};

const shown = (name: string) => JSON.stringify(name.length > 120 ? `${name.slice(0, 120)}…` : name);

/** The path of an entry, checked as text, as madison-agentd checks it. Folders end with `/`, which is dropped. */
function checkEntryPath(name: string, limits: Pick<ZipLimits, 'pathLength' | 'depth'> = ZIP_LIMITS): { path: string; folder: boolean } {
  const folder = name.endsWith('/');
  const path = folder ? name.slice(0, -1) : name;
  if (path === '') refuse(`the zip has an entry with no name`);
  if (path.length > limits.pathLength) refuse(`the path ${shown(path)} is too long`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) refuse(`the path ${shown(path)} has a control character`);
  if (path.includes('\\')) refuse(`the path ${shown(path)} has a backslash: a zip uses / between folders`);
  if (path.startsWith('/')) refuse(`the path ${shown(path)} is absolute`);
  if (/^[a-z]:/i.test(path)) refuse(`the path ${shown(path)} starts with a drive letter`);
  const parts = path.split('/');
  for (const part of parts)
    if (part === '' || part === '.' || part === '..') refuse(`the path ${shown(path)} has an empty part, "." or ".."`);
  if (parts.length > limits.depth) refuse(`the path ${shown(path)} is more than ${limits.depth} folders deep`);
  return { path, folder };
}

function decodeName(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return refuse('the zip has a file name that is not UTF-8');
  }
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, i) => byte === b[i]);

/** The end record of a zip whose last bytes are `tail`, `base` bytes from its start: where its directory is, and its entries. */
function endOf(tail: Uint8Array, base: number): { at: number; start: number; total: number } {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const lowest = Math.max(0, tail.length - END_SIZE - MAX_COMMENT);
  let end = tail.length - END_SIZE;
  while (end >= lowest && !(u32(end) === END && end + END_SIZE + u16(end + 20) === tail.length)) end -= 1;
  if (end < lowest) refuse('the file is not a zip');
  const [disk, startDisk, onDisk, total] = [u16(end + 4), u16(end + 6), u16(end + 8), u16(end + 10)];
  const size = u32(end + 12);
  const start = u32(end + 16);
  if (total === 0xffff || size === 0xffffffff || start === 0xffffffff) refuse('the zip is a zip64 file, which is not taken');
  if (disk !== 0 || startDisk !== 0 || onDisk !== total) refuse('the zip is split in parts');
  if (start + size !== base + end) refuse('the zip is damaged: its directory is not where it says');
  return { at: end, start, total };
}

/** The most bytes of the end of a zip that hold its end record. */
export const ZIP_TAIL = END_SIZE + MAX_COMMENT;
/** Where the directory of a zip starts, from its last bytes: a big zip in a browser is never read whole. */
export const directoryStart = (tail: Uint8Array, zipBytes: number): number => endOf(tail, zipBytes - tail.length).start;

/** A file as the directory of its zip gives it. `offset`: of its local header. */
export type ZipEntry = { path: string; name: Uint8Array; method: number; crc: number; packed: number; size: number; offset: number };

/**
 * The files of a zip from its directory, each checked: refused at the first entry that is not right (encryption, zip64, split
 * zips, other methods, links and special files, a path twice in any case or Unicode form, a path that is a file and a folder,
 * every limit). `bytes`: the zip from `base` on, with the whole directory.
 */
export function readDirectory(bytes: Uint8Array, base: number, limits: ZipLimits): { entries: ZipEntry[]; start: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const { at: end, start, total } = endOf(bytes, base);
  if (total > limits.entries) refuse(`the zip has more than ${limits.entries} entries`);
  if (start < base) refuse('the zip is damaged: its directory is cut');

  const keyOf = (path: string) => (limits.caseMatters ? path.normalize('NFC') : path.normalize('NFC').toLowerCase());
  const files: ZipEntry[] = [];
  const seen = new Map<string, 'file' | 'folder'>();
  let unpacked = 0;
  let at = start - base;
  for (let index = 0; index < total; index += 1) {
    if (at + 46 > end || u32(at) !== CENTRAL) refuse('the zip is damaged: its directory is cut');
    const madeBy = u16(at + 4) >> 8;
    const flags = u16(at + 8);
    const method = u16(at + 10);
    const crc = u32(at + 16);
    const packedSize = u32(at + 20);
    const fullSize = u32(at + 24);
    const nameLength = u16(at + 28);
    const extraLength = u16(at + 30);
    const commentLength = u16(at + 32);
    const entryDisk = u16(at + 34);
    const external = u32(at + 38);
    const offset = u32(at + 42);
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > end) refuse('the zip is damaged: its directory is cut');
    const nameBytes = bytes.subarray(at + 46, at + 46 + nameLength);
    const name = decodeName(nameBytes);
    at = next;

    if (flags & FLAG_ENCRYPTED) refuse(`${shown(name)} is encrypted`);
    if (packedSize === 0xffffffff || fullSize === 0xffffffff || offset === 0xffffffff || entryDisk === 0xffff)
      refuse('the zip is a zip64 file, which is not taken');
    if (entryDisk !== 0) refuse('the zip is split in parts');
    const { path, folder } = checkEntryPath(name, limits);
    const mode = external >>> 16;
    const type = mode & TYPE_MASK;
    if ((madeBy === 3 || mode !== 0) && type !== 0 && type !== TYPE_FILE && type !== TYPE_FOLDER)
      refuse(`${shown(name)} is a link or a special file, not a file or a folder`);
    const isFolder = folder || type === TYPE_FOLDER || (type === 0 && (external & DOS_FOLDER) !== 0);
    if (isFolder !== folder) refuse(`${shown(name)} is a folder without a / at the end, or a file with one`);

    const key = keyOf(path);
    if (seen.has(key)) refuse(`the zip has ${shown(path)} twice`);
    seen.set(key, folder ? 'folder' : 'file');
    if (folder) {
      if (fullSize !== 0) refuse(`the folder ${shown(path)} has data`);
      continue;
    }
    if (method !== STORED && method !== DEFLATE) refuse(`${shown(path)} is packed in a way that is not taken (method ${method})`);
    if (method === STORED && packedSize !== fullSize) refuse(`the zip is damaged: ${shown(path)} has two sizes`);
    if (fullSize > limits.fileBytes) refuse(`${shown(path)} is bigger than ${Math.round(limits.fileBytes / 1024 / 1024)} MB`);
    unpacked += fullSize;
    if (unpacked > limits.totalBytes)
      refuse(`the files of the zip are more than ${Math.round(limits.totalBytes / 1024 / 1024)} MB unpacked`);
    if (files.length >= limits.files) refuse(`the zip has more than ${limits.files} files`);

    files.push({ path, name: nameBytes, method, crc, packed: packedSize, size: fullSize, offset });
  }
  if (at !== end) refuse('the zip is damaged: its directory is not where it says');
  for (const file of files) {
    const parts = keyOf(file.path).split('/');
    for (let depth = 1; depth < parts.length; depth += 1)
      if (seen.get(parts.slice(0, depth).join('/')) === 'file')
        refuse(`${shown(parts.slice(0, depth).join('/'))} is a file and a folder in the zip`);
  }
  return { entries: files, start };
}

/** The bytes of a file as its zip has them, unpacked and checked against its size and its CRC. For the browser. */
export async function unpack(entry: Omit<ZipEntry, 'offset' | 'name' | 'packed'>, data: Uint8Array): Promise<Uint8Array> {
  const { path, method, crc, size } = entry;
  let bytes: Uint8Array | null;
  try {
    // A hard cap: a deflate stream that says one size and unpacks to more stops at one byte past it.
    bytes = method === STORED ? data.slice() : await through(data, new DecompressionStream('deflate-raw'), size + 1);
  } catch {
    return refuse(notUnpacked(path));
  }
  if (bytes === null || bytes.length !== size) refuse(wrongSize(path));
  if (crc32(bytes!) !== crc) refuse(wrongCrc(path));
  return bytes!;
}

const notUnpacked = (path: string) => `the zip is damaged: ${shown(path)} does not unpack`;
const wrongSize = (path: string) => `the zip is damaged: ${shown(path)} is not the size it says`;
const wrongCrc = (path: string) => `the zip is damaged: ${shown(path)} fails its check (CRC)`;

/** The same as `unpack`, piece after piece: past the size of the file, or at a wrong CRC, it ends with an error. */
export async function* checkedPieces(
  { path, method, crc, size }: ZipEntry,
  packed: AsyncIterable<Uint8Array>,
  zlib: { inflate: (packed: AsyncIterable<Uint8Array>) => AsyncIterable<Uint8Array>; crc32: (data: Uint8Array, before: number) => number },
): AsyncGenerator<Uint8Array> {
  let sum = 0;
  let length = 0;
  try {
    for await (const piece of method === STORED ? packed : zlib.inflate(packed)) {
      length += piece.length;
      if (length > size) refuse(wrongSize(path));
      sum = zlib.crc32(piece, sum);
      yield piece;
    }
  } catch (error) {
    // Of zlib: its codes. Any other one is of the read.
    if (/^Z_|^ERR_ZLIB/.test(String((error as { code?: unknown }).code))) refuse(notUnpacked(path));
    throw error;
  }
  if (length !== size) refuse(wrongSize(path));
  if (sum !== crc) refuse(wrongCrc(path));
}

export type LocalHeader = { length: number };
/** The header in front of a file's bytes, from the start of `bytes`: null while it is not all there. Refused when it differs from the directory. */
export function localHeader(bytes: Uint8Array, { path, name, method }: ZipEntry): LocalHeader | null {
  if (bytes.length < 30) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  if (view.getUint32(0, true) !== LOCAL) refuse(`the zip is damaged at ${shown(path)}`);
  const nameLength = u16(26);
  const length = 30 + nameLength + u16(28);
  if (bytes.length < length) return null;
  if (u16(8) !== method || (u16(6) & FLAG_ENCRYPTED) !== 0 || !sameBytes(bytes.subarray(30, 30 + nameLength), name))
    refuse(`the zip is damaged: the two headers of ${shown(path)} differ`);
  return { length };
}
