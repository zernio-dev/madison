import { NextResponse } from 'next/server';

import { changeCompanyName } from '@madison/core/madison';

import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { requireSettingsChange } from '@/libs/setup/require-setup-api';

export const maxDuration = 60;

/**
 * Gives the company the name that a person typed on the first-run page. Self-hosted, the agent service writes it into the
 * company's madison.yaml (this app has that folder read-only); in the cloud, it goes into the workspace's settings
 * (`requireSettingsChange`). The company's id is not in the request, and it never changes.
 */
export const PUT = withApiErrors('setup/workspace', async (request: Request) => {
  await requireSettingsChange(request);
  return NextResponse.json(await changeCompanyName(await readJsonBody(request)), { headers: NO_STORE });
});
