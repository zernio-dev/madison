import { crc32, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { type ZipLimits, ZIP_LIMITS, ZipError } from '../zip';
import { openZip, wholeOf } from '../zip-read';

const MB = 1024 * 1024;
type Raw = {
  name: string;
  data?: Buffer;
  deflate?: boolean;
  /** What the directory and the header say, when it is not so. */
  size?: number;
  crc?: number;
  localName?: string;
  /** The extra field of the local header, and a note of the entry in the directory. */
  extra?: Buffer;
  comment?: Buffer;
  /** Where the directory looks for the header: this entry has no bytes of its own. */
  offset?: number;
};

/** A zip from entries made by hand. */
function rawZip(entries: Raw[]): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let at = 0;
  for (const { name, data = Buffer.alloc(0), deflate = false, extra = Buffer.alloc(0), comment = Buffer.alloc(0), ...says } of entries) {
    const body = deflate ? deflateRawSync(data) : data;
    const [path, localPath] = [Buffer.from(name), Buffer.from(says.localName ?? name)];
    const fields = Buffer.alloc(20);
    fields.writeUInt16LE(0x800, 0);
    fields.writeUInt16LE(deflate ? 8 : 0, 2);
    fields.writeUInt32LE(says.crc ?? crc32(data), 8);
    fields.writeUInt32LE(body.length, 12);
    fields.writeUInt32LE(says.size ?? data.length, 16);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    fields.copy(local, 6);
    local.writeUInt16LE(localPath.length, 26);
    local.writeUInt16LE(extra.length, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    fields.copy(central, 8);
    central.writeUInt16LE(path.length, 28);
    central.writeUInt16LE(comment.length, 32);
    central.writeUInt32LE(says.offset ?? at, 42);
    directory.push(central, path, comment);
    if (says.offset !== undefined) continue;
    parts.push(local, localPath, extra, body);
    at += local.length + localPath.length + extra.length + body.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...directory, end]);
}

let open = 0;
/** Every file of the zip, read in pieces of `piece` bytes. */
async function readAll(zip: Buffer, { piece = 64 * 1024, limits = ZIP_LIMITS }: { piece?: number; limits?: ZipLimits } = {}) {
  open = 0;
  const read = async (offset: number, length: number) => {
    let at = offset;
    open += 1;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (at === offset + length) {
          open -= 1;
          controller.close();
          return;
        }
        const next = Math.min(at + piece, offset + length);
        controller.enqueue(new Uint8Array(zip.subarray(at, next)));
        at = next;
      },
      cancel() {
        open -= 1;
      },
    });
  };
  const files: Record<string, string> = {};
  for (const file of await openZip({ size: zip.length, sha256: '', read }, limits))
    files[file.path] = Buffer.from(await wholeOf(file.pieces(), file.size)).toString('latin1');
  return files;
}
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => 'taken',
    (error: unknown) => (error instanceof ZipError ? error.message : `not a refusal: ${String(error)}`),
  );

const a = { name: 'a.md', data: Buffer.from('hello, hello, hello') };
const b = { name: 'b.md', data: Buffer.from('two') };
/** Over 1 MB packed: read from the bucket in pieces, not ahead. */
const big = { name: 'big.bin', data: Buffer.from(Array.from({ length: 1.5 * MB }, (_, i) => (i * i * 31 + (i >> 7)) & 0xff)) };

describe('the reader of a zip in the bucket', () => {
  it.each([3, 1000, 64 * 1024])('reads small and large files, packed or not, in pieces of %i bytes', async (piece) => {
    const large = piece === 3 ? { ...big, data: big.data.subarray(0, 1000) } : big;
    const entries = [
      { name: 'knowledge/' },
      a,
      { ...b, deflate: true },
      large,
      { ...large, name: 'packed.bin', deflate: true },
      { name: 'empty.md' },
    ];
    const files = await readAll(rawZip(entries), { piece });
    expect(Object.keys(files)).toEqual(['a.md', 'b.md', 'big.bin', 'packed.bin', 'empty.md']);
    for (const { name, data } of [a, b, large, { name: 'packed.bin', data: large.data }, { name: 'empty.md', data: Buffer.alloc(0) }])
      expect(files[name] === data.toString('latin1')).toBe(true);
    expect(open).toBe(0);
  });

  it('takes a header with the longest extra field', async () => {
    const files = await readAll(rawZip([{ ...a, extra: Buffer.alloc(0xffff, 1) }, b]), { piece: 1000 });
    expect(files).toEqual({ 'a.md': a.data.toString(), 'b.md': 'two' });
  });

  it.each([
    ['a wrong CRC', [{ ...a, crc: 1 }], 'the zip is damaged: "a.md" fails its check (CRC)'],
    ['a wrong CRC of a packed file', [{ ...a, deflate: true, crc: 1 }], 'the zip is damaged: "a.md" fails its check (CRC)'],
    ['a wrong CRC of a large file', [{ ...big, crc: 1 }], 'the zip is damaged: "big.bin" fails its check (CRC)'],
    ['a packed file that has more than it says', [{ ...a, deflate: true, size: 5 }], 'the zip is damaged: "a.md" is not the size it says'],
    [
      'a packed file that has less than it says',
      [{ ...a, deflate: true, size: 500 }],
      'the zip is damaged: "a.md" is not the size it says',
    ],
    [
      'a large packed file that has more than it says',
      [{ ...big, deflate: true, size: MB }],
      'the zip is damaged: "big.bin" is not the size it says',
    ],
    ['another name in the header', [{ ...a, localName: 'x.md' }], 'the zip is damaged: the two headers of "a.md" differ'],
    ['two entries on one header', [a, { ...a, name: 'c.md', offset: 0 }], 'the zip is damaged: two entries share their bytes'],
    // Its header is inside the bytes of the other.
    ['an entry inside another', [{ ...a, name: 'in.md', offset: 40 }, big], 'the zip is damaged: two entries share their bytes'],
  ] as const)('refuses %s', async (_, entries, message) => {
    const zip = rawZip([...entries]);
    for (const piece of [100, 64 * 1024]) expect(await refusal(readAll(zip, { piece }))).toBe(message);
    expect(open).toBe(0);
  });

  it('refuses a file that does not unpack, a zip that is cut, and a list of files over 4 MB', async () => {
    const zip = rawZip([{ ...a, deflate: true }]);
    const broken = Buffer.from(zip);
    broken.fill(0xff, 34, 40);
    expect(await refusal(readAll(broken))).toBe('the zip is damaged: "a.md" does not unpack');
    expect(await refusal(readAll(zip.subarray(0, -30)))).toBe('the file is not a zip');
    const long = Array.from({ length: 80 }, (_, i) => ({ name: `f${i}.md`, comment: Buffer.alloc(0xffff) }));
    expect(await refusal(readAll(rawZip(long)))).toBe('the list of files in the zip is bigger than 4 MB');
    expect(await refusal(readAll(rawZip([a, b]), { limits: { ...ZIP_LIMITS, zipBytes: 50 } }))).toMatch(/^the zip is bigger than/);
    expect(open).toBe(0);
  });
});
