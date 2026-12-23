import { readBrainAsset } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { requireStaffApi } from '@/libs/auth';

/** As madison-agentd sends it: an SVG or a PDF opened on its own runs no script, loads nothing and has no origin. */
const FILE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
/**
 * In this person's browser only, for as long as the page keeps its map. In the cloud the same URL names a file of the
 * signed-in member's workspace, which can change with the session: nothing is kept there.
 */
const CACHE = 'private, max-age=300';

/** A name in any alphabet, as RFC 5987 writes it. */
const encodeName = (name: string) =>
  encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/** `?path=assets/...`: one file of Madison's assets folder, for the Brain page. A file that is not an image is only ever a download. */
export const GET = withApiErrors('brain/asset', async (request: Request) => {
  await requireStaffApi();
  const asset = await readBrainAsset({ path: new URL(request.url).searchParams.get('path') ?? '' });
  return new Response(asset.body, {
    headers: {
      'Content-Type': asset.contentType,
      'Content-Disposition': `${asset.image ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeName(asset.name)}`,
      'Content-Security-Policy': FILE_POLICY,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': isCloudMode() ? NO_STORE['Cache-Control'] : CACHE,
    },
  });
});
