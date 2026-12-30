import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@madison/core/api/errors';
import { MAX_FILE_BYTES } from '../../company-files-types';
import { brainMount, BRAIN_MOUNT_PATH } from '../mount';
import { BrainPathError, checkBrainPath, checkWorkspaceId } from '../paths';
import { R2BrainStore, workspaceBrainStoreOn } from '../r2';
import { changeOf, stagedFiles, type BaseFile } from '../staging';
import type { StorageCaps, StorageUse } from '../types';
import { fitsOneZip, writeZip, ZIP_LIMITS, zipStream } from '../zip';
import { FakeR2 } from './fake-r2';
import { readZip } from './read-zip';

const text = (value: string) => new TextEncoder().encode(value);
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error('expected a refusal');
    },
    (error: unknown) => error as ApiError,
  );

async function zipOf(files: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of writeZip(
    Object.entries(files).map(([path, data]) => ({ path, data: typeof data === 'string' ? text(data) : data })),
  ))
    chunks.push(chunk);
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

let bucket: FakeR2;
let store: R2BrainStore;
let clock: number;

beforeEach(() => {
  bucket = new FakeR2();
  clock = Date.UTC(2026, 11, 21, 12);
  store = new R2BrainStore({ bucket, workspaceId: 'w1', now: () => new Date(clock) });
  bucket.seed('ws/w1/brain/CLAUDE.md', "# Madison\n\nWorkspace id in Madison's database: `old`\n");
  bucket.seed('ws/w1/brain/knowledge/icp.md', 'one\ntwo\nthree\n');
  bucket.seed('ws/w1/brain/assets/logo.png', '\u0000PNG');
  // Another workspace, and keys next to the brain: never shown, never changed.
  bucket.seed('ws/w2/brain/knowledge/secret.md', 'theirs');
  bucket.seed('ws/w1/sessions/s1.json', '{}');
  bucket.seed('ws/w10/brain/x.md', 'w10');
});

const etag = (path: string) => bucket.objects.get(`ws/w1/brain/${path}`)?.etag ?? null;
const otherKeys = () => [...bucket.objects.keys()].filter((key) => !key.startsWith('ws/w1/')).sort();

describe('paths and workspace ids', () => {
  it('refuses a workspace id that could name another prefix', () => {
    for (const id of ['', '../w2', 'w1/brain', '.', 'w1 ', '-a', 'a'.repeat(65), 'w1\n', 7])
      expect(() => checkWorkspaceId(id)).toThrow(BrainPathError);
    expect(() => new R2BrainStore({ bucket, workspaceId: '../w2' })).toThrow(BrainPathError);
    expect(checkWorkspaceId('0f6a2c1e-77b1-4c1a-9d3e-aa11bb22cc33')).toBe('0f6a2c1e-77b1-4c1a-9d3e-aa11bb22cc33');
  });

  it('refuses a path that leaves the brain or hides in it', () => {
    for (const path of [
      '',
      '../x.md',
      'a/../../w2/brain/x',
      '/etc/passwd',
      'c:/x',
      'a\\b',
      '.env',
      'a/.git/config',
      'a//b',
      'a/./b',
      'x\u0001',
      'e\u0301.md',
    ])
      expect(() => checkBrainPath(path), JSON.stringify(path)).toThrow(BrainPathError);
    expect(() => store.keyOf('../w2/brain/x')).toThrow(BrainPathError);
    expect(store.keyOf('knowledge/icp.md')).toBe('ws/w1/brain/knowledge/icp.md');
  });
});

describe('the Files view', () => {
  it('lists only this workspace, folders first, with no path bar', async () => {
    const tree = await store.tree();
    expect(tree.hostPath).toBe('');
    expect(tree.truncated).toBe(false);
    expect(tree.children.map((node) => node.path)).toEqual(['assets', 'knowledge', 'CLAUDE.md']);
    expect(JSON.stringify(tree)).not.toContain('secret');
    expect(JSON.stringify(tree)).not.toContain('s1.json');
    expect(JSON.stringify(tree)).not.toContain('w10');
  });

  it('reads the start of a file, and stops there', async () => {
    const start = async (bytes: number) => new TextDecoder().decode((await store.getStart('knowledge/icp.md', bytes))!);
    expect(await start(5)).toBe('one\nt');
    expect(await start(1000)).toBe('one\ntwo\nthree\n');
    bucket.seed('ws/w1/brain/empty.md', '');
    expect(await store.getStart('empty.md', 5)).toHaveLength(0);
    expect(await store.getStart('nope.md', 5)).toBeNull();
  });

  it('reads text, binary and big files, and refuses the rest', async () => {
    expect(await store.file('knowledge/icp.md')).toEqual({
      kind: 'text',
      path: 'knowledge/icp.md',
      size: 14,
      markdown: true,
      content: 'one\ntwo\nthree\n',
    });
    expect((await store.file('assets/logo.png')).kind).toBe('binary');
    bucket.seed('ws/w1/brain/big.txt', 'x'.repeat(MAX_FILE_BYTES + 1));
    expect(await store.file('big.txt')).toMatchObject({ kind: 'too_big', size: MAX_FILE_BYTES + 1 });
    expect((await refusal(store.file('nope.md'))).status).toBe(404);
    expect((await refusal(store.file('knowledge'))).status).toBe(400);
    expect((await refusal(store.file('../w2/brain/knowledge/secret.md'))).status).toBe(400);
    expect((await refusal(store.file(['knowledge/icp.md']))).status).toBe(400);
  });
});

describe('publish', () => {
  const change = (over: Partial<Parameters<R2BrainStore['publish']>[0]> = {}) => ({
    writes: [
      { path: 'knowledge/icp.md', data: text('one\n2\nthree\n') },
      { path: 'knowledge/new.md', data: text('new') },
    ],
    deletes: ['assets/logo.png'],
    base: { 'knowledge/icp.md': etag('knowledge/icp.md'), 'knowledge/new.md': null, 'assets/logo.png': etag('assets/logo.png') },
    author: 'ana@example.com',
    subject: 'learn: update icp.md',
    source: 'chat' as const,
    sessionId: 's1',
    ...over,
  });

  it('writes the files and one history entry, outside the mount', async () => {
    const before = otherKeys();
    const result = await store.publish(change());
    expect(result).toMatchObject({ added: 1, changed: 1, removed: 1 });
    expect(result.id).toMatch(/^[0-9a-f]{40}$/);
    expect(bucket.text('ws/w1/brain/knowledge/icp.md')).toBe('one\n2\nthree\n');
    expect(bucket.text('ws/w1/brain/knowledge/new.md')).toBe('new');
    expect(bucket.objects.has('ws/w1/brain/assets/logo.png')).toBe(false);
    const [entry] = await store.history();
    expect(entry).toMatchObject({
      id: result.id,
      author: 'ana@example.com',
      source: 'chat',
      sessionId: 's1',
      added: ['knowledge/new.md'],
      changed: ['knowledge/icp.md'],
      removed: ['assets/logo.png'],
    });
    expect([...bucket.objects.keys()].some((key) => key.startsWith('ws/w1/brain-history/'))).toBe(true);
    expect(bucket.objects.has('ws/w1/brain-lock')).toBe(false);
    expect(otherKeys()).toEqual(before);
    expect(bucket.touched.every((key) => key.startsWith('ws/w1/'))).toBe(true);
  });

  it('refuses a change made over another version, and writes nothing', async () => {
    bucket.seed('ws/w1/brain/knowledge/icp.md', 'someone else');
    const error = await refusal(store.publish(change({ base: { ...change().base, 'knowledge/icp.md': 'e1' } })));
    expect(error.status).toBe(409);
    expect(bucket.text('ws/w1/brain/knowledge/icp.md')).toBe('someone else');
    expect(bucket.objects.has('ws/w1/brain/knowledge/new.md')).toBe(false);
    expect(await store.history()).toEqual([]);
  });

  it('needs a base for every path, and a new file must still be new', async () => {
    expect((await refusal(store.publish(change({ base: {} })))).status).toBe(400);
    bucket.seed('ws/w1/brain/knowledge/new.md', 'already');
    expect((await refusal(store.publish(change()))).status).toBe(409);
  });

  it('rolls back what it wrote when another writer comes in half way', async () => {
    const original = bucket.text('ws/w1/brain/knowledge/icp.md');
    bucket.beforePut = (key) => {
      if (key === 'ws/w1/brain/knowledge/icp.md') bucket.seed(key, 'raced');
    };
    expect((await refusal(store.publish(change()))).status).toBe(409);
    bucket.beforePut = null;
    expect(original).toBe('one\ntwo\nthree\n');
    expect(bucket.text('ws/w1/brain/knowledge/icp.md')).toBe('raced');
    expect(bucket.objects.has('ws/w1/brain/knowledge/new.md')).toBe(false);
    expect(bucket.objects.has('ws/w1/brain/assets/logo.png')).toBe(true);
    expect([...bucket.objects.keys()].filter((key) => key.startsWith('ws/w1/brain-undo/'))).toEqual([]);
    expect(await store.history()).toEqual([]);
  });

  it('keeps the storage caps', async () => {
    const small = new R2BrainStore({ bucket, workspaceId: 'w1', caps: { maxBytes: () => 40, maxFileBytes: () => 10 } });
    expect(
      (await refusal(small.publish(change({ writes: [{ path: 'knowledge/new.md', data: text('x'.repeat(11)) }], deletes: [] })))).status,
    ).toBe(413);
    expect(
      (await refusal(small.publish(change({ writes: [{ path: 'knowledge/new.md', data: text('x'.repeat(10)) }], deletes: [] })))).status,
    ).toBe(413);
  });

  it('refuses a path that is a file and a folder', async () => {
    const error = await refusal(
      store.publish(
        change({ writes: [{ path: 'knowledge/icp.md/x.md', data: text('x') }], deletes: [], base: { 'knowledge/icp.md/x.md': null } }),
      ),
    );
    expect(error.status).toBe(409);
  });

  it('refuses a path outside the brain before it reads anything', async () => {
    const error = await refusal(
      store.publish(change({ writes: [{ path: '../w2/brain/knowledge/secret.md', data: text('x') }], deletes: [] })),
    );
    expect(error.status).toBe(400);
    expect(bucket.text('ws/w2/brain/knowledge/secret.md')).toBe('theirs');
  });

  it('waits for another change, and takes over a lock that its holder left', async () => {
    bucket.seed('ws/w1/brain-lock', JSON.stringify({ until: clock + 60_000 }));
    const refused = await refusal(store.publish(change()));
    expect([refused.status, refused.message]).toEqual([
      409,
      'Another change of the brain is running. Try again when it is finished, within 1 minute',
    ]);
    clock += 61_000;
    expect((await store.publish(change())).id).not.toBeNull();
    expect(bucket.objects.has('ws/w1/brain-lock')).toBe(false);
  });

  it('reads again after a fault of R2 that passes, and writes nothing twice', async () => {
    const passing = () => new Error('We encountered an internal error. Please try again. (10001)');
    const list = vi.spyOn(bucket, 'list').mockRejectedValueOnce(passing()).mockRejectedValueOnce(passing());
    expect((await store.list()).size).toBeGreaterThan(0);
    expect(list).toHaveBeenCalledTimes(3);
    list.mockRejectedValueOnce(new Error('no right to this bucket'));
    await expect(store.list()).rejects.toThrow('no right');
    expect(list).toHaveBeenCalledTimes(4);
    const put = vi.spyOn(bucket, 'put').mockRejectedValueOnce(passing());
    await expect(store.publish(change())).rejects.toThrow('10001');
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('changes nothing for an empty change', async () => {
    expect(await store.publish(change({ writes: [], deletes: [] }))).toEqual({ id: null, added: 0, changed: 0, removed: 0 });
  });
});

describe('export and import', () => {
  it('exports the brain of this workspace as a zip, without files of settings', async () => {
    bucket.seed('ws/w1/brain/production.env', 'KEY=1');
    const { name, body } = await store.exportZip();
    expect(name).toBe('w1-brain.zip');
    const files = await readZip(await bytesOf(body));
    expect(files.map((file) => file.path)).toEqual(['CLAUDE.md', 'assets/logo.png', 'knowledge/icp.md']);
    expect(new TextDecoder().decode(await files[2]!.read())).toBe('one\ntwo\nthree\n');
  });

  const MB = 1024 * 1024;
  const exported = async () => {
    const limits = { ...ZIP_LIMITS, zipBytes: 400 * MB, totalBytes: 400 * MB, fileBytes: 60 * MB, files: 10_000 };
    const zip = await readZip(await bytesOf((await store.exportZip()).body), limits);
    return new Map(await Promise.all(zip.map(async (file) => [file.path, new TextDecoder().decode(await file.read())] as const)));
  };

  it('exports a file over the limits of an import, unpacked as it was', async () => {
    bucket.seed('ws/w1/brain/assets/big.txt', 'big '.repeat(13 * MB));
    const files = await exported();
    expect(files.size).toBe(4);
    expect(files.get('assets/big.txt')).toHaveLength(52 * MB);
  });

  it('exports the newest version of a big file that changes during the export, and never half of each', async () => {
    const key = 'ws/w1/brain/assets/big.txt';
    bucket.seed(key, 'old '.repeat(2 * MB));
    const get = bucket.get.bind(bucket);
    let reads = 0;
    bucket.get = async (wanted) => {
      // After the first read, for the CRC, someone publishes another version.
      if (wanted === key && (reads += 1) === 2) bucket.seed(key, 'newer'.repeat(MB));
      return get(wanted);
    };
    expect((await exported()).get('assets/big.txt')).toBe('newer'.repeat(MB));
    // A small file that is removed meanwhile ends the download with an error: a zip without it would look whole.
    bucket.get = async (wanted) => (wanted.endsWith('icp.md') ? null : get(wanted));
    await expect(exported()).rejects.toThrow('knowledge/icp.md was removed from the brain during the export');
  });

  it('reads nothing before the reader asks, then only a few files ahead, and stops with it', async () => {
    for (let i = 0; i < 100; i += 1) bucket.seed(`ws/w1/brain/assets/f${i}.bin`, 'x'.repeat(100));
    const reads = () => bucket.touched.filter((key) => key.includes('/assets/f')).length;
    await (await store.exportZip()).body.cancel();
    expect(reads()).toBe(0);
    const reader = (await store.exportZip()).body.getReader();
    for (let i = 0; i < 4; i += 1) await reader.read();
    await reader.cancel();
    const before = reads();
    expect(before).toBeLessThan(20);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads()).toBe(before);
  });

  it('knows before it starts whether files fit in one zip', () => {
    expect(fitsOneZip([{ path: 'a', size: 4 * 1024 * MB - 1000 }])).toBe(true);
    expect(fitsOneZip([{ path: 'a', size: 4 * 1024 * MB - 50 }])).toBe(false);
    expect(fitsOneZip(Array.from({ length: 65_535 }, () => ({ path: 'a', size: 0 })))).toBe(false);
  });

  it('previews, merges and undoes an import', async () => {
    const zip = await zipOf({
      'company/CLAUDE.md': "# Madison\n\nWorkspace id in Madison's database: `zip-id`\n",
      'company/knowledge/icp.md': 'one\ntwo\nthree\n',
      'company/knowledge/offer.md': 'offer',
      'company/madison.yaml': 'workspace:\n  id: zip-id\n',
      'company/.env': 'SECRET=1',
      'company/prod.env': 'SECRET=1',
    });
    const preview = await store.previewImport(zip);
    expect(preview).toMatchObject({
      files: 3,
      added: ['knowledge/offer.md'],
      changed: ['CLAUDE.md'],
      unchanged: 1,
      removed: ['assets/logo.png'],
      skipped: ['company/.env', 'company/madison.yaml', 'company/prod.env'],
      mergeConflict: null,
    });
    // The CLAUDE.md line keeps this workspace's id: the zip's only differed by its id and its heading.
    expect((await refusal(store.importZip({ zip, mode: 'merge', token: '0'.repeat(64) }))).status).toBe(409);
    const result = await store.importZip({ zip, mode: 'merge', token: preview.token });
    expect(result).toMatchObject({ added: 1, changed: 1, removed: 0, settingsChanged: false });
    expect(bucket.text('ws/w1/brain/CLAUDE.md')).toContain('`w1`');
    expect(bucket.text('ws/w1/brain/knowledge/offer.md')).toBe('offer');
    expect(bucket.objects.has('ws/w1/brain/assets/logo.png')).toBe(true);

    const undone = await store.undoImport(result.commit!);
    expect(undone.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(bucket.text('ws/w1/brain/CLAUDE.md')).toContain('`old`');
    expect(bucket.objects.has('ws/w1/brain/knowledge/offer.md')).toBe(false);
    expect((await refusal(store.undoImport(result.commit!))).status).toBe(409);
  });

  it('replaces, and an old token stops a second import', async () => {
    const zip = await zipOf({ 'knowledge/only.md': 'only' });
    const preview = await store.previewImport(zip);
    expect(preview.removed).toEqual(['CLAUDE.md', 'assets/logo.png', 'knowledge/icp.md']);
    await store.importZip({ zip, mode: 'replace', token: preview.token });
    expect([...(await store.list()).keys()]).toEqual(['knowledge/only.md']);
    expect((await refusal(store.importZip({ zip, mode: 'replace', token: preview.token }))).status).toBe(409);
  });

  it('takes Replace only when a file of the brain is a folder in the zip', async () => {
    const zip = await zipOf({ 'knowledge/icp.md/deep.md': 'x' });
    const preview = await store.previewImport(zip);
    expect(preview.mergeConflict).toContain('knowledge/icp.md');
    expect((await refusal(store.importZip({ zip, mode: 'merge', token: preview.token }))).status).toBe(409);
    await store.importZip({ zip, mode: 'replace', token: preview.token });
    expect(bucket.text('ws/w1/brain/knowledge/icp.md/deep.md')).toBe('x');
  });

  describe('the example product, in a Merge that brings products', () => {
    const PRODUCTS = join(import.meta.dirname, '../../../../../../examples/company/knowledge/products');
    const EXAMPLE = 'knowledge/products/example-product.md';
    const INDEX = 'knowledge/products/INDEX.md';
    const shipped = (name: string) => readFileSync(join(PRODUCTS, name), 'utf8');
    const PRODUCT = { 'knowledge/products/bike.md': '# Bike\n' };
    const now = (path: string) => (bucket.objects.has(`ws/w1/brain/${path}`) ? bucket.text(`ws/w1/brain/${path}`) : null);
    const look = async (files: Record<string, string | Uint8Array>) => {
      const zip = await zipOf(files);
      return { zip, preview: await store.previewImport(zip) };
    };
    beforeEach(() => {
      bucket.seed(`ws/w1/brain/${EXAMPLE}`, shipped('example-product.md'));
      bucket.seed(`ws/w1/brain/${INDEX}`, shipped('INDEX.md'));
    });

    it('goes with its row, in one change; Undo brings both back', async () => {
      const { zip, preview } = await look(PRODUCT);
      expect([preview.added, preview.changed]).toEqual([['knowledge/products/bike.md'], []]);
      expect(preview.example).toMatchObject({ removed: [EXAMPLE], changed: [INDEX] });
      const result = await store.importZip({ zip, mode: 'merge', token: preview.example!.token });
      expect(result).toMatchObject({ added: 1, changed: 1, removed: 1 });
      expect(now(EXAMPLE)).toBeNull();
      expect(now(INDEX)).not.toContain('example-product');
      expect(now(INDEX)).toContain('| product ');
      expect(now('knowledge/icp.md')).toBe('one\ntwo\nthree\n');
      await store.undoImport(result.commit!);
      expect(now(EXAMPLE)).toBe(shipped('example-product.md'));
      expect(now(INDEX)).toBe(shipped('INDEX.md'));
      expect(now('knowledge/products/bike.md')).toBeNull();
    });

    it('stays with the token of the plan, as an older page sends it', async () => {
      const { zip, preview } = await look(PRODUCT);
      expect(await store.importZip({ zip, mode: 'merge', token: preview.token })).toMatchObject({ added: 1, changed: 0, removed: 0 });
      expect([now(EXAMPLE), now(INDEX)]).toEqual([shipped('example-product.md'), shipped('INDEX.md')]);
    });

    it.each([
      ['the zip has no product', { 'knowledge/new.md': 'new' }],
      ['the zip has the example', { ...PRODUCT, [EXAMPLE]: shipped('example-product.md') }],
      ['the index of the zip names it', { ...PRODUCT, [INDEX]: shipped('INDEX.md') }],
      ['the index of the zip is not UTF-8', { ...PRODUCT, [INDEX]: new Uint8Array(Buffer.from('# Productos de Espa\xf1a\n', 'latin1')) }],
    ])('stays when %s', async (_name, files) => {
      expect((await look(files)).preview.example).toBeUndefined();
    });

    it('stays once a person changed it; a changed row stays alone', async () => {
      bucket.seed(`ws/w1/brain/${INDEX}`, shipped('INDEX.md').replace('A template.', 'Our template.'));
      expect((await look(PRODUCT)).preview.example).toMatchObject({ removed: [EXAMPLE], changed: [] });
      bucket.seed(`ws/w1/brain/${EXAMPLE}`, `${shipped('example-product.md')}\n`);
      expect((await look(PRODUCT)).preview.example).toBeUndefined();
    });

    it('stays when a person changes it after the look, and Replace takes no token of a Merge', async () => {
      const { zip, preview } = await look(PRODUCT);
      expect((await refusal(store.importZip({ zip, mode: 'replace', token: preview.example!.token }))).status).toBe(409);
      bucket.seed(`ws/w1/brain/${EXAMPLE}`, '# Our first product\n');
      expect((await refusal(store.importZip({ zip, mode: 'merge', token: preview.example!.token }))).status).toBe(409);
      expect([now(EXAMPLE), now('knowledge/products/bike.md')]).toEqual(['# Our first product\n', null]);
    });

    it('goes once in two imports of one look at the same time', async () => {
      const { zip, preview } = await look(PRODUCT);
      const one = () => store.importZip({ zip, mode: 'merge', token: preview.example!.token });
      const both = await Promise.allSettled([one(), one()]);
      expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(now(EXAMPLE)).toBeNull();
    });
  });

  it('refuses a zip with no brain file, or one that is not a zip', async () => {
    expect((await refusal(store.previewImport(await zipOf({ '.git/config': 'x', 'madison.yaml': 'a: 1' })))).status).toBe(400);
    expect((await refusal(store.previewImport(text('not a zip')))).status).toBe(400);
  });
});

describe('cloud staging', () => {
  it('reports what a chat changed, as git staging does, and builds its publish', () => {
    const base = new Map<string, BaseFile>([
      ['knowledge/icp.md', { data: text('one\ntwo\nthree\n'), etag: 'e1' }],
      ['knowledge/old.md', { data: text('old\n'), etag: 'e2' }],
      ['knowledge/same.md', { data: text('same\n'), etag: 'e3' }],
    ]);
    const working = new Map([
      ['knowledge/icp.md', text('one\n2\nthree\n')],
      ['knowledge/same.md', text('same\n')],
      ['knowledge/new.md', text('new\n')],
    ]);
    const staged = stagedFiles(base, working);
    expect(staged.map(({ path, status, additions, deletions }) => ({ path, status, additions, deletions }))).toEqual([
      { path: 'knowledge/icp.md', status: 'modified', additions: 1, deletions: 1 },
      { path: 'knowledge/new.md', status: 'added', additions: 1, deletions: 0 },
      { path: 'knowledge/old.md', status: 'deleted', additions: 0, deletions: 1 },
    ]);
    expect(staged[0]!.diff).toBe('--- a/knowledge/icp.md\n+++ b/knowledge/icp.md\n@@ -1,3 +1,3 @@\n one\n-two\n+2\n three');
    const publish = changeOf(base, working, staged, { author: 'ana@example.com', subject: 's', source: 'chat' });
    expect(publish.base).toEqual({ 'knowledge/icp.md': 'e1', 'knowledge/new.md': null, 'knowledge/old.md': 'e2' });
    expect(publish.deletes).toEqual(['knowledge/old.md']);
    expect(publish.writes.map((write) => write.path)).toEqual(['knowledge/icp.md', 'knowledge/new.md']);
    expect(() => stagedFiles(new Map(), new Map([['.git/config', text('x')]]))).toThrow(BrainPathError);
  });
});

describe('the sandbox mount', () => {
  it('mounts only the workspace brain, read-only', () => {
    const endpoint = 'https://account.r2.example';
    const base = { endpoint, bucket: 'madison-brain', accessKeyId: 'k', secretAccessKey: 's' };
    const mount = brainMount({ workspaceId: 'w1', ...base });
    expect(mount).toMatchObject({ mountPath: BRAIN_MOUNT_PATH, keyPrefix: 'ws/w1/brain', access: 'read-only' });
    expect(mount.source.endpoint).toBe(endpoint);
    expect(() => brainMount({ workspaceId: '../w2', ...base })).toThrow();
    expect(() => brainMount({ workspaceId: 'w1', ...base, endpoint: 'http://plain.example' })).toThrow();
    expect(() => brainMount({ workspaceId: 'w1', ...base, bucket: 'Bad_Bucket' })).toThrow();
  });
});

describe('limits of size, count and paths', () => {
  const one = (path: string, data = 'x') => ({
    writes: [{ path, data: text(data) }],
    deletes: [],
    base: { [path]: null },
    author: 'a@example.com',
    subject: 's',
    source: 'chat' as const,
  });

  it('refuses a path whose undo key would pass the 1,024 bytes of an R2 key', async () => {
    const long = `knowledge/${'é'.repeat(400)}.md`;
    expect(() => checkBrainPath(long)).toThrow(BrainPathError);
    expect((await refusal(store.publish(one(long)))).status).toBe(400);
  });

  it('refuses a new file more than 32 levels deep, and keeps one that is there: read, changed, deleted, put back and exported', async () => {
    const deep = (levels: number, name = 'x.md') => `${'a/'.repeat(levels - 1)}${name}`;
    expect((await store.publish(one(deep(32)))).added).toBe(1);
    const refused = await refusal(store.publish(one(deep(33))));
    expect(refused.status).toBe(400);
    expect(refused.message).toMatch(/^a\/a\/.*\/x\.md is more than 32 levels deep$/);
    expect((await refusal(store.previewImport(await zipOf({ [deep(33)]: 'x' })))).message).toMatch(/more than 32 folders deep/);
    expect((await refusal(store.checkImport([{ path: deep(33), size: 1, sha256: '0'.repeat(64) }]))).message).toMatch(/32 levels deep/);

    const there = deep(300, 'old.md');
    bucket.seed(`ws/w1/brain/${there}`, 'old');
    expect(await store.file(there)).toMatchObject({ kind: 'text', content: 'old' });
    expect((await store.publish({ ...one(there, 'new'), base: { [there]: etag(there) } })).changed).toBe(1);
    clock += 1000;
    const { id } = await store.deleteFiles({ files: [{ path: there, version: etag(there)! }], author: 'o' });
    expect(etag(there)).toBeNull();
    expect(await store.undoDelete(id!, 'o')).toMatchObject({ added: 1 });
    expect(bucket.text(`ws/w1/brain/${there}`)).toBe('new');
    const zip = await readZip(await bytesOf((await store.exportZip()).body), { ...ZIP_LIMITS, depth: 1024, caseMatters: true });
    expect(zip.map(({ path }) => path)).toContain(there);
  });

  it('takes a file into a brain of 5,000 files that are each hundreds of folders deep', async () => {
    for (let i = 0; i < 4990; i += 1) bucket.seed(`ws/w1/brain/f${i}/${'a/'.repeat(380)}x.md`, 'x');
    const list = [{ path: 'knowledge/more.md', size: 1, sha256: '0'.repeat(64) }];
    expect(await store.checkImport(list)).toMatchObject({ added: ['knowledge/more.md'] });
    expect((await refusal(store.checkImport([{ ...list[0]!, path: 'f7/a/a' }]))).message).toMatch(/^f7\/a\/a is a folder here/);
    expect((await store.publish(one('knowledge/more.md'))).added).toBe(1);
    expect((await refusal(store.publish(one('f7/a/a')))).message).toBe('f7/a/a would be a file and a folder of the brain');
  });

  it('refuses a change of more than 1,000 files, and a brain of more than 5,000', async () => {
    const many = Array.from({ length: 1001 }, (_, i) => `knowledge/f${i}.md`);
    const big = {
      ...one('x.md'),
      writes: many.map((path) => ({ path, data: text('x') })),
      base: Object.fromEntries(many.map((path) => [path, null])),
    };
    expect((await refusal(store.publish(big))).status).toBe(413);
    for (let i = 0; i < 5000; i += 1) bucket.seed(`ws/w1/brain/fill/f${i}.md`, 'x');
    expect((await refusal(store.publish(one('knowledge/more.md')))).status).toBe(413);
  });

  it('deletes undo copies in parts of 1,000 keys', async () => {
    const paths = Array.from({ length: 1000 }, (_, i) => `knowledge/f${i}.md`);
    for (const path of paths) bucket.seed(`ws/w1/brain/${path}`, 'x');
    const first = {
      ...one('x.md'),
      writes: [],
      deletes: paths,
      base: Object.fromEntries(paths.map((path) => [path, etag(path)])),
    };
    expect((await store.publish(first)).removed).toBe(1000);
    expect((await store.publish(one('knowledge/after.md'))).added).toBe(1);
    expect([...bucket.objects.keys()].filter((key) => key.includes('brain-undo/') && key.includes('/files/'))).toEqual([]);
  });

  it('records who imported', async () => {
    const zip = await zipOf({ 'knowledge/offer.md': 'offer' });
    const { token } = await store.previewImport(zip);
    await store.importZip({ zip, mode: 'merge', token, author: 'ana@example.com' });
    expect((await store.history(1))[0]!.author).toBe('ana@example.com');
  });

  it('finds a file of the same size with other bytes changed, by its hash', async () => {
    await store.publish({
      writes: [{ path: 'knowledge/a.md', data: text('aaa') }],
      deletes: [],
      base: { 'knowledge/a.md': null },
      author: 'a@example.com',
      subject: 's',
      source: 'chat',
    });
    expect((await store.list()).get('knowledge/a.md')!.sha256).toMatch(/^[0-9a-f]{64}$/);
    const preview = await store.previewImport(await zipOf({ 'knowledge/a.md': 'bbb' }));
    expect(preview.changed).toEqual(['knowledge/a.md']);
  });

  it('takes back its own export of more than 1,000 files, by hash, and refuses a zip that changes more than 1,000', async () => {
    const paths = Array.from({ length: 1200 }, (_, i) => `knowledge/f${i}.md`);
    const first = {
      writes: paths.map((path) => ({ path, data: text(`x${path}`) })),
      deletes: [],
      base: Object.fromEntries(paths.map((path) => [path, null])),
      author: 'a@example.com',
      subject: 's',
      source: 'chat' as const,
    };
    await store.publish({
      ...first,
      writes: first.writes.slice(0, 1000),
      base: Object.fromEntries(paths.slice(0, 1000).map((p) => [p, null])),
    });
    await store.publish({ ...first, writes: first.writes.slice(1000), base: Object.fromEntries(paths.slice(1000).map((p) => [p, null])) });
    const exported = new Uint8Array(await new Response((await store.exportZip()).body).arrayBuffer());
    const reads = () => bucket.touched.filter((key) => key.startsWith('ws/w1/brain/knowledge/f')).length;
    const before = reads();
    const preview = await store.previewImport(exported);
    // CLAUDE.md takes this workspace's id on its workspace line, as an import does.
    expect(preview).toMatchObject({ added: [], changed: ['CLAUDE.md'], unchanged: 1202 });
    // No file was read back to compare it: the hash the store wrote says it.
    expect(reads()).toBe(before);
    const fresh = new R2BrainStore({ bucket: new FakeR2(), workspaceId: 'w3' });
    expect((await refusal(fresh.previewImport(exported))).status).toBe(413);
  });

  it('takes a smaller zip than self-hosted', async () => {
    expect(store.maxZipBytes).toBe(26 * 1024 * 1024);
  });

  it('shows no diff for a big file', () => {
    const big = text('line\n'.repeat(300_000));
    const [file] = stagedFiles(new Map([['big.md', { data: big, etag: 'e1' }]]), new Map([['big.md', text('small\n')]]));
    expect(file).toMatchObject({ status: 'modified', diff: 'File big.md modified: too big to show a diff' });
  });

  it('shows no diff for a file of very many lines, on each side, and publishes it as it is', () => {
    const long = (lines: number) => text('\n'.repeat(lines - 1) + 'end\n');
    const staged = (before: Uint8Array | null, after: Uint8Array | null) => {
      const base = new Map(before ? [['long.md', { data: before, etag: 'e1' }]] : []);
      const working = new Map(after ? [['long.md', after]] : []);
      const files = stagedFiles(base, working);
      return { file: files[0]!, change: changeOf(base, working, files, { author: 'a@acme.example.com', subject: 's', source: 'chat' }) };
    };
    const small = text('small\n');
    const most = staged(small, long(20_000)).file;
    expect(most).toMatchObject({ additions: 20_000, deletions: 1 });
    expect(most.diff).toMatch(/^--- a\/long\.md/);
    const over = long(20_001);
    const noDiff = (status: string) => ({ status, additions: 0, deletions: 0, diff: `File long.md ${status}: too big to show a diff` });
    expect(staged(small, over).file).toMatchObject(noDiff('modified'));
    expect(staged(over, small).file).toMatchObject(noDiff('modified'));
    expect(staged(over, null).file).toMatchObject(noDiff('deleted'));
    const added = staged(null, over);
    expect(added.file).toMatchObject(noDiff('added'));
    expect(added.change.writes).toEqual([{ path: 'long.md', data: over }]);
  });

  it('numbers the hunks of a long file', () => {
    const before = Array.from({ length: 40 }, (_, i) => `l${i}`).join('\n') + '\n';
    const after = before.replace('l5\n', 'five\n').replace('l30\n', 'thirty\n');
    const [file] = stagedFiles(new Map([['a.md', { data: text(before), etag: 'e' }]]), new Map([['a.md', text(after)]]));
    expect(file!.diff.split('\n').filter((line) => line.startsWith('@@'))).toEqual(['@@ -3,7 +3,7 @@', '@@ -28,7 +28,7 @@']);
  });
});

describe('the storage of a brain', () => {
  const MB = 1024 * 1024;
  const capped = (bytes: number, maxFile = 25 * MB) =>
    new R2BrainStore({
      bucket,
      workspaceId: 'w1',
      now: () => new Date((clock += 1000)),
      caps: { maxBytes: () => bytes, maxFileBytes: () => maxFile },
    });
  const seedBig = (path: string, mb: number) => bucket.seed(`ws/w1/brain/${path}`, 'x'.repeat(mb * MB));
  const seen = async (of: R2BrainStore, paths: string[]) =>
    (await of.storage()).largest.filter(({ path }) => paths.includes(path)).map(({ path, version }) => ({ path, version }));

  it('says the largest files first, with no maximum, but for the one every chat loads', async () => {
    seedBig('assets/video.mp4', 2);
    const storage = await capped(10 * MB).storage();
    expect(storage).toEqual({ largest: expect.any(Array), undo: null, importing: [] });
    expect(storage.largest.map(({ path }) => path)).toEqual(['assets/video.mp4', 'knowledge/icp.md', 'assets/logo.png']);
  });

  it('deletes the files at the versions seen, also from a brain over its limit, and takes it back', async () => {
    seedBig('assets/a.mp4', 3);
    seedBig('assets/b.mp4', 2);
    const small = capped(MB, MB);
    const before = otherKeys();
    const { id, removed } = await small.deleteFiles({
      files: await seen(small, ['assets/a.mp4', 'assets/logo.png']),
      author: 'o@example.com',
    });
    expect(removed).toBe(2);
    expect([...(await small.list()).keys()].sort()).toEqual(['CLAUDE.md', 'assets/b.mp4', 'knowledge/icp.md']);
    expect((await small.history(1))[0]).toMatchObject({ source: 'delete', author: 'o@example.com', subject: 'brain: 2 files deleted' });
    expect((await small.storage()).undo).toEqual({ id, files: 2 });
    // The undo puts back what was there, over the limit too.
    expect((await refusal(small.undoImport(id!))).status).toBe(409);
    expect(await small.undoDelete(id!, 'o@example.com')).toMatchObject({ added: 2 });
    expect(bucket.objects.get('ws/w1/brain/assets/a.mp4')!.data).toHaveLength(3 * MB);
    expect((await small.storage()).undo).toBeNull();
    expect((await refusal(small.undoDelete(id!, 'o@example.com'))).message).toMatch(/Only the last change of the brain can be undone/);
    expect(otherKeys()).toEqual(before);
  });

  it('deletes nothing when one of the files changed or went away, nor the file every chat loads, nor outside the brain', async () => {
    const files = await seen(store, ['assets/logo.png', 'knowledge/icp.md']);
    bucket.seed('ws/w1/brain/knowledge/icp.md', 'someone else wrote this');
    const changed = await refusal(store.deleteFiles({ files, author: 'o' }));
    expect(changed.status).toBe(409);
    expect(changed.message).toBe('knowledge/icp.md changed or went away after you looked. Nothing was deleted. Look at the list again');
    bucket.objects.delete('ws/w1/brain/knowledge/icp.md');
    expect((await refusal(store.deleteFiles({ files, author: 'o' }))).status).toBe(409);
    expect(etag('assets/logo.png')).not.toBeNull();
    const master = [{ path: 'CLAUDE.md', version: etag('CLAUDE.md')! }];
    expect((await refusal(store.deleteFiles({ files: master, author: 'o' }))).status).toBe(400);
    const outside = [{ path: '../../w2/brain/knowledge/secret.md', version: 'e4' }];
    expect((await refusal(store.deleteFiles({ files: outside, author: 'o' }))).status).toBe(400);
    expect(bucket.text('ws/w2/brain/knowledge/secret.md')).toBe('theirs');
  });

  it('cannot take a delete back once the brain changed', async () => {
    const { id } = await store.deleteFiles({ files: await seen(store, ['assets/logo.png']), author: 'o' });
    clock += 1000;
    await store.publish({
      writes: [{ path: 'knowledge/new.md', data: text('n') }],
      deletes: [],
      base: { 'knowledge/new.md': null },
      author: 'o',
      subject: 's',
      source: 'chat',
    });
    expect((await store.storage()).undo).toBeNull();
    expect((await refusal(store.undoDelete(id!, 'o'))).status).toBe(409);
  });

  /** R2 stops at the second file of a delete; with `back`, it takes the first one back. */
  const failAtSecond = (back: boolean) => {
    let gone = 0;
    bucket.beforeDelete = (key) => {
      if (key.startsWith('ws/w1/brain/') && (gone += 1) === 2) throw new Error('R2 is away');
    };
    bucket.beforePut = (key) => {
      if (!back && key.startsWith('ws/w1/brain/')) throw new Error('R2 is away');
    };
  };
  const both = ['assets/logo.png', 'knowledge/icp.md'];

  it('puts everything back when a delete fails halfway, or when its history cannot be written', async () => {
    failAtSecond(true);
    await expect(store.deleteFiles({ files: await seen(store, both), author: 'o' })).rejects.toThrow('R2 is away');
    expect([...(await store.list()).keys()].sort()).toEqual(['CLAUDE.md', ...both]);
    expect(await store.history()).toEqual([]);
    bucket.beforeDelete = null;
    bucket.beforePut = (key) => {
      if (key.startsWith('ws/w1/brain-history/')) throw new Error('R2 is away');
    };
    await expect(store.deleteFiles({ files: await seen(store, both), author: 'o' })).rejects.toThrow('R2 is away');
    expect([...(await store.list()).keys()].sort()).toEqual(['CLAUDE.md', ...both]);
    expect([...bucket.objects.keys()].filter((key) => key.startsWith('ws/w1/brain-'))).toEqual([]);
  });

  it('keeps the only copy of a file that it could not put back, and its undo', async () => {
    failAtSecond(false);
    const failed = await refusal(store.deleteFiles({ files: await seen(store, both), author: 'o' }));
    expect(failed.status).toBe(503);
    expect(failed.message).toMatch(/not every file is back\. Press Undo/);
    bucket.beforeDelete = null;
    bucket.beforePut = null;
    const { undo } = await store.storage();
    expect(await store.undoDelete(undo!.id, 'o')).toMatchObject({ added: 1 });
    expect(bucket.text('ws/w1/brain/assets/logo.png')).toBe('\u0000PNG');
    expect(bucket.text('ws/w1/brain/knowledge/icp.md')).toBe('one\ntwo\nthree\n');
  });

  it('has an undo for a delete whose Worker was stopped halfway', async () => {
    const files = await seen(store, both);
    const stopped = new Promise<void>((resolve) => {
      let gone = 0;
      bucket.beforeDelete = (key) => {
        if (!key.startsWith('ws/w1/brain/') || (gone += 1) < 2) return;
        resolve();
        return new Promise<void>(() => {});
      };
    });
    void store.deleteFiles({ files, author: 'o' });
    await stopped;
    bucket.beforeDelete = null;
    expect(etag('assets/logo.png')).toBeNull();
    clock += 11 * 60 * 1000;
    const { undo } = await store.storage();
    expect(await store.undoDelete(undo!.id, 'o')).toMatchObject({ added: 1 });
    expect([...(await store.list()).keys()].sort()).toEqual(['CLAUDE.md', ...both]);
  });

  const change = (paths: string[], deletes: string[] = []) => ({
    writes: paths.map((path) => ({ path, data: text('new') })),
    deletes,
    base: Object.fromEntries([...paths, ...deletes].map((path) => [path, etag(path)])),
    author: 'o',
    subject: 's',
    source: 'chat' as const,
  });
  const copiesOf = (path: string) =>
    [...bucket.objects.keys()]
      .filter((key) => key.startsWith('ws/w1/brain-undo/') && key.endsWith(`/files/${path}`))
      .map((key) => bucket.text(key));

  it('puts a file back when R2 wrote it but answered with an error', async () => {
    for (const path of ['assets/logo.png', 'knowledge/new.md']) {
      const before = bucket.text(`ws/w1/brain/${path}`);
      let failed = false;
      bucket.afterPut = (key) => {
        if (failed || key !== `ws/w1/brain/${path}`) return;
        failed = true;
        throw new Error('R2 is away');
      };
      await expect(store.publish(change([path]))).rejects.toThrow('R2 is away');
      expect(failed).toBe(true);
      expect(bucket.text(`ws/w1/brain/${path}`)).toBe(before);
    }
  });

  it('keeps the copies also when the history was the last thing to fail, and the owner delete too', async () => {
    let written = 0;
    bucket.beforePut = (key) => {
      if (key.endsWith('/manifest.json') || (written === 1 && key === 'ws/w1/brain/assets/logo.png')) throw new Error('R2 is away');
      if (key === 'ws/w1/brain/assets/logo.png') written += 1;
    };
    expect((await refusal(store.publish(change(['assets/logo.png'])))).status).toBe(503);
    expect(await store.history()).toEqual([]);
    bucket.beforePut = null;
    await store.publish(change(['knowledge/next.md']));
    expect(copiesOf('assets/logo.png')).toEqual(['\u0000PNG']);

    bucket.seed('ws/w1/brain/assets/two.png', 'two');
    failAtSecond(false);
    expect(
      (await refusal(store.deleteFiles({ files: await seen(store, ['assets/two.png', 'knowledge/icp.md']), author: 'o' }))).status,
    ).toBe(503);
    bucket.beforeDelete = null;
    bucket.beforePut = null;
    clock += 1000;
    await store.publish(change(['knowledge/later.md']));
    expect(copiesOf('assets/two.png')).toEqual(['two']);
  });

  it("a chat's change that only removes files is not in the history when it stops halfway, and says no Undo", async () => {
    const removal = change([], both);
    failAtSecond(false);
    const failed = await refusal(store.publish(removal));
    expect(failed.status).toBe(503);
    expect(failed.message).not.toMatch(/Undo/);
    expect(await store.history()).toEqual([]);
    expect(copiesOf('assets/logo.png')).toEqual(['\u0000PNG']);
  });

  it('has nothing to put back when the delete stopped before its first file', async () => {
    const files = await seen(store, both);
    const stopped = new Promise<void>((resolve) => {
      bucket.beforeDelete = (key) => {
        if (!key.startsWith('ws/w1/brain/')) return;
        resolve();
        return new Promise<void>(() => {});
      };
    });
    void store.deleteFiles({ files, author: 'o' });
    await stopped;
    bucket.beforeDelete = null;
    clock += 11 * 60 * 1000;
    const { undo } = await store.storage();
    expect(await store.undoDelete(undo!.id, 'o')).toEqual({ id: null, added: 0, changed: 0, removed: 0 });
    expect((await store.storage()).undo).toBeNull();
    expect([...(await store.list()).keys()].sort()).toEqual(['CLAUDE.md', ...both]);
  });

  it('stops before another change can take the lock over, and a lock that cannot be removed is no error', async () => {
    let puts = 0;
    bucket.beforePut = (key) => {
      if (key.startsWith('ws/w1/brain/') && (puts += 1) === 1) clock += 9 * 60 * 1000;
    };
    expect((await refusal(store.publish(change(both)))).message).toMatch(/took too long\. Nothing was changed/);
    expect(bucket.text('ws/w1/brain/assets/logo.png')).toBe('\u0000PNG');
    bucket.beforePut = null;
    bucket.beforeDelete = (key) => {
      if (key === 'ws/w1/brain-lock') throw new Error('R2 is away');
    };
    expect(await store.publish(change(both))).toMatchObject({ changed: 2 });
  });

  it('keeps the copies of a publish that could not put every file back, also after the next publish', async () => {
    let puts = 0;
    bucket.beforePut = (key) => {
      if (key.startsWith('ws/w1/brain/') && (puts += 1) > 1) throw new Error('R2 is away');
    };
    expect((await refusal(store.publish(change(both)))).status).toBe(503);
    bucket.beforePut = null;
    await store.publish(change(['knowledge/next.md']));
    expect(copiesOf('assets/logo.png')).toEqual(['\u0000PNG']);
  });

  it('says with no number that there is no room: for a publish, and in the preview of an import before anything is chosen', async () => {
    seedBig('assets/a.mp4', 2);
    const small = capped(3 * MB);
    const big = { path: 'assets/new.bin', data: new Uint8Array(1.5 * MB) };
    const refused = await refusal(
      small.publish({ writes: [big], deletes: [], base: { [big.path]: null }, author: 'o', subject: 's', source: 'chat' }),
    );
    expect(refused.status).toBe(413);
    const room =
      'Our team was told. Delete files on the Brain page, under Largest files, or ask the owner of the workspace to do it. Then try again';
    expect(refused.message).toBe(`The brain has no room for this change. ${room}`);
    const { mergeConflict } = await small.previewImport(await zipOf({ 'assets/new.bin': 'y'.repeat(1.5 * MB) }));
    expect(mergeConflict).toBe(`The brain has no room to merge this zip. ${room}. Only Replace can take this zip now`);
    const alone = await refusal(small.previewImport(await zipOf({ 'assets/new.bin': 'y'.repeat(4 * MB) })));
    expect(alone.message).toBe('The brain has no room for this zip. Our team was told');
  });

  it('tells what the brain holds after each change, and what a change without room would have made of it', async () => {
    seedBig('assets/a.mp4', 2);
    const seen: [string, StorageUse][] = [];
    const caps: StorageCaps = {
      maxBytes: () => 3 * MB,
      maxFileBytes: () => 3 * MB,
      seen: async (workspaceId, use) => void seen.push([workspaceId, use]),
    };
    const watched = new R2BrainStore({ bucket, workspaceId: 'w1', caps });
    const add = (path: string, size: number) =>
      watched.publish({
        writes: [{ path, data: new Uint8Array(size) }],
        deletes: [],
        base: { [path]: null },
        author: 'o',
        subject: 's',
        source: 'chat',
      });
    const before = [...bucket.objects.keys()].filter((key) => key.startsWith('ws/w1/brain/')).length;
    await add('assets/small.bin', 1000);
    expect(seen).toHaveLength(1);
    expect(seen[0]![0]).toBe('w1');
    expect(seen[0]![1]).toMatchObject({ used: { files: before + 1 }, max: { bytes: 3 * MB } });
    expect(seen[0]![1].used.bytes).toBeLessThan(3 * MB);
    await refusal(add('assets/new.bin', 1.5 * MB));
    expect(seen).toHaveLength(2);
    expect(seen[1]![1].used.bytes).toBeGreaterThan(3 * MB);
    expect(seen.map(([, { refused }]) => refused)).toEqual([undefined, true]);
    await refusal(watched.previewImport(await zipOf({ 'assets/new.bin': 'y'.repeat(4 * MB) })));
    expect(seen).toHaveLength(3);
    expect(seen[2]![1].refused).toBe(true);
  });
});

describe('the workspace exit', () => {
  it('a change that is under way when its workspace is deleted leaves no file behind', async () => {
    let deleted = false;
    const late = new R2BrainStore({
      bucket,
      workspaceId: 'w1',
      caps: { maxBytes: () => 1e9, maxFileBytes: () => 1e6, deleted: async () => deleted },
    });
    const change = (path: string) => ({
      writes: [{ path, data: text('new') }],
      deletes: [],
      base: { [path]: null },
      author: 'a',
      subject: 's',
      source: 'import' as const,
    });
    await late.publish(change('knowledge/first.md'));
    expect(etag('knowledge/first.md')).not.toBeNull();
    // The delete marks the workspace and removes its files while the next change still writes.
    const put = bucket.put.bind(bucket);
    bucket.put = async (key, value, options) => {
      if (key.endsWith('second.md')) {
        deleted = true;
        await workspaceBrainStoreOn(bucket).deleteAll('w1');
      }
      return put(key, value, options);
    };
    expect((await refusal(late.publish(change('knowledge/second.md')))).status).toBe(403);
    expect([...bucket.objects.keys()].filter((key) => key.startsWith('ws/w1/'))).toEqual([]);
    expect(otherKeys()).toEqual(['ws/w10/brain/x.md', 'ws/w2/brain/knowledge/secret.md']);
  });

  it("exports a workspace's brain and deletes all of its objects, and only its own", async () => {
    const exit = workspaceBrainStoreOn(bucket);
    const brain = await exit.exportFiles('w1');
    const zip = await bytesOf(zipStream(brain!.files));
    expect((await readZip(zip)).map((file) => file.path)).toEqual(['CLAUDE.md', 'assets/logo.png', 'knowledge/icp.md']);
    expect(await exit.exportFiles('empty')).toBeNull();
    expect(await exit.hasFiles('w1')).toBe(true);
    expect(await exit.hasFiles('empty')).toBe(false);
    await expect(exit.hasFiles('../w2')).rejects.toThrow(BrainPathError);
    for (let i = 0; i < 1500; i += 1) bucket.seed(`ws/w1/sessions/s${i}.json`, '{}');
    // The saved sessions of the chats, one copy each.
    bucket.seed('ws/w1/chat-homes/0f6a2c1e-77b1-4c1a-9d3e-aa11bb22cc33.tar.zst', 'x');
    await exit.deleteAll('w1');
    expect([...bucket.objects.keys()].filter((key) => key.startsWith('ws/w1/'))).toEqual([]);
    expect(await exit.hasFiles('w1')).toBe(false);
    expect(bucket.text('ws/w10/brain/x.md')).toBe('w10');
    expect(bucket.text('ws/w2/brain/knowledge/secret.md')).toBe('theirs');
    await exit.deleteAll('w1');
    await expect(exit.deleteAll('../w2')).rejects.toThrow(BrainPathError);
  });

  it('stops a delete that takes nothing away', async () => {
    const stuck = Object.assign(Object.create(bucket) as FakeR2, { delete: async () => {} });
    await expect(workspaceBrainStoreOn(stuck).deleteAll('w1')).rejects.toThrow('did not go');
  });
});
