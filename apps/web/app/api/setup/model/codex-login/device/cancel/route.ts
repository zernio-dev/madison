import { NextResponse } from 'next/server';

import { cancelAgentCodexDeviceSignIn } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireSetupChange } from '@/libs/setup/require-setup-api';

/** "Cancel" of the device sign-in: the agent service stops Codex. */
export const POST = withApiErrors('setup/model/codex-login/device/cancel', async (request: Request) => {
  await requireSetupChange(request);
  return NextResponse.json({ signIn: await cancelAgentCodexDeviceSignIn() }, { headers: NO_STORE });
});
