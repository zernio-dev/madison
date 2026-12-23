'use client';

import { useQuery } from '@tanstack/react-query';

import type { ModelChoice } from '@madison/core/madison/secrets/provider-key';
import { KEY_FORM_HELP, KEY_PATTERNS, type ModelProvider, type ProviderKeyName } from '@madison/core/madison/providers/providers';

import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { timedFetch } from '@/libs/timed-fetch';
import type { ModelStatus } from '@/libs/setup/model-status';

import { getJson, MADISON_QUERY_KEY, readError } from '../paged-list';

const MODEL_API = '/api/setup/model';
export const MODEL_KEY = [...MADISON_QUERY_KEY, 'model-provider'];

export type { ModelStatus };
type Answer = { model: ModelStatus; checked?: boolean };

/** The model provider, the state of its keys (the last 4 characters at most) and what the agent runs. The page never gets a key. */
export function useModelStatus({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: MODEL_KEY,
    enabled,
    queryFn: async () => (await getJson<Answer>(MODEL_API)).model,
    staleTime: 30 * 1000,
    retry: false,
  });
}

/**
 * The provider that is chosen (MADISON_PROVIDER of .env wins over the page) and the one that runs, which is the agent's to say:
 * a choice of the page runs only when the agent can start it (`canSwitch`) and it passed its start check; until then, and after a
 * failed check, the provider that ran before keeps running (an agent from before `starting` names the new one in `running` while
 * it checks it). Without an answer of the agent, Claude runs.
 */
export function providerState(model: ModelStatus): { chosen: ModelProvider; running: ModelProvider; fromSettings: boolean } {
  const agent = model.agent;
  const fromSettings = agent?.chosenFrom === 'settings';
  const chosen = fromSettings && agent ? agent.chosen : model.choice.provider;
  return { chosen, running: agent?.running ?? 'claude', fromSettings };
}

async function send(method: 'PUT' | 'POST' | 'DELETE', url: string, body: unknown, failed: string): Promise<Answer> {
  const response = await timedFetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error(await readError(response, failed));
  return (await response.json()) as Answer;
}

export const saveModelChoice = async (choice: ModelChoice): Promise<ModelStatus> =>
  (await send('PUT', MODEL_API, choice, 'The choice is not saved. Try again.')).model;

/**
 * Sends the key that the owner pasted, once: it is in the body of this request and nowhere else. `checked`: the provider accepted it;
 * false when it did not answer the check (the key is saved, and its first use shows whether it works).
 */
export async function saveProviderKey(name: ProviderKeyName, key: string): Promise<{ model: ModelStatus; checked: boolean }> {
  const answer = await send('PUT', `${MODEL_API}/keys/${name}`, { key }, 'The key is not saved. Try again.');
  return { model: answer.model, checked: answer.checked === true };
}

export const removeProviderKey = async (name: ProviderKeyName): Promise<ModelStatus> =>
  (await send('DELETE', `${MODEL_API}/keys/${name}`, undefined, 'The key is not removed. Try again.')).model;

export const checkCodexLogin = async (): Promise<ModelStatus> =>
  (await send('POST', `${MODEL_API}/codex-login`, undefined, 'Madison could not check the login. Try again.')).model;

/** What is wrong with a typed key, as the server checks it, before anything is sent. */
export const providerKeyProblem = (name: ProviderKeyName, typed: string): string | null =>
  KEY_PATTERNS[name].test(typed) ? null : KEY_FORM_HELP[name];
