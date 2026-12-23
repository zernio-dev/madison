import { deflateSync } from 'node:zlib';

/**
 * A made-up profile picture, made here and not downloaded: a plain coloured square with two white letters (a 5 x 7 pixel font, drawn
 * three times as large), as a small PNG inline. No photo and no brand asset. The web app takes an inline picture only as a raster image
 * of at most 2000 characters, and this one is about 240.
 */
const GLYPHS: Record<string, string[]> = {
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
};

const SIZE = 48;
const SCALE = 3;
const BACKGROUND = [79, 70, 229];
const LETTER = [255, 255, 255];

const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Buffer) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** The picture of two letters as a `data:image/png;base64,` address. */
export function initialsPicture(letters: string): string {
  const glyphs = [...letters].map((letter) => GLYPHS[letter]);
  if (glyphs.some((glyph) => !glyph)) throw new Error(`initialsPicture has no letter for ${letters}`);
  const width = glyphs.length * 5 * SCALE + (glyphs.length - 1) * SCALE;
  const left = Math.floor((SIZE - width) / 2);
  const top = Math.floor((SIZE - 7 * SCALE) / 2);
  const rows: Buffer[] = [];
  for (let y = 0; y < SIZE; y++) {
    const row = Buffer.alloc(1 + SIZE * 3);
    for (let x = 0; x < SIZE; x++) {
      const gx = x - left;
      const gy = Math.floor((y - top) / SCALE);
      const index = Math.floor(gx / (6 * SCALE));
      const inside = gx >= 0 && gy >= 0 && gy < 7 && index < glyphs.length && gx % (6 * SCALE) < 5 * SCALE;
      const on = inside && glyphs[index]![gy]![Math.floor((gx % (6 * SCALE)) / SCALE)] === '1';
      Buffer.from(on ? LETTER : BACKGROUND).copy(row, 1 + x * 3);
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(SIZE, 0);
  header.writeUInt32BE(SIZE, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}
