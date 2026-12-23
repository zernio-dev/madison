'use client';

import type { AgentLogin, AgentLoginProof, ClaudeSignInState } from '@madison/core/madison/agent-login';

import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { timedFetch } from '@/libs/timed-fetch';

import { postJson, readError } from '../paged-list';

const SIGN_IN_API = '/api/claude-login/sign-in';

async function call(method: 'GET' | 'POST' | 'DELETE', failed: string): Promise<ClaudeSignInState> {
  const response = await timedFetch(SIGN_IN_API, { method, cache: 'no-store' });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error(await readError(response, failed));
  return ((await response.json()) as { signIn: ClaudeSignInState }).signIn;
}

export const readSubscriptionLogin = () => call('GET', 'Madison could not read the login.');
export const startSubscriptionLogin = () => call('POST', 'Madison could not start the login.');
export const cancelSubscriptionLogin = () => call('DELETE', 'Madison could not stop the login.');

/** For a page that goes away: the request outlives it, and nobody reads the answer. */
export const leaveSubscriptionLogin = () =>
  void fetch(SIGN_IN_API, { method: 'DELETE', keepalive: true, cache: 'no-store' }).catch(() => undefined);

/** Claude must answer one short message with the new login: a plan without Claude Code logs in too. */
export const proveClaudeLogin = () => postJson<{ login: AgentLogin | null; proof: AgentLoginProof }>('/api/claude-login?prove=1', {});

/**
 * Whether this browser reaches the port that Anthropic sends it back to. In a tunnel to another computer, the page looks as if it were
 * on this one, and that port is not there. The answer is a 404 that the page cannot read: only that something answers counts.
 */
export async function reachesTheWayBack(url: string): Promise<boolean> {
  const back = new URL(new URL(url).searchParams.get('redirect_uri') ?? '');
  try {
    await fetch(back.origin, { mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(10_000) });
    return true;
  } catch {
    return false;
  }
}
