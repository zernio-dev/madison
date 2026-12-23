import { NextResponse } from 'next/server';
import { z } from 'zod';

import { readUpdates, switchUpdates } from '@madison/core/madison/updates/updates';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireSetupApi, requireSetupChange } from '@/libs/setup/require-setup-api';

const Body = z.strictObject({ on: z.boolean() });

/** The version that runs, the switch, and the newer release that is known: for the owner of a self-hosted Madison. It asks nobody. */
export const GET = withApiErrors('updates', async () => {
  await requireSetupApi();
  return NextResponse.json(await readUpdates(), { headers: NO_STORE });
});

/** Turns the check for new versions on or off. */
export const POST = withApiErrors('updates/switch', async (request: Request) => {
  await requireSetupChange(request);
  const input = await readJsonBody(request);
  const parsed = Body.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  await switchUpdates(parsed.data.on);
  return NextResponse.json(await readUpdates(), { headers: NO_STORE });
});
