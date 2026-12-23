import { crc32 as nodeCrc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { MAX_BRAIN_ZIP_BYTES } from '@madison/core/madison/brain/brain-transfer-types';

import { crc32, folderFiles, zipFolder } from './folder-zip';

const text = (value: string) => new TextEncoder().encode(value);

/** The entries of a zip, read from its central directory, with a check that each local header says the same. */
async function entries(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const out: Array<{ path: string; data: string; mode: number; flags: number; method: number }> = [];
  for (let i = 0; i < count; i += 1) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const nameLength = view.getUint16(at + 28, true);
    const size = view.getUint32(at + 24, true);
    const crc = view.getUint32(at + 16, true);
    const local = view.getUint32(at + 42, true);
    const path = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    expect(view.getUint32(local, true)).toBe(0x04034b50);
    expect(view.getUint32(local + 14, true)).toBe(crc);
    expect(new TextDecoder().decode(bytes.subarray(local + 30, local + 30 + nameLength))).toBe(path);
    const data = bytes.subarray(local + 30 + nameLength, local + 30 + nameLength + size);
    expect(nodeCrc32(data)).toBe(crc);
    out.push({
      path,
      data: new TextDecoder().decode(data),
      mode: view.getUint32(at + 38, true) >>> 16,
      flags: view.getUint16(at + 8, true),
      method: view.getUint16(at + 10, true),
    });
    at += 46 + nameLength;
  }
  return out;
}

describe('a folder picked in the browser, as a zip', () => {
  it('is a stored zip of regular files with UTF-8 names and right CRCs, which the import reads', async () => {
    const zip = zipFolder([
      { path: 'acme/CLAUDE.md', data: text('# Acme') },
      { path: 'acme/knowledge/business/café.md', data: text('é') },
      { path: 'acme/empty.md', data: new Uint8Array() },
    ]);
    expect(zip.type).toBe('application/zip');
    expect(await entries(zip)).toEqual([
      { path: 'acme/CLAUDE.md', data: '# Acme', mode: 0o100644, flags: 0x800, method: 0 },
      { path: 'acme/knowledge/business/café.md', data: 'é', mode: 0o100644, flags: 0x800, method: 0 },
      { path: 'acme/empty.md', data: '', mode: 0o100644, flags: 0x800, method: 0 },
    ]);
  });

  it('has the CRC-32 of zip', () => {
    for (const value of ['', 'a', 'The quick brown fox', 'é'.repeat(300)]) expect(crc32(text(value))).toBe(nodeCrc32(text(value)));
  });

  it('refuses a path that leaves the folder, an absolute path, a drive or a backslash, beside good files', () => {
    for (const path of ['/etc/passwd', 'C:/x.md', 'a\\..\\b.md', 'a//b.md', ''])
      expect(
        () =>
          folderFiles([
            { relativePath: 'acme/CLAUDE.md', size: 1 },
            { relativePath: path, size: 1 },
          ]),
        path,
      ).toThrow(/is not a path inside the folder/);
    // `..` and `.` start with a dot, and a control character is not a name of a brain: such parts are left out, never sent.
    expect(
      folderFiles([
        { relativePath: 'acme/CLAUDE.md', size: 1 },
        { relativePath: '../evil.md', size: 1 },
        { relativePath: 'acme/../../evil.md', size: 1 },
        { relativePath: 'acme/./x.md', size: 1 },
        { relativePath: 'a\u0000b', size: 1 },
      ]),
    ).toEqual([{ index: 0, path: 'acme/CLAUDE.md' }]);
    for (const path of ['../evil.md', 'acme/./x.md', 'a\u0000b', '/etc/passwd'])
      expect(() => zipFolder([{ path, data: text('x') }]), path).toThrow(/is not a path inside the folder/);
  });

  it('leaves out hidden files and folders and the folder of a Mac, and refuses a folder with nothing else', () => {
    expect(
      folderFiles([
        { relativePath: 'acme/CLAUDE.md', size: 1 },
        { relativePath: 'acme/.git/config', size: 1 },
        { relativePath: 'acme/.env', size: 1 },
        { relativePath: 'acme/knowledge/.DS_Store', size: 1 },
        { relativePath: 'acme/__MACOSX/x', size: 1 },
        { relativePath: 'acme/Icon\r', size: 1 },
        { relativePath: 'acme/assets/logo.png', size: 1 },
      ]),
    ).toEqual([
      { index: 0, path: 'acme/CLAUDE.md' },
      { index: 6, path: 'acme/assets/logo.png' },
    ]);
    expect(() => folderFiles([{ relativePath: 'acme/.git/HEAD', size: 1 }])).toThrow(/no file of a brain/);
  });

  it('refuses a folder over the size or the file count of an import, before any file is read', () => {
    expect(() =>
      folderFiles([
        { relativePath: 'acme/a.md', size: MAX_BRAIN_ZIP_BYTES },
        { relativePath: 'acme/b.md', size: 1 },
      ]),
    ).toThrow(/bigger than 50 MB/);
    // A big hidden folder does not count: it is not sent.
    expect(
      folderFiles([
        { relativePath: 'acme/.git/pack', size: MAX_BRAIN_ZIP_BYTES * 2 },
        { relativePath: 'acme/a.md', size: 1 },
      ]),
    ).toHaveLength(1);
    expect(() => folderFiles(Array.from({ length: 5001 }, (_, i) => ({ relativePath: `acme/${i}.md`, size: 0 })))).toThrow(
      /more than 5000 files/,
    );
  });
});
