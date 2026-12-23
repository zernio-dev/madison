import { NextResponse } from 'next/server';

import { checkAgentCodexLogin } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { readModelStatus } from '@/libs/setup/model-status';
import { requireSetupChange } from '@/libs/setup/require-setup-api';

export const maxDuration = 60;

/**
 * "Check again" after the owner signed Codex in to ChatGPT in a terminal: the agent service runs `codex login status` and keeps only
 * the kind of sign-in. Madison never reads Codex's login file, and the page never takes a ChatGPT login.
 */
export const POST = withApiErrors('setup/model/codex-login', async (request: Request) => {
  await requireSetupChange(request);
  // A service from before the route has none: the state below then says what it knows.
  await checkAgentCodexLogin().catch(() => null);
  return NextResponse.json({ model: await readModelStatus() }, { headers: NO_STORE });
});
