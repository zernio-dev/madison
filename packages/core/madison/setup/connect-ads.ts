import { after } from 'next/server';
import { z } from 'zod';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import { getDb } from '../../db';
import { envZernioKey, type ZernioApi, ZernioApiError } from '../../zernio-api';
import { activeWorkspaceId } from '../active-workspace';
import type { MadisonPlatform } from '../config';
import { cloudMode } from '../install-mode';
import { loadZernioKey } from '../secrets/zernio-key';
import {
  removeCompanyAdAccount,
  saveCompanyAdAccount,
  undoCompanyAdAccount,
  type ChosenAdAccount,
  type SavedAdAccount,
} from '../services/agent-client';
import { tryLeftOutRulesAgain } from '../repositories/rules-setup.repository';
import { noteOwnAlerts } from '../services/update-own-alerts';
import { requireActiveWorkspace } from '../workspace-active';
import type { ZernioSource } from '../workspace-chat-rpc';
import { workspaceContext } from '../workspace-context';
import { changeWorkspaceSettings, withoutSettingsAdAccount, withSettingsAdAccount } from '../workspace-settings-write';
import {
  isReadyToChoose,
  isUsable,
  type AdAccountChoice,
  type MissingAdAccounts,
  LISTS_ARE_BUSY,
  ZERNIO_CHANGED,
} from './connect-contract';
import type { AdsConnection } from './contract';
import { readZernioSource } from '../zernio-login/known-workspace';
import { type LockingDb, takeLoginLock } from '../zernio-login/lock';
import { sameSource } from '../zernio-login/zernio-source';
import { adAccountsOf, PAGE, pagination, pages, rememberAdAccountName } from './ad-account-list';
import { withRulesTimes } from './check-settings';
import { withNotedSpend } from './follow-spend';
import { LET_OTHERS_MS, takeListSlot, waitForListSlot } from './list-slots';
import { noteLastLogin } from './login-rules';
import { followUpRules } from './rules-order';
import { readRulesStatus, startRulesAfterChoice } from './setup-rules';
import { chosenAccounts } from './setup-access';
import { ask } from './zernio-ask';

/**
 * Lists and chooses the ad accounts that the key reaches, through Zernio's v2 API, for a signed-in person in the page. The login
 * of an ad platform is started in `connect-login.ts`. The agent's tool gate refuses these operations
 * (apps/server/src/guard.ts).
 */

/** Zernio's names: `googleads` is a connection, and `google` the ad accounts that it reaches. */
const CONNECTION_PLATFORM: Record<MadisonPlatform, 'googleads' | 'metaads'> = { google: 'googleads', meta: 'metaads' };
const accountSchema = z.object({
  id: z.string(),
  platform: z.string(),
  profileId: z.string(),
  username: z.string().nullish(),
  displayName: z.string().nullish(),
  needsReconnect: z.boolean(),
});
const statusOf = (error: unknown) => (error instanceof ZernioApiError ? error.details.status : undefined);
/** A refusal that is about one connection. A refused key, a rate limit or no answer meets the next connection too. */
const isOfOneConnection = (status: number | undefined): boolean =>
  status !== undefined && status >= 400 && status < 500 && ![401, 408, 429].includes(status);
const accountsSchema = z.object({ data: z.array(accountSchema), pagination });

/** The end of a whole list, before the page stops to wait: what is read then is the list, and the page says that some are missing. */
const LIST_MS = 40_000;
/** With no free slot for this long, a person hears it, with time left to read a list. */
const SLOT_WAIT_MS = 15_000;
/** Besides the first. The slots of the workspace are the limit (list-slots.ts); a list takes more only when they are free. */
const MORE_LANES = 2;

/**
 * Every ad account that the key reaches on one platform, for the person to pick from. A connection that gives no list, such as one
 * whose login has ended, does not hide the ad accounts of the others: the list fails only when it would be empty. It reads up to three
 * connections at a time.
 */
export async function readAdAccountList(platform: MadisonPlatform): Promise<{ adAccounts: AdAccountChoice[]; missing: MissingAdAccounts }> {
  const read = async (zernio: ZernioApi) => {
    let missing: MissingAdAccounts = null;
    let failure: unknown;
    let stopped = false;
    // A list with a page that failed keeps the pages before it.
    const cut = (error?: unknown) => {
      missing = 'some';
      if (error === undefined) return;
      failure ??= error;
      logger.warn('[madison/setup] a later page of a list of ad accounts not read', { platform, status: statusOf(error) });
    };
    const connections = await pages(
      (cursor) => zernio.get('/account-health', { platform: CONNECTION_PLATFORM[platform], limit: PAGE, cursor }, accountsSchema),
      { onCut: cut },
    );
    // An ad account that two connections reach is listed once, with a connection that works.
    connections.sort((a, b) => Number(a.needsReconnect) - Number(b.needsReconnect));
    // In the order of the connections, whichever answers first.
    const lists: AdAccountChoice[][] = connections.map(() => []);
    let next = 0;
    const readNext = async () => {
      const index = next++;
      const { id, needsReconnect } = connections[index]!;
      try {
        const accounts = await adAccountsOf(zernio, platform, id, {
          onCut: (error) => {
            cut(error);
            if (error !== undefined && !isOfOneConnection(statusOf(error))) stopped = true;
          },
        });
        lists[index] = needsReconnect ? accounts.map((account) => ({ ...account, loginEnded: true as const })) : accounts;
      } catch (error) {
        failure ??= error;
        const status = statusOf(error);
        logger.warn('[madison/setup] the ad accounts of a connection not read', { platform, status });
        if (needsReconnect && isOfOneConnection(status)) missing ??= 'ended';
        else missing = 'some';
        if (!isOfOneConnection(status)) stopped = true;
      }
    };
    const isLeft = () => !stopped && next < connections.length;
    const lane = async () => {
      while (isLeft()) await readNext();
    };
    // Only with a slot that is free, and it gives the slot back after each connection: another list may wait for its first one.
    const more = async () => {
      while (isLeft()) {
        const free = await takeListSlot().catch(() => null);
        if (!free) return;
        await (isLeft() ? readNext() : Promise.resolve()).finally(free);
        if (isLeft()) await new Promise((resolve) => setTimeout(resolve, LET_OTHERS_MS));
      }
    };
    await Promise.all([lane(), ...Array.from({ length: Math.min(MORE_LANES, connections.length - 1) }, more)]);
    const found = lists.flat();
    if (failure && found.length === 0) throw failure;
    const now = chosenAccounts();
    const isInUse = ({ customerId, connectionId }: AdAccountChoice) =>
      now.some((account) => account.platform === platform && account.customerId === customerId && account.socialAccountId === connectionId);
    return {
      // Of two connections that work, the one of now: to pick the same ad account again changes nothing.
      adAccounts: found
        .filter(({ customerId }, index) => found.findIndex((other) => other.customerId === customerId) === index)
        .map((first) => {
          const same = found.find((other) => other.customerId === first.customerId && isInUse(other) && !other.loginEnded);
          const account = same ?? first;
          return isInUse(account) ? { ...account, inUse: true as const } : account;
        }),
      missing,
    };
  };
  // The wait comes first, so that it takes nothing from the time of the list.
  const free = await waitForListSlot(SLOT_WAIT_MS);
  return ask(read, { allMs: LIST_MS, late: 'Zernio did not send your ad accounts in time.' }).finally(free);
}

/** The same list, for a caller that takes what is there. */
export const listAdAccounts = async (platform: MadisonPlatform): Promise<AdAccountChoice[]> =>
  (await readAdAccountList(platform)).adAccounts;

/**
 * Whether the person has an ad account to choose, on a platform that is connected. One that Madison cannot work on, one behind a login
 * that has ended, and a list that Zernio does not give count as none: a login of an ad platform that does not work stops nobody. A list
 * that Madison did not ask for, as it reads others now, says nothing: then this fails.
 */
export async function hasAdAccountToChoose(ads: readonly Pick<AdsConnection, 'platform' | 'state'>[]): Promise<boolean> {
  const connected = ads.filter(({ state }) => state !== 'missing');
  const lists = await Promise.allSettled(connected.map(({ platform }) => listAdAccounts(platform)));
  if (lists.some((list) => list.status === 'fulfilled' && list.value.some(isReadyToChoose))) return true;
  const busy = lists.find((list) => list.status === 'rejected' && isBusy(list.reason));
  if (busy?.status === 'rejected') throw busy.reason;
  return false;
}
const isBusy = (error: unknown): boolean => error instanceof ApiError && error.details?.reason === LISTS_ARE_BUSY;

/**
 * Self-hosted: the agent service writes madison.yaml in the company folder (this app has it read-only). Hosted with many
 * workspaces: the workspace's row of settings, which every part of Madison reads for that workspace.
 */
async function saveAdAccount(platform: MadisonPlatform, account: ChosenAdAccount, readWith: ZernioSource | null): Promise<SavedAdAccount> {
  if (!cloudMode()) return saveInstallAdAccount(platform, account, readWith);
  await noteAlertsOfLeaving(platform, account.customerId);
  const withSpendOfBefore = await withNotedSpend(getDb(), account.customerId);
  await changeWorkspaceSettings(
    `ad-account:${platform}`,
    (settings) =>
      // The times of the checks can be other ones already: the alerts of a new ad account run before them.
      withRulesTimes(withSpendOfBefore(withSettingsAdAccount(settings, platform, account)), { onlyNew: true }),
    sameZernioAsRead,
  );
  return { ok: true, agentKnows: true };
}

/**
 * The ad account was read with the Zernio login of this request. A person can have connected another Zernio workspace since, in another
 * tab: under the lock that a new login takes, so that one of the two waits for the other (zernio-login/keep-workspace.ts).
 */
async function sameZernioAsRead(tx: LockingDb, workspaceId: string): Promise<void> {
  await takeLoginLock(tx, workspaceId);
  if (sameSource(workspaceContext()?.zernioSource, await readZernioSource(tx, workspaceId, process.env))) return;
  throw zernioChanged();
}
const zernioChanged = () =>
  new ApiError({
    code: ErrorCodes.INVALID_RESOURCE_STATE,
    status: 409,
    message: 'Your Zernio login changed, so the ad account is not saved. Choose it again.',
    details: { reason: ZERNIO_CHANGED },
  });

/** Self-hosted: the login or key on file. Null without one, and with a key in the settings, which stays while Madison runs. */
const installSource = async (): Promise<ZernioSource | null> =>
  envZernioKey(process.env) ? null : readZernioSource(getDb(), activeWorkspaceId(), process.env);

/**
 * The same check as `sameZernioAsRead`, self-hosted. The agent service can take minutes for the save, so no lock of the login is held:
 * the login is compared before the save and after it, also after a save that gave no answer in time, because the service can still finish
 * it. When another Zernio workspace came in between, the ad account of before is put back, if there was one.
 */
async function saveInstallAdAccount(
  platform: MadisonPlatform,
  account: ChosenAdAccount,
  readWith: ZernioSource | null,
): Promise<SavedAdAccount> {
  const isStill = async () => {
    const now = await installSource();
    return (now === null && readWith === null) || sameSource(now, readWith);
  };
  if (!(await isStill())) throw zernioChanged();
  const before = chosenAccounts().find((one) => one.platform === platform);
  let saved: SavedAdAccount;
  try {
    saved = await saveCompanyAdAccount(platform, account);
  } catch (error) {
    // The reason of the save is the one to show, whatever comes of the look at the login and of the undo.
    if (!(await isStill().catch(() => true))) await undoCompanyAdAccount(platform, account).catch(() => false);
    throw error;
  }
  if (await isStill()) return saved;
  try {
    if (!(await undoCompanyAdAccount(platform, account))) {
      if (before) {
        const { customerId, socialAccountId, profileId, currency, timeZone } = before;
        await saveCompanyAdAccount(platform, { customerId, socialAccountId, profileId, currency, timeZone });
      } else await removeCompanyAdAccount(platform, { undo: true });
    }
  } catch (error) {
    logger.error('[madison/setup] an ad account of another Zernio login was not taken back', { platform, error });
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message:
        'The Zernio connection changed meanwhile, and Madison could not take this ad account out again. Reload the page and choose your ad account',
    });
  }
  throw zernioChanged();
}

/** The settings of the ad account that goes away go with it: what its alerts were made from is noted first. */
async function noteAlertsOfLeaving(platform: MadisonPlatform, next: string | null = null): Promise<void> {
  const leaving = chosenAccounts().filter((account) => account.platform === platform && account.customerId !== next);
  for (const config of leaving) await noteOwnAlerts(getDb(), config);
}

async function removeAdAccount(platform: MadisonPlatform): Promise<SavedAdAccount> {
  if (!cloudMode()) return removeCompanyAdAccount(platform);
  await noteAlertsOfLeaving(platform);
  await changeWorkspaceSettings(`ad-account:${platform}`, (settings) => withoutSettingsAdAccount(settings, platform));
  return { ok: true, agentKnows: true };
}

/** Makes Madison work on this ad account, and takes the rules that are there as its own. Its currency and time zone come from Zernio, never from the page. */
export async function chooseAdAccount({
  platform,
  connectionId,
  customerId,
  usual = false,
}: {
  platform: MadisonPlatform;
  connectionId: string;
  customerId: string;
  usual?: boolean;
}): Promise<SavedAdAccount> {
  // A choice makes Madison's own rules in Zernio (below).
  await requireActiveWorkspace();
  const readWith = cloudMode() ? null : await installSource();
  // The key that this process holds can be the one of before that login: read again, the ad account is of the login above.
  if (readWith) await loadZernioKey(getDb);
  const chosen = await ask(async (zernio) => {
    // Both at the same time: the person waits for the slower one only.
    // The list offers what it has read of a connection, so a page after the one with this ad account stops no choice.
    const listed = adAccountsOf(zernio, platform, connectionId, { until: customerId });
    // What the connection says of itself comes first: with a failure there, the list tells nothing more.
    listed.catch(() => undefined);
    const connection = await zernio.get(`/accounts/${connectionId}/health`, {}, accountSchema);
    const account =
      connection.platform === CONNECTION_PLATFORM[platform] ? (await listed).find((one) => one.customerId === customerId) : undefined;
    return account && { ...account, profileId: connection.profileId };
  });
  if (!chosen)
    throw new ApiError({
      code: ErrorCodes.RESOURCE_NOT_FOUND,
      status: 404,
      message: 'This login does not reach that ad account now. Choose another one, or connect the login again.',
      param: 'customerId',
    });
  const { currency, timeZone, profileId } = chosen;
  if (!isUsable(chosen) || !currency || !timeZone) {
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: 'Zernio has no currency or time zone for this ad account yet, so it is not saved. Try again in a few minutes.',
    });
  }
  rememberAdAccountName(platform, connectionId, customerId, chosen.name);
  const isNew =
    cloudMode() && !chosenAccounts().some((account) => account.customerId === customerId && account.socialAccountId === connectionId);
  const before = chosenAccounts().find((account) => account.platform === platform && account.customerId === customerId);
  await noteLastLogin(getDb(), { workspaceId: activeWorkspaceId(), customerId }, before?.socialAccountId);
  const saved = await saveAdAccount(platform, { customerId, socialAccountId: connectionId, profileId, currency, timeZone }, readWith);
  // After the answer: Madison takes the rules of the ad account that are its own, and makes them when there are none. The scheduler tries
  // again on a failure. It never undoes the choice. Its alerts can be there from before, with other settings than it starts with now.
  const started = await startRulesAfterChoice({ platform, customerId, picked: true, usual, isNew });
  if (started) keepAfterAnswer(started.done);
  if (isNew && !started?.ordered)
    keepAfterAnswer((started?.done ?? Promise.resolve()).then(() => followUpRules({ platform, customerId }, { isNew })));
  return saved;
}

/**
 * The try goes on after the answer. In the cloud the web app is a Worker, which stops the work of a request once it has answered:
 * `after` hands the try to the Worker's `waitUntil`, and the cloud has no hourly try of its own. Outside a request (a test, a
 * script) `after` throws, and the try runs on as it is. `done` never fails.
 */
function keepAfterAnswer(done: Promise<void>): void {
  try {
    after(done);
  } catch {
    // Not in a request: nothing holds the try back.
  }
}

/**
 * An owner just gave Madison the right to change ads and rules at Zernio: the rules that a try before could not make are tried again
 * now, after the answer, so that the page does not ask for a right that Madison has. Then the hourly check reads them: at once when none
 * ended in this hour, else once more that day (`queueFirstCheck`). The hourly rules that were left out get their tries again too.
 * A suspended workspace throws, as at the choice.
 */
export async function tryFailedRulesAgain(): Promise<void> {
  await requireActiveWorkspace();
  for (const { platform, customerId, state } of await readRulesStatus()) {
    if (state === 'ready') await tryLeftOutRulesAgain(getDb(), { workspaceId: activeWorkspaceId(), customerId, now: new Date() });
    if (state !== 'failed') continue;
    const started = await startRulesAfterChoice({ platform, customerId, check: true });
    if (started && !started.ordered) keepAfterAnswer(started.done.then(() => followUpRules({ platform, customerId }, { check: true })));
  }
}

/** Stops the work on the ad account of a platform. Its connection in Zernio stays. */
export const forgetAdAccount = (platform: MadisonPlatform): Promise<SavedAdAccount> => removeAdAccount(platform);
