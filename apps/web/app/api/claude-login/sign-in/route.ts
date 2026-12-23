import { NextResponse } from 'next/server';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { cancelClaudeSignIn, readClaudeSignIn, startClaudeSignIn } from '@madison/core/madison';
import type { ClaudeSignInState } from '@madison/core/madison/agent-login';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireSetupApi, requireSetupChange } from '@/libs/setup/require-setup-api';
import { isThisComputer } from '@/libs/setup/this-computer';

/** Claude Code has 30 seconds to make its link (apps/server/src/claude-sign-in.ts). */
export const maxDuration = 60;

const answer = (signIn: ClaudeSignInState) => NextResponse.json({ signIn }, { headers: NO_STORE });

/**
 * The login with a Claude subscription, from the page: Claude Code's own login, at Anthropic. This route gives the link while the
 * login waits, then how it ended. No code and no token comes here: Anthropic sends the browser back to Claude Code. Only the owner of a
 * self-hosted Madison; the cloud takes API keys only.
 */
export const GET = withApiErrors('claude-login/sign-in', async () => {
  await requireSetupApi();
  return answer(await readClaudeSignIn());
});

/** The button. Anthropic sends the browser back to `localhost`, so the browser must be on the computer that runs Madison. */
export const POST = withApiErrors('claude-login/sign-in/start', async (request: Request) => {
  const origin = await requireSetupChange(request);
  if (!isThisComputer(new URL(origin).hostname))
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: 'This login works only in a browser on the computer that runs Madison. Use an Anthropic API key.',
    });
  return answer(await startClaudeSignIn());
});

/** "Cancel", or the person left the page. */
export const DELETE = withApiErrors('claude-login/sign-in/cancel', async (request: Request) => {
  await requireSetupChange(request);
  return answer(await cancelClaudeSignIn());
});
