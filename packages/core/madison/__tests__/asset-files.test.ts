import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ASSET_TYPES, assetType, assetTypeLabel, MAX_ASSET_BYTES } from '../brain/asset-files';

describe('asset files', () => {
  it('are the types and the size that madison-agentd serves, which is a package of its own', () => {
    const source = readFileSync(new URL('../../../../apps/server/src/asset-file.ts', import.meta.url), 'utf8');
    const served = /const SERVED = new Set\(\[(.+)\]\)/
      .exec(source)![1]
      .split(',')
      .map((name) => name.trim().slice(2, -1));
    expect(Object.keys(ASSET_TYPES).sort()).toEqual(served.sort());
    const limit = /MAX_ASSET_BYTES = (\d+) \* 1024 \* 1024/.exec(source)![1];
    expect(MAX_ASSET_BYTES).toBe(Number(limit) * 1024 * 1024);
  });

  it('are known by their extension, in any case, and have a name when they are not served', () => {
    expect(assetType('assets/A.PNG')?.contentType).toBe('image/png');
    expect(assetType('assets/constructor')).toBeNull();
    expect(assetTypeLabel('assets/film.mp4')).toBe('MP4');
    expect(assetTypeLabel('assets/LICENSE')).toBe('File');
  });
});
