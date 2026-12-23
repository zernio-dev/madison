import { NextResponse } from 'next/server';

import { readAgentCodexDeviceSignIn, startAgentCodexDeviceSignIn } from '@madison/core/madison';
import type { CodexDeviceSignIn } from '@madison/core/madison/providers/agent-provider';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { readModelStatus } from '@/libs/setup/model-status';
import { requireSetupApi, requireSetupChange } from '@/libs/setup/require-setup-api';

/** Codex has 30 seconds to print its link and code (the agent service's codex-login.ts). */
export const maxDuration = 60;

/** With the model's state once Codex is signed in, so that the page shows it at once. */
const answer = async (signIn: CodexDeviceSignIn | null) =>
  NextResponse.json({ signIn, ...(signIn?.state === 'signed_in' ? { model: await readModelStatus() } : {}) }, { headers: NO_STORE });

/**
 * The device sign-in of Codex ("Log in with ChatGPT"): the link and the one-time code while it waits, then whether it worked. The
 * agent service runs Codex; this route never sees a token. `signIn` is null from a service that does not have the route, or does
 * not answer: the page then shows the other ways.
 */
export const GET = withApiErrors('setup/model/codex-login/device', async () => {
  await requireSetupApi();
  return answer(await readAgentCodexDeviceSignIn().catch(() => null));
});

/** The button: the agent service starts `codex login --device-auth`, or gives the sign-in that runs. */
export const POST = withApiErrors('setup/model/codex-login/device/start', async (request: Request) => {
  await requireSetupChange(request);
  return answer(await startAgentCodexDeviceSignIn());
});
