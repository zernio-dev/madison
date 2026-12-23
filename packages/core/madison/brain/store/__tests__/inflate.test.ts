import { randomBytes } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiError } from '@madison/core/api/errors';
import { inflatePieces } from '../inflate';
import { R2BrainStore } from '../r2';
import { writeZip } from '../zip';
import { FakeR2 } from './fake-r2';

const MB = 1024 * 1024;
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error('expected a refusal');
    },
    (error: unknown) => error as ApiError,
  );
async function zipOf(path: string, data: Uint8Array): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const part of writeZip([{ path, data }])) parts.push(part);
  return new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
}
const storeOf = () => new R2BrainStore({ bucket: new FakeR2(), workspaceId: 'w1' });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('unpacking a zip on the server', () => {
  it('unpacks in small pieces, only as far as the reader asks, and then ends the read of the packed bytes', async () => {
    const packed = deflateRawSync(randomBytes(2 * MB));
    let [given, ended] = [0, false];
    const source = async function* () {
      try {
        for (let at = 0; at < packed.length; at += 1000) {
          given += 1;
          yield new Uint8Array(packed.subarray(at, at + 1000));
        }
      } finally {
        ended = true;
      }
    };
    let bytes = 0;
    for await (const piece of inflatePieces(source())) {
      bytes += piece.length;
      if (bytes > 100_000) break;
    }
    await vi.waitFor(() => expect(ended).toBe(true));
    // Of 2,098: what was asked for, and what zlib takes in ahead.
    expect(given).toBeLessThan(500);
    for await (const piece of inflatePieces([deflateRawSync(new Uint8Array(50 * MB))] as never))
      expect(piece.length).toBeLessThanOrEqual(64 * 1024);
  });

  it('gives every byte, and an error for bytes that are cut or no deflate', async () => {
    const data = new Uint8Array(MB + 7).map((_, i) => (i * 31) % 251);
    const all = async (packed: Uint8Array) => {
      const parts: Uint8Array[] = [];
      const pieces = async function* () {
        yield packed.subarray(0, 10);
        yield packed.subarray(10);
      };
      for await (const piece of inflatePieces(pieces())) parts.push(piece);
      return Buffer.concat(parts);
    };
    const packed = new Uint8Array(deflateRawSync(data));
    expect((await all(packed)).equals(Buffer.from(data))).toBe(true);
    expect((await all(new Uint8Array(deflateRawSync(new Uint8Array())))).length).toBe(0);
    await expect(all(packed.subarray(0, -5))).rejects.toThrow();
    await expect(all(new Uint8Array(20).fill(0xff))).rejects.toThrow();
  });

  it('refuses a file that unpacks to more than its zip says, and never uses the stream of the browser', async () => {
    vi.stubGlobal(
      'DecompressionStream',
      class {
        constructor() {
          throw new Error('not on a server');
        }
      },
    );
    const zip = await zipOf('knowledge/a.md', new Uint8Array(5 * MB));
    expect((await storeOf().previewImport(zip)).added).toEqual(['knowledge/a.md']);
    const view = new DataView(zip.buffer);
    const directory = view.getUint32(zip.length - 6, true);
    view.setUint32(directory + 24, 10, true);
    view.setUint32(22, 10, true);
    const error = await refusal(storeOf().previewImport(zip));
    expect([error.status, error.message]).toEqual([400, 'the zip is damaged: "knowledge/a.md" is not the size it says']);
  });
});
