import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { R2BrainStore } from '@madison/core/madison/brain/store/r2';
import { setCloudBrainStore } from '@madison/core/madison/brain/store';
import { seenHash } from '@madison/core/madison/brain/store/import-parts';
import { writeZip } from '@madison/core/madison/brain/store/zip';
import { readZip } from '@madison/core/madison/brain/store/__tests__/read-zip';
import { FakeR2 } from '@madison/core/madison/brain/store/__tests__/fake-r2';

const h = vi.hoisted(() => ({ requireStaffApi: vi.fn(), ownsWorkspace: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@/libs/auth/workspace-owner', () => ({ ownsWorkspace: h.ownsWorkspace }));
// With MADISON_MODE=cloud the route wrapper opens the workspace in the database; here it only runs the route.
vi.mock('@madison/core/madison/workspaces', () => ({ withMadisonRequest: (_id: string, run: () => Promise<unknown>) => run() }));

import { GET as readFile } from '../brain/file/route';
import { GET as readTree } from '../brain/files/route';
import { GET as readText } from '../brain/text/route';
import { GET as exportZip } from '../brain/export/route';
import { POST as importZip } from '../brain/import/route';
import { GET as readMapRoute } from '../brain/route';
import { GET as readAsset } from '../brain/asset/route';
import { GET as readStorage, POST as changeStorage } from '../brain/storage/route';

const SITE = 'https://cloud.madison.test';
const readMap = (query = '') => readMapRoute(new Request(`${SITE}/api/brain${query}`));
let bucket: FakeR2;

async function zipOf(files: Record<string, string>): Promise<Uint8Array<ArrayBuffer>> {
  const parts: Uint8Array[] = [];
  for await (const part of writeZip(Object.entries(files).map(([path, data]) => ({ path, data: new TextEncoder().encode(data) }))))
    parts.push(part);
  return new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
}

const post = (query: string, body: BodyInit | null, origin: string | null = SITE) =>
  importZip(
    new Request(`${SITE}/api/brain/import?${query}`, {
      method: 'POST',
      // As a browser sends it.
      headers: {
        host: 'cloud.madison.test',
        ...(origin ? { origin } : {}),
        ...(body instanceof Uint8Array ? { 'content-length': String(body.length) } : {}),
      },
      body,
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  // The cloud logs in with Google: no local login, so the self-hosted set-up checks would refuse.
  vi.stubEnv('MADISON_AUTH', 'zernio');
  h.requireStaffApi.mockResolvedValue({ userId: 'u1' });
  bucket = new FakeR2();
  bucket.seed('ws/w1/brain/knowledge/icp.md', '# ICP');
  bucket.seed('ws/w2/brain/knowledge/theirs.md', 'theirs');
  // As the cloud's entry point does: the workspace comes from the session, here a fixed one.
  setCloudBrainStore(async () => new R2BrainStore({ bucket, workspaceId: 'w1' }));
});
afterEach(() => {
  setCloudBrainStore(null);
  vi.unstubAllEnvs();
});

describe('the brain routes in the cloud', () => {
  it("lists and reads only the workspace's files", async () => {
    const tree = await (await readTree()).json();
    expect(JSON.stringify(tree)).toContain('knowledge/icp.md');
    expect(JSON.stringify(tree)).not.toContain('theirs');
    const file = await (await readFile(new Request(`${SITE}/api/brain/file?path=knowledge/icp.md`))).json();
    expect(file).toMatchObject({ kind: 'text', content: '# ICP' });
    const out = await readFile(new Request(`${SITE}/api/brain/file?path=${encodeURIComponent('../w2/brain/knowledge/theirs.md')}`));
    expect(out.status).toBe(400);
  });

  it('exports and imports for a logged-in member, from a page of the app only', async () => {
    const exported = await exportZip(new Request(`${SITE}/api/brain/export`));
    expect(exported.status).toBe(200);
    expect(exported.headers.get('Content-Disposition')).toBe('attachment; filename="w1-brain.zip"');
    await exported.body?.cancel();
    expect((await exportZip(new Request(`${SITE}/api/brain/export?check=1`))).status).toBe(204);

    const zip = await zipOf({ 'knowledge/offer.md': 'offer' });
    expect((await post('mode=preview', zip, null)).status).toBe(403);
    const { preview } = await (await post('mode=preview', zip)).json();
    expect(preview).toMatchObject({ added: ['knowledge/offer.md'], removed: ['knowledge/icp.md'] });
    const { result } = await (await post(`mode=merge&token=${preview.token}`, zip)).json();
    expect(result).toMatchObject({ added: 1, changed: 0, removed: 0, settingsChanged: false });
    expect(bucket.text('ws/w1/brain/knowledge/offer.md')).toBe('offer');
    expect((await post(`mode=undo&commit=${result.commit}`, null)).status).toBe(200);
    expect(bucket.objects.has('ws/w1/brain/knowledge/offer.md')).toBe(false);
    expect(bucket.text('ws/w2/brain/knowledge/theirs.md')).toBe('theirs');
  });

  it('takes the zip of an import through the bucket, and leaves nothing of it there', async () => {
    const zip = await zipOf({ 'knowledge/new.md': 'new' });
    const seen: string[] = [];
    bucket.beforePut = (key) => void seen.push(key.split('/')[2]!);
    const { preview } = await (await post('mode=preview', zip)).json();
    expect(seen).toEqual(['brain-upload']);
    expect((await post(`mode=merge&token=${preview.token}`, zip)).status).toBe(200);
    expect(bucket.text('ws/w1/brain/knowledge/new.md')).toBe('new');
    expect([...bucket.objects.keys()].filter((key) => key.includes('brain-upload'))).toEqual([]);
    // A request that does not say how long it is.
    seen.length = 0;
    const open = new Request(`${SITE}/api/brain/import?mode=preview`, {
      method: 'POST',
      headers: { host: 'cloud.madison.test', origin: SITE },
      body: new Blob([zip]).stream(),
      duplex: 'half',
    } as RequestInit);
    const refused = await importZip(open);
    expect([refused.status, await refused.text()]).toEqual([400, expect.stringContaining('does not say how long the zip is')]);
    expect((await post('mode=preview', new Uint8Array(27 * 1024 * 1024))).status).toBe(400);
    expect(seen).toEqual([]);
  });

  it('lets only an owner import with Replace, which removes files, and the preview says so', async () => {
    const zip = await zipOf({ 'knowledge/offer.md': 'offer' });
    h.ownsWorkspace.mockResolvedValue(false);
    const { preview, mayReplace } = await (await post('mode=preview', zip)).json();
    expect(mayReplace).toBe(false);
    expect((await post(`mode=replace&token=${preview.token}`, zip)).status).toBe(403);
    expect(bucket.text('ws/w1/brain/knowledge/icp.md')).toBe('# ICP');
    h.ownsWorkspace.mockResolvedValue(true);
    expect((await (await post('mode=preview', zip)).json()).mayReplace).toBe(true);
    expect((await (await post(`mode=replace&token=${preview.token}`, zip)).json()).result).toMatchObject({ added: 1, removed: 1 });
    expect(bucket.objects.has('ws/w1/brain/knowledge/icp.md')).toBe(false);
  });

  it("draws the map from the workspace's files, with its links", async () => {
    bucket.seed('ws/w1/brain/CLAUDE.md', '# Madison\n\n## The company\n\nAcme.\n\n@knowledge/icp.md\n');
    bucket.seed(
      'ws/w1/brain/knowledge/products/widget.md',
      '---\ntitle: Widget\ndescription: Our widget.\n---\nSee knowledge/icp.md and knowledge/gone.md.',
    );
    bucket.seed('ws/w1/brain/assets/logo.png', 'png');
    const response = await readMap();
    expect(response.status).toBe(200);
    const map = await response.json();
    const ids = map.nodes.map((node: { id: string }) => node.id);
    expect(ids).toEqual(['CLAUDE.md', 'knowledge/icp.md', 'knowledge/products/widget.md', 'assets/logo.png']);
    expect(map.nodes.find((node: { id: string }) => node.id === 'knowledge/icp.md')).toMatchObject({ kind: 'core', group: 'Core' });
    expect(map.nodes.find((node: { id: string }) => node.id === 'knowledge/products/widget.md')).toMatchObject({
      kind: 'product',
      title: 'Widget',
      ref: 'products/widget',
    });
    expect(map.edges).toEqual([
      { from: 'CLAUDE.md', to: 'knowledge/icp.md', kind: 'imports', broken: false },
      { from: 'knowledge/products/widget.md', to: 'knowledge/icp.md', kind: 'mentions', broken: false },
      { from: 'knowledge/products/widget.md', to: 'knowledge/gone.md', kind: 'mentions', broken: true },
    ]);
    expect(map).toMatchObject({ head: null, starter: false });
    expect(JSON.stringify(map)).not.toContain('theirs');
  });

  it("shows Madison's own files on the Brain page's map only: not in the store, the files, the export or the storage", async () => {
    type Node = { id: string; own?: boolean };
    const before = [...bucket.objects.keys()];
    const map: { nodes: Node[]; starter: boolean } = await (await readMap('?own=1')).json();
    expect(map.nodes.find(({ id }) => id === 'skills/ad-copy/SKILL.md')).toMatchObject({ kind: 'skill', own: true });
    expect(map.nodes.find(({ id }) => id === 'knowledge/icp.md')?.own).toBeUndefined();
    expect(map.starter).toBe(true);
    // The set-up reads the map without them.
    const plain: { nodes: Node[] } = await (await readMap()).json();
    expect(plain.nodes.map(({ id }) => id)).toEqual(['knowledge/icp.md']);

    expect(JSON.stringify(await (await readTree()).json())).not.toContain('ad-copy');
    const exported = await readZip(new Uint8Array(await (await exportZip(new Request(`${SITE}/api/brain/export`))).arrayBuffer()));
    expect(exported.map(({ path }) => path)).toEqual(['knowledge/icp.md']);
    h.ownsWorkspace.mockResolvedValue(true);
    const { largest } = await (await readStorage()).json();
    expect(largest).toEqual([{ path: 'knowledge/icp.md', size: 5, version: expect.any(String) }]);
    const deleted = await changeStorage(
      new Request(`${SITE}/api/brain/storage`, {
        method: 'POST',
        headers: { host: 'cloud.madison.test', origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({ files: [{ path: 'skills/ad-copy/SKILL.md', version: 'e1' }] }),
      }),
    );
    expect(deleted.status).toBe(409);
    expect([...bucket.objects.keys()]).toEqual(before);
  });

  it("reads the text of a file on the map: the company's, else Madison's own of that name, and nothing else", async () => {
    bucket.seed('ws/w1/brain/knowledge/guidelines.md', 'Our guidelines');
    const text = (path: string) => readText(new Request(`${SITE}/api/brain/text?path=${encodeURIComponent(path)}`));
    expect(await (await text('knowledge/icp.md')).json()).toMatchObject({ kind: 'text', content: '# ICP' });
    expect((await (await text('knowledge/guidelines.md')).json()).content).toBe('Our guidelines');
    const own = await text('skills/ad-copy/SKILL.md');
    expect(own.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await own.json()).toMatchObject({ kind: 'text', markdown: true, content: expect.stringContaining('ad-copy') });
    for (const path of ['knowledge/theirs.md', 'constructor', '__proto__', 'defaults/CLAUDE.md'])
      expect((await text(path)).status).toBe(404);
    for (const path of [
      '',
      '../w2/brain/knowledge/theirs.md',
      'knowledge/../CLAUDE.md',
      '/etc/passwd',
      'skills/ad-copy/../ad-copy/SKILL.md',
      'skills//ad-copy/SKILL.md',
      '.claude/settings.json',
    ])
      expect((await text(path)).status, path).toBe(400);
  });

  it("serves an asset of the workspace's brain, and nothing outside assets/", async () => {
    bucket.seed('ws/w1/brain/assets/logo.png', 'png-bytes');
    bucket.seed('ws/w2/brain/assets/theirs.png', 'theirs');
    const asset = (path: string) => readAsset(new Request(`${SITE}/api/brain/asset?path=${encodeURIComponent(path)}`));
    const found = await asset('assets/logo.png');
    expect(found.status).toBe(200);
    expect(found.headers.get('Content-Type')).toBe('image/png');
    expect(await found.text()).toBe('png-bytes');
    expect((await asset('assets/theirs.png')).status).toBe(404);
    expect((await asset('assets/../../w2/brain/assets/theirs.png')).status).toBe(400);
    expect((await asset('knowledge/icp.md')).status).toBe(400);
  });

  it('refuses an asset over 10 MB without reading its bytes, and the cloud sends no shared copy', async () => {
    bucket.seed('ws/w1/brain/assets/logo.png', 'png-bytes');
    const arrayBuffer = vi.fn();
    const big = {
      key: 'ws/w1/brain/assets/big.png',
      size: 10 * 1024 * 1024 + 1,
      etag: 'e',
      uploaded: new Date(),
      body: new Blob([]).stream(),
      arrayBuffer,
    };
    vi.spyOn(bucket, 'get').mockResolvedValueOnce(big);
    const asset = (path: string) => readAsset(new Request(`${SITE}/api/brain/asset?path=${encodeURIComponent(path)}`));
    expect((await asset('assets/big.png')).status).toBe(400);
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect((await asset('assets/logo.png')).headers.get('Cache-Control')).not.toContain('no-store');
    vi.stubEnv('MADISON_MODE', 'cloud');
    expect((await asset('assets/logo.png')).headers.get('Cache-Control')).toBe('private, no-store');
  });

  describe('an import in parts', () => {
    const json = (query: string, body: unknown, origin?: string | null) =>
      post(query, new TextEncoder().encode(JSON.stringify(body)), ...(origin === undefined ? [] : ([origin] as const)));

    it('checks the list, takes a part over what the person saw, and ends', async () => {
      const file = { path: 'knowledge/new.md', size: 3, sha256: '0'.repeat(64) };
      const { check } = await (await json('mode=check', { files: [file] })).json();
      expect(check).toMatchObject({ added: ['knowledge/new.md'], changed: [], versions: {} });
      const id = 'b'.repeat(64);
      const zip = await zipOf({ 'knowledge/new.md': 'new' });
      const seen = await seenHash(['knowledge/new.md'], {});
      const { result } = await (await post(`mode=part&id=${id}&done=1&total=2&seen=${seen}`, zip)).json();
      expect(result).toMatchObject({ added: 1 });
      expect(bucket.text('ws/w1/brain/knowledge/new.md')).toBe('new');
      expect((await (await readStorage()).json()).importing).toEqual([{ id, done: 1, total: 2, running: true }]);
      expect((await post(`mode=end&id=${id}`, null)).status).toBe(200);
      expect((await (await readStorage()).json()).importing).toEqual([]);
      expect((await post(`mode=part&id=${id}&done=2&total=2&seen=${seen}`, zip)).status).toBe(409);
    });

    it('refuses a bad list, a bad part and another site', async () => {
      for (const files of [[], [{ path: 'a.md', size: -1, sha256: '0'.repeat(64) }], [{ path: 'a.md', size: 1, sha256: 'x' }]])
        expect((await json('mode=check', { files })).status).toBe(400);
      const hash = '0'.repeat(64);
      for (const query of [
        `id=${hash}&done=1&total=1`,
        `id=../x&done=1&total=1&seen=${hash}`,
        `id=${hash}&done=0&total=1&seen=${hash}`,
        `id=${hash}&done=3&total=2&seen=${hash}`,
      ])
        expect((await post(`mode=part&${query}`, await zipOf({ 'a.md': 'a' }))).status).toBe(400);
      for (const mode of ['check', 'part', 'end']) expect((await json(`mode=${mode}`, {}, 'https://evil.example')).status).toBe(403);
    });
  });

  describe('storage', () => {
    const change = (body: unknown, origin: string | null = SITE) =>
      changeStorage(
        new Request(`${SITE}/api/brain/storage`, {
          method: 'POST',
          headers: { host: 'cloud.madison.test', ...(origin ? { origin } : {}) },
          body: JSON.stringify(body),
        }),
      );

    it('any member sees the largest files; only an owner deletes, from a page of the app, and can take it back', async () => {
      h.ownsWorkspace.mockResolvedValue(false);
      const storage = await (await readStorage()).json();
      // No maximum and no sum: a person never reads a cap of the workspace.
      expect(Object.keys(storage).sort()).toEqual(['importing', 'largest', 'owner', 'undo']);
      expect(storage).toMatchObject({ owner: false, undo: null });
      const files = storage.largest.map(({ path, version }: { path: string; version: string }) => ({ path, version }));
      expect(files).toEqual([{ path: 'knowledge/icp.md', version: 'e1' }]);
      expect((await change({ files })).status).toBe(403);
      h.ownsWorkspace.mockResolvedValue(true);
      expect((await change({ files }, null)).status).toBe(403);
      expect((await change({ files }, 'https://evil.example')).status).toBe(403);
      expect(bucket.text('ws/w1/brain/knowledge/icp.md')).toBe('# ICP');

      expect((await change({ files: [{ ...files[0], version: 'e0' }] })).status).toBe(409);
      const { result } = await (await change({ files })).json();
      expect(result).toMatchObject({ removed: 1 });
      expect(bucket.objects.has('ws/w1/brain/knowledge/icp.md')).toBe(false);
      // A member cannot take it back either, here or as an import.
      h.ownsWorkspace.mockResolvedValue(false);
      expect((await change({ undo: result.id })).status).toBe(403);
      expect((await post(`mode=undo&commit=${result.id}`, null)).status).toBe(409);
      h.ownsWorkspace.mockResolvedValue(true);
      expect((await change({ undo: result.id })).status).toBe(200);
      expect(bucket.text('ws/w1/brain/knowledge/icp.md')).toBe('# ICP');
      expect(bucket.text('ws/w2/brain/knowledge/theirs.md')).toBe('theirs');
    });

    it('refuses a body that is not a list of files with their versions, or an undo', async () => {
      h.ownsWorkspace.mockResolvedValue(true);
      for (const body of [{}, { files: [] }, { files: [{ path: 'knowledge/icp.md' }] }, { undo: 'x' }, { files: [], undo: 'a'.repeat(40) }])
        expect((await change(body)).status).toBe(400);
    });

    it('is not there on a self-hosted Madison, whose brain is a folder with no limit', async () => {
      setCloudBrainStore(null);
      h.ownsWorkspace.mockResolvedValue(true);
      expect((await readStorage()).status).toBe(404);
      expect((await change({ undo: 'a'.repeat(40) })).status).toBe(404);
    });
  });

  it('refuses a person who is not logged in', async () => {
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in' }));
    expect((await exportZip(new Request(`${SITE}/api/brain/export`))).status).toBe(401);
    expect((await post('mode=preview', await zipOf({ 'a.md': 'a' }))).status).toBe(401);
    expect((await readMap()).status).toBe(401);
    expect((await readStorage()).status).toBe(401);
    const headers = { host: 'cloud.madison.test', origin: SITE };
    expect((await changeStorage(new Request(`${SITE}/api/brain/storage`, { method: 'POST', headers, body: '{}' }))).status).toBe(401);
    expect((await readAsset(new Request(`${SITE}/api/brain/asset?path=assets/logo.png`))).status).toBe(401);
    expect(bucket.touched).toEqual([]);
  });
});
