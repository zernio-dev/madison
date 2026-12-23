// A small zip writer and a strict zip reader, for the export and the import of the company brain (brain-transfer.ts).
// No library: the reader takes only what the writer and the usual tools make, and refuses the rest, whole.
// The reader works on bytes in memory: the upload has a size limit before it gets here.

import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'

/** The limits of one zip. The export keeps to them too, so that an export can always be imported again. */
export const ZIP_LIMITS = {
  /** The zip file itself. */
  zipBytes: 50 * 1024 * 1024,
  /** All files, unpacked. */
  totalBytes: 200 * 1024 * 1024,
  /** One file, unpacked. */
  fileBytes: 50 * 1024 * 1024,
  /** Files (folder entries are not counted). */
  files: 5000,
  /** Every entry, folders too. */
  entries: 10_000,
  /** One path, in characters. */
  pathLength: 1024,
  /** Folders in one path. */
  depth: 20,
} as const

export type ZipLimits = { [K in keyof typeof ZIP_LIMITS]: number }

/** A zip that is refused, with the reason for the person. */
export class ZipError extends Error {}

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50
const END_SIZE = 22
const MAX_COMMENT = 0xffff
/** Bit 0: encrypted. Bit 3: sizes after the data. Bit 11: the name is UTF-8. */
const FLAG_ENCRYPTED = 0x1
const FLAG_UTF8 = 0x800
const STORED = 0
const DEFLATE = 8
/** The Unix file type in the upper 16 bits of the external attributes. */
const TYPE_MASK = 0o170000
const TYPE_FILE = 0o100000
const TYPE_FOLDER = 0o040000
const DOS_FOLDER = 0x10

// ---- writing

/** One file of a zip: its path with `/`, and its bytes. */
export type ZipInput = { path: string; data: Buffer; modified?: Date }

/** MS-DOS time and date, as zip keeps them (local time, two seconds apart). Before 1980 is 1980. */
function dosTime(when: Date): { time: number; date: number } {
  const year = Math.max(when.getFullYear(), 1980)
  return {
    time: (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate(),
  }
}

/**
 * The zip of `files`, one piece after the other: a file is read only when its turn comes, so a big brain is never all in memory.
 * Each file is deflated, or stored when that is not smaller. Names are UTF-8, and each file is a regular file (mode 0644).
 */
export async function* writeZip(files: AsyncIterable<ZipInput> | Iterable<ZipInput>): AsyncGenerator<Buffer> {
  const central: Buffer[] = []
  let offset = 0
  let count = 0
  for await (const { path, data, modified = new Date() } of files) {
    const name = Buffer.from(path, 'utf8')
    const packed = deflateRawSync(data)
    const store = packed.length >= data.length
    const body = store ? data : packed
    const crc = crc32(data)
    const { time, date } = dosTime(modified)
    if (offset + 30 + name.length + body.length > 0xffffffff || count >= 0xffff) throw new ZipError('the brain is too big for one zip')
    const local = Buffer.alloc(30)
    local.writeUInt32LE(LOCAL, 0)
    local.writeUInt16LE(20, 4) // version needed: 2.0
    local.writeUInt16LE(FLAG_UTF8, 6)
    local.writeUInt16LE(store ? STORED : DEFLATE, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(CENTRAL, 0)
    entry.writeUInt16LE((3 << 8) | 20, 4) // made by: Unix, 2.0
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(FLAG_UTF8, 8)
    entry.writeUInt16LE(store ? STORED : DEFLATE, 10)
    entry.writeUInt16LE(time, 12)
    entry.writeUInt16LE(date, 14)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(body.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(name.length, 28)
    // extra, comment, disk, internal attributes: 0
    entry.writeUInt32LE(((TYPE_FILE | 0o644) << 16) >>> 0, 38)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, name)
    offset += local.length + name.length + body.length
    count += 1
    yield Buffer.concat([local, name, body])
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(END_SIZE)
  end.writeUInt32LE(END, 0)
  end.writeUInt16LE(count, 8)
  end.writeUInt16LE(count, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  yield Buffer.concat([directory, end])
}

// ---- reading

/** A file of a zip that passed every check. `read` unpacks it, and checks its size and its CRC again. */
export type ZipFile = { path: string; size: number; read: () => Buffer }

const refuse = (message: string): never => {
  throw new ZipError(message)
}

/** `bad` names the entry in the reason; a name that cannot be shown is cut and its odd characters escaped. */
const shown = (name: string) => JSON.stringify(name.length > 120 ? `${name.slice(0, 120)}…` : name)

/**
 * The path of an entry, checked as text. Folders end with `/`, which is dropped. A path that is absolute, has a drive letter,
 * a backslash, a NUL or another control character, an empty part, `.` or `..`, is too long or too deep, is refused.
 */
export function checkEntryPath(
  name: string,
  limits: Pick<ZipLimits, 'pathLength' | 'depth'> = ZIP_LIMITS,
): { path: string; folder: boolean } {
  const folder = name.endsWith('/')
  const path = folder ? name.slice(0, -1) : name
  if (path === '') refuse(`the zip has an entry with no name`)
  if (path.length > limits.pathLength) refuse(`the path ${shown(path)} is too long`)
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) refuse(`the path ${shown(path)} has a control character`)
  if (path.includes('\\')) refuse(`the path ${shown(path)} has a backslash: a zip uses / between folders`)
  if (path.startsWith('/')) refuse(`the path ${shown(path)} is absolute`)
  if (/^[a-z]:/i.test(path)) refuse(`the path ${shown(path)} starts with a drive letter`)
  const parts = path.split('/')
  for (const part of parts)
    if (part === '' || part === '.' || part === '..') refuse(`the path ${shown(path)} has an empty part, "." or ".."`)
  if (parts.length > limits.depth) refuse(`the path ${shown(path)} is more than ${limits.depth} folders deep`)
  return { path, folder }
}

/** The name of an entry as text: UTF-8 (what the flag says, and what Mac and Linux tools write without the flag too). */
function decodeName(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return refuse('the zip has a file name that is not UTF-8')
  }
}

/** Where the end record is: the last one whose comment ends the file. Data after it, or none, is refused. */
function findEnd(zip: Buffer): number {
  if (zip.length < END_SIZE) refuse('the file is not a zip')
  const lowest = Math.max(0, zip.length - END_SIZE - MAX_COMMENT)
  for (let at = zip.length - END_SIZE; at >= lowest; at -= 1) {
    if (zip.readUInt32LE(at) === END && at + END_SIZE + zip.readUInt16LE(at + 20) === zip.length) return at
  }
  return refuse('the file is not a zip')
}

/**
 * The files of a zip, each checked: the whole zip is refused at the first entry that is not right. A folder entry is checked
 * and dropped (a file's path makes its folders). What is refused: encryption, zip64, split zips, a method other than stored
 * and deflate, a link, a device or any type that is not a file or a folder, an entry whose two headers differ, entries that
 * share bytes, the same path twice (also in other letter case or Unicode form), a path that is a file and a folder, and every
 * limit of `limits`. Sizes are the ones of the central directory; `read` checks them again as it unpacks.
 */
export function readZip(zip: Buffer, limits: ZipLimits = ZIP_LIMITS): ZipFile[] {
  if (zip.length > limits.zipBytes) refuse(`the zip is bigger than ${Math.round(limits.zipBytes / 1024 / 1024)} MB`)
  const end = findEnd(zip)
  const disk = zip.readUInt16LE(end + 4)
  const startDisk = zip.readUInt16LE(end + 6)
  const onDisk = zip.readUInt16LE(end + 8)
  const total = zip.readUInt16LE(end + 10)
  const size = zip.readUInt32LE(end + 12)
  const start = zip.readUInt32LE(end + 16)
  if (total === 0xffff || size === 0xffffffff || start === 0xffffffff) refuse('the zip is a zip64 file, which is not taken')
  if (disk !== 0 || startDisk !== 0 || onDisk !== total) refuse('the zip is split in parts')
  if (total > limits.entries) refuse(`the zip has more than ${limits.entries} entries`)
  if (start + size !== end) refuse('the zip is damaged: its directory is not where it says')

  const files: ZipFile[] = []
  const ranges: Array<[number, number]> = []
  const seen = new Map<string, 'file' | 'folder'>()
  let unpacked = 0
  let at = start
  for (let index = 0; index < total; index += 1) {
    if (at + 46 > end || zip.readUInt32LE(at) !== CENTRAL) refuse('the zip is damaged: its directory is cut')
    const madeBy = zip.readUInt16LE(at + 4) >> 8
    const flags = zip.readUInt16LE(at + 8)
    const method = zip.readUInt16LE(at + 10)
    const crc = zip.readUInt32LE(at + 16)
    const packedSize = zip.readUInt32LE(at + 20)
    const fullSize = zip.readUInt32LE(at + 24)
    const nameLength = zip.readUInt16LE(at + 28)
    const extraLength = zip.readUInt16LE(at + 30)
    const commentLength = zip.readUInt16LE(at + 32)
    const entryDisk = zip.readUInt16LE(at + 34)
    const external = zip.readUInt32LE(at + 38)
    const offset = zip.readUInt32LE(at + 42)
    const next = at + 46 + nameLength + extraLength + commentLength
    if (next > end) refuse('the zip is damaged: its directory is cut')
    const nameBytes = zip.subarray(at + 46, at + 46 + nameLength)
    const name = decodeName(nameBytes)
    at = next

    if (flags & FLAG_ENCRYPTED) refuse(`${shown(name)} is encrypted`)
    if (packedSize === 0xffffffff || fullSize === 0xffffffff || offset === 0xffffffff || entryDisk === 0xffff)
      refuse('the zip is a zip64 file, which is not taken')
    if (entryDisk !== 0) refuse('the zip is split in parts')
    const { path, folder } = checkEntryPath(name, limits)
    // The Unix type, when a Unix tool made the zip (or wrote a mode anyway): only a file or a folder.
    const mode = external >>> 16
    const type = mode & TYPE_MASK
    if ((madeBy === 3 || mode !== 0) && type !== 0 && type !== TYPE_FILE && type !== TYPE_FOLDER)
      refuse(`${shown(name)} is a link or a special file, not a file or a folder`)
    const isFolder = folder || type === TYPE_FOLDER || (type === 0 && (external & DOS_FOLDER) !== 0)
    if (isFolder !== folder) refuse(`${shown(name)} is a folder without a / at the end, or a file with one`)

    const key = path.normalize('NFC').toLowerCase()
    if (seen.has(key)) refuse(`the zip has ${shown(path)} twice`)
    seen.set(key, folder ? 'folder' : 'file')
    if (folder) {
      if (fullSize !== 0) refuse(`the folder ${shown(path)} has data`)
      continue
    }
    if (method !== STORED && method !== DEFLATE) refuse(`${shown(path)} is packed in a way that is not taken (method ${method})`)
    if (method === STORED && packedSize !== fullSize) refuse(`the zip is damaged: ${shown(path)} has two sizes`)
    if (fullSize > limits.fileBytes) refuse(`${shown(path)} is bigger than ${Math.round(limits.fileBytes / 1024 / 1024)} MB`)
    unpacked += fullSize
    if (unpacked > limits.totalBytes)
      refuse(`the files of the zip are more than ${Math.round(limits.totalBytes / 1024 / 1024)} MB unpacked`)
    if (files.length >= limits.files) refuse(`the zip has more than ${limits.files} files`)

    // The local header must say the same: a reader that trusts it must not see another file.
    if (offset + 30 > start || zip.readUInt32LE(offset) !== LOCAL) refuse(`the zip is damaged at ${shown(path)}`)
    const localFlags = zip.readUInt16LE(offset + 6)
    const localMethod = zip.readUInt16LE(offset + 8)
    const localNameLength = zip.readUInt16LE(offset + 26)
    const localExtraLength = zip.readUInt16LE(offset + 28)
    const dataStart = offset + 30 + localNameLength + localExtraLength
    const dataEnd = dataStart + packedSize
    if (dataEnd > start) refuse(`the zip is damaged at ${shown(path)}`)
    if (
      localMethod !== method ||
      (localFlags & FLAG_ENCRYPTED) !== 0 ||
      !zip.subarray(offset + 30, offset + 30 + localNameLength).equals(nameBytes)
    )
      refuse(`the zip is damaged: the two headers of ${shown(path)} differ`)
    ranges.push([offset, dataEnd])
    const data = zip.subarray(dataStart, dataEnd)
    files.push({
      path,
      size: fullSize,
      read: () => {
        let bytes: Buffer
        try {
          // A hard cap: a deflate stream that says one size and unpacks to more stops at one byte past it.
          bytes = method === STORED ? Buffer.from(data) : inflateRawSync(data, { maxOutputLength: Math.max(fullSize, 1) + 1 })
        } catch {
          return refuse(`the zip is damaged: ${shown(path)} does not unpack`)
        }
        if (bytes.length !== fullSize) refuse(`the zip is damaged: ${shown(path)} is not the size it says`)
        if (crc32(bytes) !== crc) refuse(`the zip is damaged: ${shown(path)} fails its check (CRC)`)
        return bytes
      },
    })
  }
  if (at !== end) refuse('the zip is damaged: its directory is not where it says')

  // Two entries on the same bytes make a small zip unpack to much more than its size.
  ranges.sort((a, b) => a[0] - b[0])
  for (let index = 1; index < ranges.length; index += 1)
    if (ranges[index]![0] < ranges[index - 1]![1]) refuse('the zip is damaged: two entries share their bytes')

  // A path that is a file must not be a folder of another path too.
  for (const file of files) {
    const parts = file.path.normalize('NFC').toLowerCase().split('/')
    for (let depth = 1; depth < parts.length; depth += 1)
      if (seen.get(parts.slice(0, depth).join('/')) === 'file')
        refuse(`${shown(parts.slice(0, depth).join('/'))} is a file and a folder in the zip`)
  }
  return files
}
