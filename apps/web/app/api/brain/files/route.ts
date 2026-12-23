import { NextResponse } from 'next/server';

import { brainStore } from '@madison/core/madison/brain/store';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';

/**
 * The tree of the brain's files, for the Files view of the Brain page. Read-only. Self-hosted: the company folder, and a 404
 * when this install has none, which is how the page knows to leave the tab out. Cloud: the files of the person's workspace.
 */
export const GET = withApiErrors('brain/files', async () => {
  await requireStaffApi();
  return NextResponse.json(await (await brainStore()).tree(), { headers: NO_STORE });
});
