import { type QueryClient, useQuery } from '@tanstack/react-query';

import type { AppKeyView, NewAppKey } from '@madison/core/madison/app-keys/contract';

import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { failedRequest } from '@/libs/failed-request';
import { timedFetch } from '@/libs/timed-fetch';

import { getJson } from '../paged-list';

export type { AppKeyView, NewAppKey };

const APP_KEYS = ['madison-app-keys'];
const PATH = '/api/app-keys';

export const useAppKeys = () =>
  useQuery({
    queryKey: APP_KEYS,
    queryFn: async () => (await getJson<{ keys: AppKeyView[] }>(PATH)).keys,
    retry: false,
  });
/** After each request about a key, also one with no answer: it can still be done. */
export const readAppKeysAgain = (client: QueryClient) => client.invalidateQueries({ queryKey: APP_KEYS });

async function send<T>(method: 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const response = await timedFetch(`${PATH}${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error((await failedRequest(response, { writes: true })).message);
  return response.json() as Promise<T>;
}

export const createAppKey = (name: string) => send<NewAppKey>('POST', '', { name });
export const removeAppKey = (id: string) => send<{ ok: true }>('DELETE', `/${id}`);
