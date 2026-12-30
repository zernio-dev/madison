import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiError } from '@madison/core/api/errors';
import { R2BrainStore, workspaceBrainStoreOn } from '../r2';
import type { ZipUpload } from '../types';
import { writeZip } from '../zip';
import { FakeR2 } from './fake-r2';

const MB = 1024 * 1024;
const NOW = Date.UTC(2026, 11, 22, 12);
const text = (value: string) => new TextEncoder().encode(value);
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error('expected a refusal');
    },
    (error: unknown) => error as ApiError,
  );
async function zipOf(files: Record<string, Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
  const parts: Uint8Array[] = [];
  for await (const part of writeZip(Object.entries(files).map(([path, data]) => ({ path, data })))) parts.push(part);
  return new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
}
/** `data` as a request brings it, in pieces. */
const bodyOf = (data: Uint8Array) => new Blob([data as Uint8Array<ArrayBuffer>]).stream();

let bucket: FakeR2;
let store: R2BrainStore;
let deleted: boolean;
let clock: number;
const uploads = () => [...bucket.objects.keys()].filter((key) => key.startsWith('ws/w1/brain-upload/'));
const left = (name: string, { size, age }: { size: number; age: number }) =>
  bucket.objects.set(`ws/w1/brain-upload/${name}`, { data: { length: size } as Uint8Array, etag: name, uploaded: new Date(NOW - age) });
const upload = <T>(zip: Uint8Array, use: (zip: ZipUpload) => Promise<T>) => store.withUpload({ body: bodyOf(zip), size: zip.length }, use);
async function takeIn(zip: Uint8Array, mode: 'merge' | 'replace' = 'merge') {
  const { token } = await upload(zip, (sent) => store.previewImport(sent));
  return upload(zip, (sent) => store.importZip({ zip: sent, mode, token, author: 'm' }));
}

beforeEach(() => {
  bucket = new FakeR2();
  deleted = false;
  clock = NOW;
  store = new R2BrainStore({
    bucket,
    workspaceId: 'w1',
    now: () => new Date((clock += 1)),
    caps: { maxBytes: () => 500 * MB, maxFileBytes: () => 25 * MB, deleted: async () => deleted },
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('the zip of an import', () => {
  it('goes through the bucket, and no large file of it is ever whole in the memory: not at the look, the write, the undo copy or the undo', async () => {
    // What the store holds as one piece: a value that it writes, and an object that it reads at once.
    let largest = 0;
    const [put, get] = [bucket.put.bind(bucket), bucket.get.bind(bucket)];
    bucket.put = (key, value, options) => {
      if (value instanceof Uint8Array) largest = Math.max(largest, value.length);
      return put(key, value, options);
    };
    bucket.get = async (key, options) => {
      const object = await get(key, options);
      if (!object) return null;
      const arrayBuffer = () => {
        largest = Math.max(largest, object.size);
        return object.arrayBuffer();
      };
      return { ...object, arrayBuffer };
    };
    const [first, second] = [new Uint8Array(randomBytes(6 * MB)), new Uint8Array(randomBytes(5 * MB))];
    const files = { 'knowledge/a.md': text('one'), 'assets/film.mp4': first, 'knowledge/big.md': new Uint8Array(20 * MB).fill(97) };
    expect(await takeIn(await zipOf(files))).toMatchObject({ added: 3, changed: 0 });
    for (const [path, data] of Object.entries(files)) expect(Buffer.compare(bucket.objects.get(`ws/w1/brain/${path}`)!.data, data)).toBe(0);
    const { commit } = await takeIn(await zipOf({ 'assets/film.mp4': second }));
    expect(Buffer.compare(bucket.objects.get('ws/w1/brain/assets/film.mp4')!.data, second)).toBe(0);
    await store.undoImport(commit!);
    expect(Buffer.compare(bucket.objects.get('ws/w1/brain/assets/film.mp4')!.data, first)).toBe(0);
    // The same zip again changes nothing: each file has the hash of its bytes.
    expect((await upload(await zipOf(files), (zip) => store.previewImport(zip))).unchanged).toBe(3);
    expect(largest).toBeLessThanOrEqual(MB);
    expect(uploads()).toEqual([]);
  });

  it('tells the bucket the length of the upload and of each large file, as a Worker must', async () => {
    const lengths: number[] = [];
    vi.stubGlobal(
      'FixedLengthStream',
      class extends TransformStream<Uint8Array, Uint8Array> {
        constructor(size: number) {
          let left = size;
          lengths.push(size);
          super({
            transform(piece, controller) {
              left -= piece.length;
              if (left < 0) throw new Error('more than the length');
              controller.enqueue(piece);
            },
            flush() {
              if (left > 0) throw new Error('less than the length');
            },
          });
        }
      },
    );
    const large = new Uint8Array(randomBytes(2 * MB));
    const zip = await zipOf({ 'knowledge/a.md': text('one'), 'assets/film.mp4': large });
    expect(await takeIn(zip)).toMatchObject({ added: 2 });
    expect(Buffer.compare(bucket.objects.get('ws/w1/brain/assets/film.mp4')!.data, large)).toBe(0);
    expect(lengths).toEqual([zip.length, zip.length, 2 * MB]);
  });

  it('leaves no stream open when the bucket fails in the middle of a change', async () => {
    const [first, second] = [new Uint8Array(randomBytes(2 * MB)), new Uint8Array(randomBytes(2 * MB))];
    await takeIn(await zipOf({ 'assets/film.mp4': first }));
    const put = bucket.put.bind(bucket);
    const given: ReadableStream[] = [];
    let fails: (key: string) => boolean = () => false;
    bucket.put = (key, value, options) => {
      if (!fails(key)) return put(key, value, options);
      if (value instanceof ReadableStream) given.push(value);
      return Promise.reject(new Error('the bucket is away'));
    };
    const zip = await zipOf({ 'assets/film.mp4': second });
    // The copy for the undo, and then the write.
    for (const where of ['/brain-undo/', '/brain/']) {
      let once = true;
      fails = (key) => key.includes(where) && once && !(once = false);
      await expect(takeIn(zip)).rejects.toThrow('the bucket is away');
      expect(Buffer.compare(bucket.objects.get('ws/w1/brain/assets/film.mp4')!.data, first)).toBe(0);
    }
    expect(given).toHaveLength(2);
    for (const stream of given) expect((await stream.getReader().read()).done).toBe(true);
    expect(uploads()).toEqual([]);
  });

  it('is as the preview of the same bytes: a slow one holds nobody up', async () => {
    const zip = await zipOf({ 'knowledge/a.md': text('one') });
    let go = () => {};
    const waits = new Promise<void>((resolve) => (go = resolve));
    const slow = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(zip.slice(0, 20));
        await waits;
        controller.enqueue(zip.slice(20));
        controller.close();
      },
    });
    const late = store.withUpload({ body: slow, size: zip.length }, (sent) => store.previewImport(sent));
    expect(await takeIn(await zipOf({ 'knowledge/b.md': text('two') }))).toMatchObject({ added: 1 });
    go();
    expect(await late).toEqual(await store.previewImport(zip));
  });

  it('is removed after an error too, and one that is shorter or longer than it says is refused', async () => {
    const zip = await zipOf({ 'knowledge/a.md': text('one') });
    expect((await refusal(upload(text('no zip at all, but long enough'), (sent) => store.previewImport(sent)))).message).toBe(
      'the file is not a zip',
    );
    const fails = upload(zip, async () => {
      expect(uploads()).toHaveLength(1);
      throw new Error('the work failed');
    });
    await expect(fails).rejects.toThrow('the work failed');
    for (const [size, message] of [
      [zip.length + 1, 'The upload stopped before its end. Try again'],
      [zip.length - 1, 'The file is bigger than the upload says'],
      [27 * MB, 'The file is bigger than 26 MB'],
    ] as const) {
      const error = await refusal(store.withUpload({ body: bodyOf(zip), size }, (sent) => store.previewImport(sent)));
      expect([error.status, error.message]).toEqual([400, message]);
    }
    expect(uploads()).toEqual([]);
  });

  it('that a stopped Worker left goes after 15 minutes, with the next import, change or look at the storage', async () => {
    const [old, young] = [
      { size: 3, age: 16 * 60_000 },
      { size: 3, age: 14 * 60_000 },
    ];
    for (const next of [
      async () => upload(await zipOf({ 'knowledge/a.md': text('one') }), (zip) => store.previewImport(zip)),
      async () => store.storage(),
      async () => takeIn(await zipOf({ 'knowledge/c.md': text(String(Math.random())) })),
      async () =>
        store.publish({
          writes: [{ path: 'knowledge/p.md', data: text('p') }],
          deletes: [],
          base: { 'knowledge/p.md': null },
          author: 'm',
          subject: 's',
          source: 'chat',
        }),
    ]) {
      left('old', old);
      left('young', young);
      await next();
      expect(uploads()).toEqual(['ws/w1/brain-upload/young']);
    }
  });

  it('waits its turn when the workspace has more than four full ones at the same time, and counts for no storage', async () => {
    const zip = await zipOf({ 'knowledge/a.md': text('one') });
    for (const name of ['1', '2', '3', '4']) left(name, { size: 26 * MB, age: 1000 });
    const error = await refusal(upload(zip, (sent) => store.previewImport(sent)));
    expect([error.status, error.message]).toEqual([409, 'Other imports of this workspace are running. Try again when they are finished']);
    expect(uploads()).toHaveLength(4);
    expect((await store.storage()).largest).toEqual([]);
    bucket.objects.delete('ws/w1/brain-upload/1');
    expect(await takeIn(zip)).toMatchObject({ added: 1 });
  });

  it('leaves nothing in a workspace that was deleted meanwhile', async () => {
    deleted = true;
    await expect(upload(await zipOf({ 'knowledge/a.md': text('one') }), (zip) => store.previewImport(zip))).rejects.toThrow();
    expect([...bucket.objects.keys()]).toEqual([]);
    left('x', { size: 3, age: 0 });
    await workspaceBrainStoreOn(bucket).deleteAll('w1');
    expect(uploads()).toEqual([]);
  });
});
