'use client';

import { useQuery } from '@tanstack/react-query';

import type { AnthropicKeyStatus } from '@madison/core/madison';
import { anthropicKeyProblem, anthropicKeyProblemText } from '@madison/errors/anthropic-key';

import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { timedFetch } from '@/libs/timed-fetch';

import { getJson, MADISON_QUERY_KEY, readError } from '../paged-list';

const ANTHROPIC_KEY_API = '/api/claude-login/api-key';
export const ANTHROPIC_KEY_KEY = [...MADISON_QUERY_KEY, 'anthropic-key'];

/** What the page knows of the stored key: its last 4 characters at most, and whether a Claude login in `.env` wins over it. */
export type AnthropicKeyState = AnthropicKeyStatus & { inSettings: boolean };

type Answer = { key: AnthropicKeyState; checked?: boolean };

/** What is wrong with the form of a typed key, by the server's own rule: the page says it before it sends anything. */
export function typedKeyProblem(typed: string): string | null {
  const problem = anthropicKeyProblem(typed);
  return problem && anthropicKeyProblemText(problem, { cloud: false });
}

/** The stored key's state. The page never gets the key back. */
export function useAnthropicKey(enabled = true) {
  return useQuery({
    queryKey: ANTHROPIC_KEY_KEY,
    enabled,
    queryFn: async () => (await getJson<Answer>(ANTHROPIC_KEY_API)).key,
    staleTime: 30 * 1000,
    retry: false,
  });
}

async function send(method: 'PUT' | 'DELETE', body: string | undefined, failed: string): Promise<Answer> {
  const response = await timedFetch(ANTHROPIC_KEY_API, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body,
  });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error(await readError(response, failed));
  return (await response.json()) as Answer;
}

/**
 * Sends the key that the owner pasted, once: it is in the body of this request and nowhere else. `checked`: Anthropic accepted it;
 * false when Anthropic did not answer the check (the key is saved, and its first use shows whether it works).
 */
export async function saveAnthropicKey(key: string): Promise<{ key: AnthropicKeyState; checked: boolean }> {
  const answer = await send('PUT', JSON.stringify({ key }), 'The key is not saved. Try again.');
  return { key: answer.key, checked: answer.checked === true };
}

export async function removeAnthropicKey(): Promise<AnthropicKeyState> {
  return (await send('DELETE', undefined, 'The key is not removed. Try again.')).key;
}
