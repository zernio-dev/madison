import { z } from 'zod';

import { reportError } from '@madison/errors';

import { ErrorCodes } from '../../api/error-codes';
import { ApiError } from '../../api/errors';
import { logger } from '../../logger';
import { claudeSignInSchema, type ClaudeSignInState } from '../agent-login';
import { agentEndpointFrom, agentFetch } from '../agent-transport';

const answerSchema = z.object({ signIn: claudeSignInSchema });

/** The program makes its link within 30 seconds (claude-sign-in.ts), or the service gives up. */
const START_TIMEOUT_MS = 40_000;
const READ_TIMEOUT_MS = 10_000;

/** The container that runs this login is optional: a port that another program has, or an older compose.yaml, and it is not there. */
const NOT_THERE = 'The Claude login does not run in this Madison now. Use an Anthropic API key.';

const notThere = (error: unknown) =>
  new ApiError({
    code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
    status: 503,
    message: reportError({ where: 'claude login', error, text: NOT_THERE, log: (line) => logger.error(line) }).text,
  });

async function call(path: string, method: 'GET' | 'POST', timeoutMs: number): Promise<ClaudeSignInState> {
  try {
    const endpoint = agentEndpointFrom({
      MADISON_AGENT_URL: process.env.MADISON_CLAUDE_LOGIN_URL,
      MADISON_AGENT_TOKEN: process.env.MADISON_AGENT_TOKEN,
    });
    if (!endpoint) throw new Error('MADISON_CLAUDE_LOGIN_URL is not configured');
    const response = await agentFetch(endpoint, { path, method, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`the login service answered ${response.status}`);
    return answerSchema.parse(await response.json()).signIn;
  } catch (error) {
    // Without the parser's own words: they can hold a part of the answer.
    throw notThere(error instanceof z.ZodError ? new Error('the login service answered with an unexpected shape') : error);
  }
}

/** The Claude login that runs in the login container, if any: the link while it waits, or how it ended. */
export const readClaudeSignIn = () => call('/sign-in', 'GET', READ_TIMEOUT_MS);

/** Has the login container start `claude auth login`, or give the login that runs. */
export const startClaudeSignIn = () => call('/sign-in', 'POST', START_TIMEOUT_MS);

/** Has the login container stop the login that runs. */
export const cancelClaudeSignIn = () => call('/sign-in/cancel', 'POST', READ_TIMEOUT_MS);
