// Zips for the tests of the zip reader and of the brain's import: good ones from the writer, and bad ones made by hand.

import { crc32, deflateRawSync } from 'node:zlib'
import { writeZip } from '../src/zip.ts'

/** One entry of a zip made by hand, with every field that a bad zip can lie in. */
type Raw = {
  name: string
  data?: Buffer
  /** The Unix mode, as the upper 16 bits of the external attributes. */
  mode?: number
  madeBy?: number
  method?: number
  flags?: number
  /** The size that the directory says, when it lies. */
  size?: number
  /** The name in the local header, when it differs. */
  localName?: string
  /** The offset of the local header, when two entries share bytes. */
  offset?: number
}

/** A zip from entries made by hand: each with its local header and its data, then the directory and its end. */
export function rawZip(entries: Raw[]): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const data = entry.data ?? Buffer.alloc(0)
    const method = entry.method ?? 0
    const body = method === 8 ? deflateRawSync(data) : data
    const name = Buffer.from(entry.name, 'utf8')
    const localName = Buffer.from(entry.localName ?? entry.name, 'utf8')
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(entry.flags ?? 0x800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(entry.size ?? data.length, 22)
    local.writeUInt16LE(localName.length, 26)
    const head = Buffer.alloc(46)
    head.writeUInt32LE(0x02014b50, 0)
    head.writeUInt16LE(((entry.madeBy ?? 3) << 8) | 20, 4)
    head.writeUInt16LE(20, 6)
    head.writeUInt16LE(entry.flags ?? 0x800, 8)
    head.writeUInt16LE(method, 10)
    head.writeUInt32LE(crc32(data), 16)
    head.writeUInt32LE(body.length, 20)
    head.writeUInt32LE(entry.size ?? data.length, 24)
    head.writeUInt16LE(name.length, 28)
    head.writeUInt32LE(((entry.mode ?? (entry.name.endsWith('/') ? 0o40755 : 0o100644)) << 16) >>> 0, 38)
    head.writeUInt32LE(entry.offset ?? offset, 42)
    central.push(head, name)
    if (entry.offset === undefined) {
      parts.push(local, localName, body)
      offset += local.length + localName.length + body.length
    }
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, directory, end])
}

export async function zipOf(files: Record<string, string | Buffer>): Promise<Buffer> {
  const pieces: Buffer[] = []
  for await (const piece of writeZip(Object.entries(files).map(([path, data]) => ({ path, data: Buffer.from(data) })))) pieces.push(piece)
  return Buffer.concat(pieces)
}
