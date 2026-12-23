import { NextResponse } from 'next/server';

import { brainStore } from '@madison/core/madison/brain/store';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/**
 * `?path=knowledge/icp.md`: one text file of the brain (the company folder, or the workspace's files in the cloud), as JSON (the page draws it; nothing here is served as a
 * page or a download). A path that leaves the folder, a hidden file, a folder and a file that is not there are refused.
 */
export const GET = withApiErrors('brain/file', async (request: Request) => {
  await requireStaffApi();
  const path = new URL(request.url).searchParams.get('path');
  return NextResponse.json(await (await brainStore()).file(path ?? ''), { headers: NO_STORE });
});
