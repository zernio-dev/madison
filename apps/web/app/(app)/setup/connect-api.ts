import type { MadisonPlatform } from '@madison/core/madison/config';
import {
  CHOOSE_AD_ACCOUNT,
  LISTS_ARE_BUSY,
  type AdAccountChoice,
  type ConnectOutcome,
  type ConnectReturn,
  type MissingAdAccounts,
  type RefusalWords,
  type ZernioPage,
  zernioPageOf,
} from '@madison/core/madison/setup/connect-contract';
import type { SetupStory, StoryOutcome, StoryStepId } from '@madison/core/madison/setup/story';

import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { failedRequest } from '@/libs/failed-request';
import { timedFetch } from '@/libs/timed-fetch';

import { deleteJson, postJson, readError } from '../paged-list';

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

/** Madison did not read this list, as it reads others of the workspace now. */
export class ListsAreBusy extends Error {}

export async function listAdAccounts(platform: MadisonPlatform): Promise<{ adAccounts: AdAccountChoice[]; missing?: MissingAdAccounts }> {
  const response = await timedFetch(`${API}/ad-accounts?platform=${platform}`, { cache: 'no-store' });
  leaveWhenSignedOut(response);
  if (!response.ok) throw await refusalOf(response);
  return response.json();
}
export const forgetAdAccount = (platform: MadisonPlatform) => deleteJson<Saved>(`${API}/ad-accounts?platform=${platform}`);

export const chooseAdAccount = (platform: MadisonPlatform, { connectionId, customerId }: AdAccountChoice) =>
  putJson<Saved>(`${API}/ad-accounts`, { platform, connectionId, customerId }, 'The ad account is not saved. Try again.');

/** The person has something to do in Zernio first, on this page of it. */
export class DoInZernioFirst extends Error {
  constructor(
    message: string,
    readonly page: ZernioPage,
  ) {
    super(message);
  }
}

async function refusalOf(response: Response, options?: { writes: boolean }): Promise<Error> {
  const { message, details } = await failedRequest(response, options);
  const { zernioPage, reason } = (details ?? {}) as { zernioPage?: unknown; reason?: unknown };
  if (reason === LISTS_ARE_BUSY) return new ListsAreBusy(message);
  const page = zernioPageOf(zernioPage);
  return page ? new DoInZernioFirst(message, page) : new Error(message);
}

/** Zernio's own page for the login of an ad platform; it sends the person back to this page of Madison. */
export async function startConnect(platform: MadisonPlatform, from: ConnectReturn): Promise<{ url: string; state: string }> {
  const response = await timedFetch(`${API}/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform, from }),
    limitMs: CONNECT_LIMIT_MS,
    next: 'Try again.',
  });
  leaveWhenSignedOut(response);
  if (response.ok) return (await response.json()) as { url: string; state: string };
  throw await refusalOf(response, { writes: true });
}

/**
 * How a login that this page started has ended; null for a state that this Madison does not know. `words`: what the way back said of a
 * refusal. `last`: the page does not ask again, so the server logs that there was no result.
 */
export async function readConnect(
  state: string,
  { reason, canAddCard, loginReason }: RefusalWords = {},
  last = false,
): Promise<(ConnectOutcome & { platform: MadisonPlatform }) | null> {
  const query = new URLSearchParams({
    state,
    ...(reason ? { reason } : {}),
    ...(canAddCard === undefined ? {} : { can_add_card: String(canAddCard) }),
    ...(loginReason ? { error_reason: loginReason } : {}),
    ...(last ? { last: '1' } : {}),
  });
  const response = await timedFetch(`${API}/connect?${query}`, { cache: 'no-store', limitMs: CONNECT_LIMIT_MS });
  leaveWhenSignedOut(response);
  if (response.status === 404) return null;
  if (!response.ok) throw await refusalOf(response);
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

/** Continue or Skip on a step of the first-run page, or `{ brainRun: null, was }` to forget the brain build `was`. Answers the story. */
export const saveStory = (body: { step: Exclude<StoryStepId, 'done'>; outcome: StoryOutcome } | { brainRun: null; was?: string }) =>
  postJson<{ story: SetupStory }>(`${API}/story`, body);
