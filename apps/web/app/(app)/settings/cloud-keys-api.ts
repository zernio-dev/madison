'use client';

import { useQuery } from '@tanstack/react-query';

import type {
  CloudKeyName,
  CloudKeys,
  CloudModel,
  ZernioConnectFrom,
  ZernioConnectWish,
} from '@madison/core/madison/setup/cloud-keys-contract';
import type { RulesOn } from '@madison/core/madison/user-rules/contract';

import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { timedFetch } from '@/libs/timed-fetch';

import { getJson, MADISON_QUERY_KEY, readError } from '../paged-list';

const KEYS_API = '/api/settings/keys';
export const CLOUD_KEYS_KEY = [...MADISON_QUERY_KEY, 'workspace-keys'];

/** The keys of the hosted workspace: set or not, and the last 4 characters. The page never gets a key. */
export function useCloudKeys({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    enabled,
    queryKey: CLOUD_KEYS_KEY,
    queryFn: () => getJson<CloudKeys>(KEYS_API),
    staleTime: 30 * 1000,
    retry: false,
  });
}

/**
 * The Zernio login of a hosted workspace, also when it can make one and has none. Undefined: it works with an API key only, as every
 * self-hosted Madison (`ask` false).
 */
export const useZernioLogin = (ask: boolean) => useCloudKeys({ enabled: ask }).data?.zernioLogin;

async function send(
  method: 'PUT' | 'DELETE',
  name: CloudKeyName,
  body: unknown,
  failed: string,
): Promise<CloudKeys & { checked?: boolean }> {
  const response = await timedFetch(`${KEYS_API}/${name}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error(await readError(response, failed));
  return (await response.json()) as CloudKeys & { checked?: boolean };
}

/**
 * Sends the key that the owner pasted, once: it is in the body of this request and nowhere else. `checked`: the provider accepted it;
 * false when it gave no clear answer (the key is saved, and its first use shows whether it works).
 */
export async function saveCloudKey(name: CloudKeyName, key: string): Promise<{ keys: CloudKeys; checked: boolean }> {
  const { checked, ...keys } = await send('PUT', name, { key }, 'The key is not saved. Try again.');
  return { keys, checked: checked === true };
}

export const removeCloudKey = (name: CloudKeyName): Promise<CloudKeys> =>
  send('DELETE', name, undefined, 'The key is not removed. Try again.');

/** Saves the model that the workspace's chats and jobs run on. `model` null: the provider's default. */
export async function saveCloudModel(choice: CloudModel): Promise<CloudKeys> {
  const response = await timedFetch('/api/settings/model', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(choice),
  });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error(await readError(response, 'The choice is not saved. Try again.'));
  return (await response.json()) as CloudKeys;
}

const ZERNIO_LOGIN_API = '/api/settings/zernio-login';

/** The address of Zernio's page where the owner connects the workspace. `wish`: which button the person pressed. */
export async function startZernioConnect(from: ZernioConnectFrom, wish: ZernioConnectWish = 'connect'): Promise<{ url: string }> {
  const response = await timedFetch(ZERNIO_LOGIN_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, wish }),
  });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error(await readError(response, 'Madison could not open Zernio. Try again.'));
  return (await response.json()) as { url: string };
}

/** This person does not want to see the bar about the missing right any more, for the login of now. */
export async function closeRightBar(): Promise<CloudKeys> {
  const response = await timedFetch(`${ZERNIO_LOGIN_API}/bar`, { method: 'DELETE' });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error(await readError(response, 'The bar is not closed. Try again.'));
  return (await response.json()) as CloudKeys;
}

/** The rules that go on in Zernio after a disconnect. Read for each question anew: a person can have stopped some. */
export const RULES_ON_KEY = [...MADISON_QUERY_KEY, 'rules-on'];
export function useRulesOn(ask: boolean) {
  return useQuery({
    enabled: ask,
    queryKey: RULES_ON_KEY,
    queryFn: () => getJson<RulesOn>(ZERNIO_LOGIN_API),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/** Takes the login off the workspace. `ended`: Zernio confirmed that Madison's access ended there too. */
export async function disconnectZernio(): Promise<{ keys: CloudKeys; ended: boolean }> {
  const response = await timedFetch(ZERNIO_LOGIN_API, { method: 'DELETE' });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error(await readError(response, 'Zernio is not disconnected. Try again.'));
  const { ended, ...keys } = (await response.json()) as CloudKeys & { ended: boolean };
  return { keys, ended };
}

/** Where Settings shows one key: the link of the notice lands on its field. */
export const keyHref = (name: CloudKeyName) => `/settings#key-${name}`;
