import { createHash, randomBytes } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ApiError } from '@madison/core/api/errors';
import { fitsOneRequest, importId, type ImportFile, listOf, openBigZip, PART_LIMITS, partsOf, partZip, seenHash } from '../import-parts';
import { isLeftOut } from '../brain-paths';
import { R2BrainStore } from '../r2';
import { writeZip } from '../zip';
import { FakeR2 } from './fake-r2';

const text = (value: string) => new TextEncoder().encode(value);
const MB = 1024 * 1024;
/** The storage cap of a workspace, in CI. A small part of it on a person's machine. */
const FULL = Boolean(process.env.CI);

async function zipOf(files: Record<string, string>): Promise<Blob> {
  const chunks: BlobPart[] = [];
  for await (const chunk of writeZip(Object.entries(files).map(([path, data]) => ({ path, data: text(data) }))))
    chunks.push(chunk as Uint8Array<ArrayBuffer>);
  return new Blob(chunks);
}
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error('expected a refusal');
    },
    (error: unknown) => error as ApiError,
  );

let bucket: FakeR2;
let store: R2BrainStore;
let clock: number;
const storeOf = (maxBytes = 500 * MB) =>
  new R2BrainStore({
    bucket,
    workspaceId: 'w1',
    now: () => new Date((clock += 1)),
    caps: { maxBytes: () => maxBytes, maxFileBytes: () => 25 * MB },
  });

beforeEach(() => {
  bucket = new FakeR2();
  clock = Date.UTC(2026, 11, 21, 12);
  store = storeOf();
});

/** What the page does with a big zip: look at the list, then send part after part. */
async function look(zip: Blob) {
  const files = await openBigZip(zip);
  const list = await listOf(zip, files);
  return { files, list, id: await importId(list), check: await store.checkImport(list) };
}
async function send(zip: Blob, { files, id, check }: Awaited<ReturnType<typeof look>>, stopAfter = Infinity) {
  const wanted = new Set([...check.added, ...check.changed]);
  const parts = partsOf(files.filter(({ brainPath }) => wanted.has(brainPath)));
  let done = check.unchanged;
  for (const part of parts.slice(0, stopAfter)) {
    done += part.length;
    const paths = part.map(({ brainPath }) => brainPath);
    const bytes = new Uint8Array(await (await partZip(zip, part)).arrayBuffer());
    await store.importPart({
      zip: bytes,
      seen: await seenHash(paths, check.versions),
      id,
      done,
      total: files.filter(({ brainPath }) => !isLeftOut(brainPath)).length,
      author: 'm',
    });
  }
  return parts.length;
}

describe('an import in parts', () => {
  const many = Object.fromEntries(
    Array.from({ length: 1200 }, (_, i) => [`acme/knowledge/n${i}.md`, `# Note ${i}\n${'words '.repeat(50)}`]),
  );
  const brain = { ...many, 'acme/CLAUDE.md': '# Acme', 'acme/madison.yaml': 'company: x', 'acme/.git/config': 'x' };

  it('adds and replaces the files of a big zip, keeps the others, and goes on after a stop', async () => {
    bucket.seed('ws/w1/brain/knowledge/n7.md', 'older');
    bucket.seed('ws/w1/brain/knowledge/mine.md', 'stays');
    const zip = await zipOf(brain);
    const seen = await look(zip);
    // Small, but more changes than one request makes.
    expect(fitsOneRequest(zip, seen.files)).toBe(true);
    expect(seen.check).toMatchObject({ changed: ['knowledge/n7.md'], unchanged: 0 });
    expect(seen.check.added).toHaveLength(1200);
    expect(seen.check.skipped).toEqual(['.git/config', 'madison.yaml']);
    expect(bucket.text('ws/w1/brain/knowledge/n7.md')).toBe('older');

    expect(await send(zip, seen, 1)).toBe(3);
    expect((await store.storage()).importing).toEqual([{ id: seen.id, done: 500, total: 1201, running: true }]);
    clock += 6 * 60_000;
    expect((await store.storage()).importing[0]!.running).toBe(false);

    const again = await look(zip);
    expect(seen.check.started).toBe(false);
    expect(again.check).toMatchObject({ unchanged: 500, started: true });
    expect(again.id).toBe(seen.id);
    // It goes on. While a part is written, it runs for other people too; a part that fails leaves the mark as it was.
    const mark = () => JSON.parse(bucket.text(`ws/w1/brain-import/${seen.id}`)!) as { done: number; at: number };
    const old = mark();
    let during = old;
    bucket.beforePut = (key) => {
      if (!key.startsWith('ws/w1/brain/')) return;
      during = mark();
      throw new Error('R2 is away');
    };
    await expect(send(zip, again, 1)).rejects.toThrow('R2 is away');
    bucket.beforePut = null;
    expect(during).toMatchObject({ done: 500 });
    expect(during.at).toBeGreaterThan(old.at);
    expect(mark()).toEqual(old);
    await send(zip, await look(zip));
    expect((await store.storage()).importing).toEqual([]);
    expect((await look(zip)).check).toMatchObject({ added: [], changed: [], unchanged: 1201 });
    expect(bucket.text('ws/w1/brain/knowledge/n7.md')).toBe(many['acme/knowledge/n7.md']);
    expect(bucket.text('ws/w1/brain/knowledge/mine.md')).toBe('stays');
    expect(bucket.objects.has('ws/w1/brain/madison.yaml')).toBe(false);
  });

  it('is complete with the CLAUDE.md of another Madison, whose workspace line it changes', async () => {
    const line = (id: string) => `# Acme\nWorkspace id in Madison's database: \`${id}\``;
    const zip = await zipOf({ ...many, 'acme/CLAUDE.md': line('another-workspace') });
    await send(zip, await look(zip));
    expect(bucket.text('ws/w1/brain/CLAUDE.md')).toBe(line('w1'));
    const again = await look(zip);
    expect(again.check).toMatchObject({ added: [], changed: [], unchanged: 1201 });
    // Another import of the file, and its undo: it is the zip's one again.
    const other = Buffer.from(await (await zipOf({ 'acme/CLAUDE.md': line('w1').replace('Acme', 'Other') })).arrayBuffer());
    const { token } = await store.previewImport(other);
    const { commit } = await store.importZip({ zip: other, mode: 'merge', token });
    expect((await look(zip)).check.changed).toEqual(['CLAUDE.md']);
    await store.undoImport(commit!);
    expect((await look(zip)).check).toMatchObject({ changed: [], unchanged: 1201 });
    // Somebody writes the file: it is another one than the zip's.
    bucket.seed('ws/w1/brain/CLAUDE.md', line('w1'));
    expect((await look(zip)).check.changed).toEqual(['CLAUDE.md']);
  });

  it('refuses a part when one of its files changed after the look, and writes nothing of it', async () => {
    bucket.seed('ws/w1/brain/knowledge/n7.md', 'older');
    const zip = await zipOf(brain);
    const seen = await look(zip);
    bucket.seed('ws/w1/brain/knowledge/n8.md', 'someone else wrote this');
    const refused = await refusal(send(zip, seen));
    expect(refused.status).toBe(409);
    expect(refused.message).toMatch(/changed in the brain after you looked/);
    expect(bucket.text('ws/w1/brain/knowledge/n8.md')).toBe('someone else wrote this');
    expect(bucket.text('ws/w1/brain/knowledge/n7.md')).toBe('older');
  });

  it('two imports at once have a notice each, and one that changed nothing has none', async () => {
    const zip = await zipOf(brain);
    const first = await look(zip);
    await send(zip, first, 1);
    const small = await zipOf({ 'assets/A.md': 'one', 'assets/a.md': 'two' });
    const second = await look(small);
    await send(small, second);
    expect(bucket.text('ws/w1/brain/assets/A.md')).toBe('one');
    expect((await store.storage()).importing.map(({ id }) => id)).toEqual([first.id]);
    await store.endImport(first.id);

    const third = await look(await zipOf({ 'assets/c.md': 'c' }));
    bucket.beforePut = (key) => {
      if (key === 'ws/w1/brain/assets/c.md') throw new Error('R2 is away');
    };
    await expect(send(await zipOf({ 'assets/c.md': 'c' }), third)).rejects.toThrow('R2 is away');
    bucket.beforePut = null;
    expect((await store.storage()).importing).toEqual([]);
    // The answer to the last part is lost: the page looks again, and ends the import.
    bucket.beforeDelete = (key) => {
      if (key.startsWith('ws/w1/brain-import/')) throw new Error('R2 is away');
    };
    await expect(send(await zipOf({ 'assets/c.md': 'c' }), third)).rejects.toThrow('R2 is away');
    expect((await store.storage()).importing).toHaveLength(1);
    expect(await store.checkImport(third.list)).toMatchObject({ added: [], changed: [] });
  });

  it('trusts no list: a part with a file that the brain cannot take is refused, whatever was checked', async () => {
    const part = async (files: Record<string, string>, of: R2BrainStore = store) => {
      const zip = new Uint8Array(await (await zipOf(files)).arrayBuffer());
      return refusal(of.importPart({ zip, seen: await seenHash(Object.keys(files), {}), id: 'a'.repeat(64), done: 1, total: 1 }));
    };
    expect((await part({ '../../w2/brain/x.md': 'x' })).status).toBe(400);
    expect((await part({ 'knowledge/x.md': 'x'.repeat(2 * MB) }, storeOf(MB))).status).toBe(413);
    expect((await part({ '.env': 'KEY=1' })).status).toBe(400);
    expect([...bucket.objects.keys()]).toEqual([]);
  });

  it('checks the whole list before the first part: room, sizes, paths, and a file where the brain has a folder', async () => {
    bucket.seed('ws/w1/brain/knowledge/a.md', 'x'.repeat(MB));
    const file = (path: string, size = 1): ImportFile => ({ path, size, sha256: '0'.repeat(64) });
    const check = (files: ImportFile[], of = store) => refusal(of.checkImport(files));
    expect((await check([file('assets/x.bin', MB)], storeOf(1.5 * MB))).message).toMatch(
      /^The brain has no room for this zip\. Our team was told\. Delete files on the Brain page/,
    );
    expect((await check([file('assets/x.bin', 26 * MB)])).message).toBe('assets/x.bin is bigger than 25 MB, the limit of one file');
    expect((await check([file('knowledge')])).message).toMatch(/^knowledge is a folder here/);
    expect((await check([file('knowledge/a.md/b.md')])).message).toMatch(/^knowledge\/a\.md is a file here/);
    expect((await check([file('../x.md')])).status).toBe(400);
    expect((await check([file('a.md'), file('a.md')])).message).toMatch(/twice/);
    expect((await check([file('.git/config')])).message).toMatch(/no file of a brain/);
  });
});

it(`takes back a zip of ${FULL ? '500 MB and 5,000 files' : 'many files'}, with the biggest files that a brain may have`, async () => {
  const big = FULL ? 12 : 2;
  const small = FULL ? 4988 : 700;
  const noise = randomBytes(PART_LIMITS.fileBytes + 256);
  const files = Array.from({ length: big + small }, (_, i) => ({
    path: `assets/${String(i).padStart(4, '0')}.png`,
    data: noise.subarray(i % 256, (i % 256) + (i < big ? PART_LIMITS.fileBytes : 41 * 1024)),
  }));
  // The zip as a file on a disk: its bytes are made when they are read.
  const pieces: Array<{ at: number; bytes: Uint8Array }> = [];
  let size = 0;
  const add = (bytes: Uint8Array) => {
    pieces.push({ at: size, bytes });
    size += bytes.length;
  };
  const central = files.map(({ path, data }) => {
    const [local, entry] = [Buffer.alloc(30), Buffer.alloc(46)];
    const crc = crc32(data);
    local.writeUInt32LE(0x04034b50, 0);
    entry.writeUInt32LE(0x02014b50, 0);
    for (const [head, at] of [
      [local, 14],
      [entry, 16],
    ] as const) {
      head.writeUInt32LE(crc, at);
      head.writeUInt32LE(data.length, at + 4);
      head.writeUInt32LE(data.length, at + 8);
      head.writeUInt16LE(path.length, at + 12);
    }
    entry.writeUInt32LE(size, 42);
    add(Buffer.concat([local, Buffer.from(path)]));
    add(data);
    return Buffer.concat([entry, Buffer.from(path)]);
  });
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(central).length, 12);
  end.writeUInt32LE(size, 16);
  add(Buffer.concat([...central, end]));
  const zip = {
    size,
    slice: (from = 0, to = size) =>
      new Blob(
        pieces
          .filter(({ at, bytes }) => at < to && at + bytes.length > from)
          .map(({ at, bytes }) => bytes.subarray(Math.max(0, from - at), to - at) as Uint8Array<ArrayBuffer>),
      ),
  } as Blob;

  // The bucket keeps the hash that the store made of the bytes it got, and not the bytes.
  const put = bucket.put.bind(bucket);
  let largest = 0;
  bucket.put = async (key, value, options) => {
    const result = await put(key, value, options);
    if (key.startsWith('ws/w1/brain/')) {
      const kept = bucket.objects.get(key)!;
      largest = Math.max(largest, kept.data.length);
      bucket.objects.set(key, { ...kept, data: { length: kept.data.length } as Uint8Array });
    }
    return result;
  };
  const seen = await look(zip);
  expect(seen.check.added).toHaveLength(files.length);
  await send(zip, seen);
  const list = files.map(({ path, data }) => ({ path, size: data.length, sha256: createHash('sha256').update(data).digest('hex') }));
  expect(await store.checkImport(list)).toMatchObject({ added: [], changed: [], unchanged: files.length });
  expect(largest).toBe(PART_LIMITS.fileBytes);
  expect((await store.storage()).importing).toEqual([]);
}, 120_000);
