import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_ASSET_BYTES } from '@madison/core/madison/brain/asset-files';
import { assetFolders, demoAssetFile, liveAssetFile, mapPreview, notServed } from './brain-assets';
import { buildBrainMap, MISSING } from './brain-graph';
import demoBrain from './demo-brain.json';
import { brainNode, NOW, TEST_BRAIN } from './test-brain';

const mapOf = (...ids: string[]) =>
  buildBrainMap({ brain: { ...TEST_BRAIN, edges: [], nodes: ids.map((id) => brainNode({ id, kind: 'asset' })) }, now: NOW });
const one = (id: string, bytes = 1200) => ({ ...mapOf(id).nodes[0], bytes });

describe('assetFolders', () => {
  it('groups the assets by folder, in order, without other files or missing ones', () => {
    const map = buildBrainMap({ brain: TEST_BRAIN, now: NOW });
    expect(assetFolders({ map, term: '' }).map(({ folder, nodes }) => [folder, nodes.map((node) => node.title)])).toEqual([
      ['assets/brand', ['Colours', 'Old logo']],
    ]);
    expect(
      assetFolders({ map: mapOf('assets/b/x.png', 'assets/INDEX.md', 'assets/b/c/y.png'), term: '' }).map(({ folder }) => folder),
    ).toEqual(['assets', 'assets/b', 'assets/b/c']);
  });

  it('keeps what matches the search, by title or path', () => {
    const map = buildBrainMap({ brain: TEST_BRAIN, now: NOW });
    expect(assetFolders({ map, term: 'OLD-logo' })[0].nodes).toHaveLength(1);
    expect(assetFolders({ map, term: 'nothing' })).toEqual([]);
  });
});

describe('the file behind a node', () => {
  it('is the logged-in route, with the path encoded', () => {
    expect(liveAssetFile(one('assets/brand/a & b.svg'))).toEqual({
      url: '/api/brain/asset?path=assets%2Fbrand%2Fa%20%26%20b.svg',
      image: true,
    });
    expect(liveAssetFile(one('assets/copy/lines.md'))).toMatchObject({ image: false });
  });

  it('is none for a file that is not an asset, not served, too big or missing', () => {
    expect(liveAssetFile(one('knowledge/business/icp.md'))).toBeNull();
    expect(liveAssetFile({ ...one('assets/gone.png'), kind: MISSING })).toBeNull();
    expect(liveAssetFile(one('assets/film.mp4'))).toBeNull();
    expect(notServed(one('assets/film.mp4'))).toMatch(/this type/);
    expect(liveAssetFile(one('assets/big.png', MAX_ASSET_BYTES + 1))).toBeNull();
    expect(notServed(one('assets/big.png', MAX_ASSET_BYTES + 1))).toMatch(/10 MB/);
    expect(notServed(one('knowledge/business/icp.md'))).toBeNull();
  });

  it('shows on the map for an image, not for a document or a large file', () => {
    expect(mapPreview({ node: one('assets/a.png'), fileOf: liveAssetFile })).toBe('/api/brain/asset?path=assets%2Fa.png');
    expect(mapPreview({ node: one('assets/a.md'), fileOf: liveAssetFile })).toBeNull();
    expect(mapPreview({ node: one('assets/a.png', 500_001), fileOf: liveAssetFile })).toBeNull();
  });

  it('exists for every image of the demo', () => {
    const map = buildBrainMap({ brain: demoBrain, now: NOW });
    const urls = map.nodes.flatMap((node) => demoAssetFile(node)?.url ?? []);
    expect(urls.length).toBeGreaterThan(3);
    for (const url of urls) expect(existsSync(new URL(`../../../public${url}`, import.meta.url)), url).toBe(true);
  });
});
