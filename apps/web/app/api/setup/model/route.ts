import { NextResponse } from 'next/server';

import { getDb } from '@madison/core/db';
import { changeModelChoice, readModelChoice } from '@madison/core/madison';

import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { readModelStatus } from '@/libs/setup/model-status';
import { requireSetupApi, requireSetupChange } from '@/libs/setup/require-setup-api';

export const maxDuration = 30;

/** The model provider and model, the state of their keys, and what the agent runs. Only the owner of a self-hosted Madison. */
export const GET = withApiErrors('setup/model', async () => {
  await requireSetupApi();
  return NextResponse.json({ model: await readModelStatus() }, { headers: NO_STORE });
});

/**
 * Stores the provider, the model and the custom endpoint that the owner chose, and has the agent service learn them. A provider that
 * the agent cannot run yet is stored all the same: the provider that ran before keeps running until it can.
 */
export const PUT = withApiErrors('setup/model', async (request: Request) => {
  await requireSetupChange(request);
  const { canStore } = await readModelChoice(getDb);
  await changeModelChoice(getDb, await readJsonBody(request), { canStore });
  return NextResponse.json({ model: await readModelStatus() }, { headers: NO_STORE });
});
