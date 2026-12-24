import { z } from 'zod';
import { anthropicKeyProblem, anthropicKeyProblemText } from '@madison/errors/anthropic-key';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import { removeAnthropicKey, storeAnthropicKey } from '../secrets/anthropic-key';
import { checkAgentLogin, readAgentLogin, tellAgentAnthropicKeyChanged } from '../services/agent-client';
import type { MadisonDb } from '../types';

/** The Anthropic API key that a signed-in person types in the page. No error and no log of this file holds the key. */

type Env = Record<string, string | undefined>;

const keySchema = z.strictObject({ key: z.string().trim() });

const refuse = (status: number, message: string, code: (typeof ErrorCodes)[keyof typeof ErrorCodes] = ErrorCodes.INVALID_RESOURCE_STATE) =>
  new ApiError({ code, status, message });

const IN_SETTINGS = 'Madison has a Claude login of its own (in .env, or of Claude Code), and it wins over a key typed here.';
const CHECK_TIMEOUT_MS = 10_000;

/**
 * Whether the agent has a Claude login of its own, which wins over a typed key: one of its settings (`.env`), or one that Claude
 * Code has by itself (`claude auth login`, an `apiKeyHelper`, a cloud provider), which a typed key would quietly replace. The agent
 * reports where its login comes from and its kind, never the value. An agent that does not answer is not a reason to refuse: the
 * stored key waits for it.
 *
 * Not so in Docker with the login of `scripts/setup --claude-login`: nothing else on the computer uses it, and the page offers the
 * key beside it, also when that login has ended. The person types the key on purpose, and it is used until they remove it.
 */
export async function claudeLoginInSettings(): Promise<boolean> {
  const login = await readAgentLogin().catch(() => null);
  if (!login) return false;
  if (login.setup === 'docker' && login.loginSource === null && login.kind === 'login') return false;
  // An API key that is not in the agent's settings (an old report just after Remove, or a key of Claude Code's own files) is no
  // login that a typed key would hide: the page offers the field then (Connections.tsx), and the typed key replaces it.
  return login.loginSource === 'settings' || (login.loginSource !== 'app' && login.kind !== null && login.kind !== 'api_key');
}

export type AnthropicKeyCheck = 'works' | 'refused' | 'unusable' | 'unclear';

/** What the person reads when Anthropic's answer means that the key is not saved. */
export const ANTHROPIC_CHECK_TEXT: Record<'refused' | 'unusable', string> = {
  refused: 'Anthropic does not accept this key. Check it in the Anthropic Console, and paste it again.',
  unusable:
    'The key is not saved: Anthropic does not let Madison use it as it is. The usual reason is a key for the whole organization. In the Anthropic Console, make a key for one workspace, and paste that one.',
};

/**
 * Asks Anthropic whether it accepts the key: the list of models, which costs nothing. `refused`: Anthropic says the key is
 * wrong (401). `unusable`: Anthropic knows the key, but not for a request like Madison's (a 400). A key of the whole
 * organization gives that: it needs a workspace named in each request, which Madison does not send, so each chat would fail too.
 * `unclear`: no clear answer (no network, a limit, a fault, or a 403: the key may not read this list): the key is kept, and the agent's first use shows whether it works.
 * `MADISON_ANTHROPIC_URL` is for the tests (a fake Anthropic).
 */
export async function checkAnthropicKey(
  key: string,
  { env = process.env, fetchImpl = fetch }: { env?: Env; fetchImpl?: typeof fetch } = {},
): Promise<AnthropicKeyCheck> {
  const base = (env.MADISON_ANTHROPIC_URL?.trim() || 'https://api.anthropic.com').replace(/\/+$/, '');
  try {
    const response = await fetchImpl(`${base}/v1/models?limit=1`, {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      // Not followed: a 3xx is no clear answer. Never 'error', which a Cloudflare Worker refuses before it asks anything.
      redirect: 'manual',
    });
    // The body is not read: it is not needed, and an error text could repeat a part of the request.
    await response.body?.cancel().catch(() => {});
    if (response.ok) return 'works';
    if (response.status === 401) return 'refused';
    if (response.status === 400) return 'unusable';
    return 'unclear';
  } catch {
    return 'unclear';
  }
}

/**
 * Checks the key with Anthropic, stores it sealed in place of the one before, and has the agent service ask for it. Whether the
 * agent took it does not change the answer: it asks again by itself. A Claude login in `.env` wins, so then this refuses.
 */
export async function changeAnthropicKey(
  db: () => MadisonDb,
  input: unknown,
  { canStore, env = process.env, fetchImpl = fetch }: { canStore: boolean; env?: Env; fetchImpl?: typeof fetch },
): Promise<{ checked: boolean }> {
  if (await claudeLoginInSettings()) throw refuse(409, IN_SETTINGS);
  if (!canStore)
    throw refuse(
      503,
      'Madison can store no key: MADISON_SECRET_KEY is not set, or is not 64 characters 0-9 and a-f.',
      ErrorCodes.TEMPORARILY_UNAVAILABLE,
    );
  // Not the error of zod, which can repeat what it read.
  const parsed = keySchema.safeParse(input);
  const key = parsed.success ? parsed.data.key : '';
  const problem = anthropicKeyProblem(key);
  if (problem)
    throw new ApiError({
      code: ErrorCodes.INVALID_FIELD_VALUE,
      message: anthropicKeyProblemText(problem, { cloud: false }),
      param: 'key',
    });
  const check = await checkAnthropicKey(key, { env, fetchImpl });
  if (check === 'refused' || check === 'unusable')
    throw new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, message: ANTHROPIC_CHECK_TEXT[check], param: 'key' });
  try {
    await storeAnthropicKey(db(), key, env);
  } catch {
    // An error of the database names the values of its query, so it goes no further.
    throw refuse(503, 'Madison’s database did not take the change. Try again.', ErrorCodes.TEMPORARILY_UNAVAILABLE);
  }
  await tellAgent();
  return { checked: check === 'works' };
}

/** Removes the stored key, and has the agent service learn it. A Claude login in `.env` is not touched. */
export async function deleteAnthropicKey(db: () => MadisonDb): Promise<void> {
  try {
    await removeAnthropicKey(db());
  } catch {
    throw refuse(503, 'Madison’s database did not take the change. Try again.', ErrorCodes.TEMPORARILY_UNAVAILABLE);
  }
  await tellAgent();
}

/** Has the agent take the change, and then look at its login, so that the page's next look shows the new state. */
async function tellAgent(): Promise<void> {
  const taken = await tellAgentAnthropicKeyChanged().catch(() => false);
  if (!taken) {
    logger.warn('[madison/setup] the agent service did not take the changed Anthropic API key');
    return;
  }
  await checkAgentLogin().catch(() => null);
}
