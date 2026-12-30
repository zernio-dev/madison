import { NextResponse } from 'next/server';

import { checkAgentLogin, proveAgentLogin } from '@madison/core/madison';
import type { AgentLogin } from '@madison/core/madison/agent-login';
import { readAgentState } from '@madison/core/madison/services/agent-client';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { requireRight } from '@/libs/auth/member-level';
import { isCloudMode } from '@/libs/auth/cloud-staff';

/** The check can send Claude one short message: up to 70 seconds (agent-client.ts). */
export const maxDuration = 90;

/**
 * The login, and the command that signs in with a Claude subscription in a terminal. In Docker, scripts/setup says which one fits
 * the install (MADISON_LOGIN_COMMAND, from .env); without Docker, Claude Code's own. The page only shows it.
 */
const answer = (login: AgentLogin | null, more: object = {}) => {
  const inDocker = process.env.MADISON_LOGIN_COMMAND?.trim() || 'scripts/setup --claude-login';
  const command = login === null ? null : login.setup === 'docker' ? inDocker : 'claude auth login';
  return NextResponse.json({ login, command, ...more }, { headers: NO_STORE });
};

/**
 * What the agent service last knew of its Claude login; `login` is null from a service that does not say, and while Codex or
 * Gemini runs (from MADISON_PROVIDER or the page's choice), which runs nothing new on Claude: the chat then asks for no Claude
 * sign-in. `?of=claude` gives it there too: a chat that started on Claude stays on Claude, and its card follows this login.
 */
export const GET = withApiErrors('claude-login', async (request: Request) => {
  await requireStaffApi();
  // The cloud has no agent service, and no Claude sign-in: each workspace has its own key.
  if (isCloudMode()) return answer(null);
  const { login, model } = await readAgentState();
  const ofClaude = new URL(request.url).searchParams.get('of') === 'claude';
  return answer(ofClaude || model.runtime === 'claude' ? login : null);
});

/**
 * The agent service checks the login now: the page asks while a sign-in is open on a Madison without Docker. `?prove=1`: right after
 * a login in the page, where Claude must also answer one short message: `proof` says what that showed.
 */
export const POST = withApiErrors('claude-login/check', async (request: Request) => {
  await requireRight('chat');
  if (new URL(request.url).searchParams.get('prove') !== '1') return answer(await checkAgentLogin());
  const { login, proof } = await proveAgentLogin();
  return answer(login, { proof });
});
