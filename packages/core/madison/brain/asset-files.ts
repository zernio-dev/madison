/** What madison-agentd serves from the assets folder (`apps/server/src/asset-file.ts` holds the same list and limit; asset-files.test.ts compares them). */
export const ASSET_TYPES: Record<string, { label: string; contentType: string; image: boolean }> = {
  png: { label: 'PNG image', contentType: 'image/png', image: true },
  jpg: { label: 'JPEG image', contentType: 'image/jpeg', image: true },
  jpeg: { label: 'JPEG image', contentType: 'image/jpeg', image: true },
  gif: { label: 'GIF image', contentType: 'image/gif', image: true },
  webp: { label: 'WebP image', contentType: 'image/webp', image: true },
  svg: { label: 'SVG image', contentType: 'image/svg+xml', image: true },
  pdf: { label: 'PDF', contentType: 'application/pdf', image: false },
  md: { label: 'Markdown', contentType: 'text/markdown; charset=utf-8', image: false },
  txt: { label: 'Text', contentType: 'text/plain; charset=utf-8', image: false },
  json: { label: 'JSON', contentType: 'application/json', image: false },
};

export const MAX_ASSET_BYTES = 10 * 1024 * 1024;

const ASSETS_FOLDER = 'assets/';
export const isAssetPath = (path: string) => path.startsWith(ASSETS_FOLDER);

const extensionOf = (path: string) => /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '';

/** The type of an asset by its name; null for one that is not served (a video, a font). */
export function assetType(path: string) {
  const extension = extensionOf(path);
  return Object.hasOwn(ASSET_TYPES, extension) ? ASSET_TYPES[extension] : null;
}

/** The type in words, also for a file that is not served: 'MP4'. */
export const assetTypeLabel = (path: string) => assetType(path)?.label ?? (extensionOf(path).toUpperCase() || 'File');
