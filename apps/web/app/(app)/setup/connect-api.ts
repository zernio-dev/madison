import type { MadisonPlatform } from '@madison/core/madison/config';
import {
  CHOOSE_AD_ACCOUNT,
  type AdAccountChoice,
  type ConnectOutcome,
  type ConnectReturn,
} from '@madison/core/madison/setup/connect-contract';
import type { SetupStory, StoryOutcome, StoryStepId } from '@madison/core/madison/setup/story';

import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { timedFetch } from '@/libs/timed-fetch';

import { deleteJson, getJson, postJson, readError } from '../paged-list';

const API = '/api/setup';
/** Just over the limit of the route (`maxDuration`, 60 s), whose own answer has the better words. */
const CONNECT_LIMIT_MS = 65 * 1000;

async function putJson<T>(url: string, body: unknown, problem: string): Promise<T> {
  const response = await timedFetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error(await readError(response, problem));
  return response.json() as Promise<T>;
}

/** `agentKnows` is false when a person must change the agent's own list of ad accounts. */
type Saved = { agentKnows: boolean };

export const listAdAccounts = async (platform: MadisonPlatform) =>
  (await getJson<{ adAccounts: AdAccountChoice[] }>(`${API}/ad-accounts?platform=${platform}`)).adAccounts;
export const forgetAdAccount = (platform: MadisonPlatform) => deleteJson<Saved>(`${API}/ad-accounts?platform=${platform}`);

export const chooseAdAccount = (platform: MadisonPlatform, { connectionId, customerId }: AdAccountChoice) =>
  putJson<Saved>(`${API}/ad-accounts`, { platform, connectionId, customerId }, 'The ad account is not saved. Try again.');

/** Zernio's own page for the login of an ad platform; it sends the person back to this page of Madison. */
export const startConnect = (platform: MadisonPlatform, from: ConnectReturn) =>
  postJson<{ url: string; state: string }>(`${API}/connect`, { platform, from }, { limitMs: CONNECT_LIMIT_MS, next: 'Try again.' });
/** How a login that this page started has ended; null for a state that this Madison does not know. */
export async function readConnect(state: string): Promise<(ConnectOutcome & { platform: MadisonPlatform }) | null> {
  const response = await timedFetch(`${API}/connect?state=${encodeURIComponent(state)}`, { cache: 'no-store', limitMs: CONNECT_LIMIT_MS });
  leaveWhenSignedOut(response);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(await readError(response, 'Try again.'));
  return (await response.json()) as ConnectOutcome & { platform: MadisonPlatform };
}

export const saveCompanyName = (name: string) => putJson<{ ok: true }>(`${API}/workspace`, { name }, 'The name is not saved. Try again.');

export const saveZernioKey = (key: string) => putJson<{ ok: true }>(`${API}/zernio-key`, { key }, 'The key is not saved. Try again.');

/** The server refused the end: the person went on without an ad account, and has one to choose now. */
export class AdAccountToChoose extends Error {}

/** The person pressed "Open Madison": the set-up page does not come back. */
export async function finishSetup(): Promise<void> {
  const response = await timedFetch(`${API}/done`, { method: 'POST' });
  leaveWhenSignedOut(response);
  if (response.ok) return;
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { details?: { reason?: string } } | null;
  const problem = await readError(response, 'Madison could not save that the set-up is done. Try again.');
  throw body?.details?.reason === CHOOSE_AD_ACCOUNT ? new AdAccountToChoose(problem) : new Error(problem);
}

/** Continue or Skip on a step of the first-run page, or `{ brainRun: null }` to forget a brain build. Answers the story. */
export const saveStory = (body: { step: Exclude<StoryStepId, 'done'>; outcome: StoryOutcome } | { brainRun: null }) =>
  postJson<{ story: SetupStory }>(`${API}/story`, body);
