import { after } from 'next/server';
import { z } from 'zod';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import { getDb } from '../../db';
import { envZernioKey, ZernioApiError } from '../../zernio-api';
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
import { requestSweep } from '../services/request-sweep';
import { noteOwnAlerts } from '../services/update-own-alerts';
import { requireActiveWorkspace } from '../workspace-active';
import type { ZernioSource } from '../workspace-chat-rpc';
import { workspaceContext } from '../workspace-context';
import { changeWorkspaceSettings, withoutSettingsAdAccount, withSettingsAdAccount } from '../workspace-settings-write';
import { isReadyToChoose, isUsable, type AdAccountChoice, type MissingAdAccounts } from './connect-contract';
import type { AdsConnection } from './contract';
import { readZernioSource } from '../zernio-login/known-workspace';
import { type LockingDb, takeLoginLock } from '../zernio-login/lock';
import { sameSource } from '../zernio-login/zernio-source';
import { adAccountsOf, PAGE, pagination, pages, rememberAdAccountName } from './ad-account-list';
import { lookForAlertsBehind, withRulesTimes } from './check-settings';
import { withNotedSpend } from './follow-spend';
import { adoptRulesAfterChoice, readRulesStatus, startRulesAfterChoice } from './setup-rules';
import { chosenAccounts } from './setup-access';
import { wasSetupDone } from './setup-done';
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

/**
 * Every ad account that the key reaches on one platform, for the person to pick from. A connection that gives no list, such as one
 * whose login has ended, does not hide the ad accounts of the others: the list fails only when it would be empty.
 */
export function readAdAccountList(platform: MadisonPlatform): Promise<{ adAccounts: AdAccountChoice[]; missing: MissingAdAccounts }> {
  return ask(async (zernio) => {
    let missing: MissingAdAccounts = null;
    const cut = () => {
      missing = 'some';
    };
    const connections = await pages(
      (cursor) => zernio.get('/account-health', { platform: CONNECTION_PLATFORM[platform], limit: PAGE, cursor }, accountsSchema),
      cut,
    );
    // An ad account that two connections reach is listed once, with a connection that works.
    connections.sort((a, b) => Number(a.needsReconnect) - Number(b.needsReconnect));
    const found: AdAccountChoice[] = [];
    // One after the other: a key that reaches many connections must not meet Zernio's rate limit.
    let failure: unknown;
    for (const { id, needsReconnect } of connections) {
      try {
        const accounts = await adAccountsOf(zernio, platform, id, cut);
        found.push(...(needsReconnect ? accounts.map((account) => ({ ...account, loginEnded: true as const })) : accounts));
      } catch (error) {
        failure ??= error;
        const status = statusOf(error);
        logger.warn('[madison/setup] the ad accounts of a connection not read', { platform, status });
        if (needsReconnect && isOfOneConnection(status)) missing ??= 'ended';
        else missing = 'some';
        if (!isOfOneConnection(status)) break;
      }
    }
    if (failure && found.length === 0) throw failure;
    return {
      adAccounts: found.filter(({ customerId }, index) => found.findIndex((other) => other.customerId === customerId) === index),
      missing,
    };
  });
}

/** The same list, for a caller that takes what is there. */
export const listAdAccounts = async (platform: MadisonPlatform): Promise<AdAccountChoice[]> =>
  (await readAdAccountList(platform)).adAccounts;

/**
 * Whether the person has an ad account to choose, on a platform that is connected. One that Madison cannot work on, one behind a login
 * that has ended, and a list that Zernio does not give count as none: a login of an ad platform that does not work stops nobody.
 */
export async function hasAdAccountToChoose(ads: readonly Pick<AdsConnection, 'platform' | 'state'>[]): Promise<boolean> {
  const connected = ads.filter(({ state }) => state !== 'missing');
  const lists = await Promise.allSettled(connected.map(({ platform }) => listAdAccounts(platform)));
  return lists.some((list) => list.status === 'fulfilled' && list.value.some(isReadyToChoose));
}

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
    message: 'The Zernio connection changed meanwhile, so the ad account is not saved. Reload the page and choose again',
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
}: {
  platform: MadisonPlatform;
  connectionId: string;
  customerId: string;
}): Promise<SavedAdAccount> {
  // A choice makes Madison's own rules in Zernio (below).
  await requireActiveWorkspace();
  const readWith = cloudMode() ? null : await installSource();
  // The key that this process holds can be the one of before that login: read again, the ad account is of the login above.
  if (readWith) await loadZernioKey(getDb);
  const chosen = await ask(async (zernio) => {
    const connection = await zernio.get(`/accounts/${connectionId}/health`, {}, accountSchema);
    const account =
      connection.platform === CONNECTION_PLATFORM[platform]
        ? (await adAccountsOf(zernio, platform, connectionId)).find((one) => one.customerId === customerId)
        : undefined;
    return account && { ...account, profileId: connection.profileId };
  });
  if (!chosen)
    throw new ApiError({
      code: ErrorCodes.RESOURCE_NOT_FOUND,
      status: 404,
      message: 'Zernio has no such ad account on this connection',
      param: 'customerId',
    });
  const { currency, timeZone, profileId } = chosen;
  if (!isUsable(chosen) || !currency || !timeZone) {
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: 'Zernio does not know the currency or the time zone of this ad account yet. Try again in a few minutes.',
    });
  }
  rememberAdAccountName(platform, connectionId, customerId, chosen.name);
  const isNew = cloudMode() && !chosenAccounts().some((account) => account.customerId === customerId);
  const saved = await saveAdAccount(platform, { customerId, socialAccountId: connectionId, profileId, currency, timeZone }, readWith);
  // Madison knows its own rules from now on, and the page does not wait for the next hourly run. It never undoes the choice.
  await adoptRulesAfterChoice({ platform, customerId });
  // An ad account with none of Madison's rules gets them after the answer, in this process; the scheduler tries again on a failure.
  const started = await startRulesAfterChoice({ platform, customerId });
  if (started) keepAfterAnswer(started.done);
  // Its alerts can be there from before, with other settings than it starts with now.
  if (isNew) keepAfterAnswer((started?.done ?? Promise.resolve()).then(() => lookForAlertsBehind(customerId)));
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
 * ended in this hour, else at the next hour, as the page says. A suspended workspace throws, as at the choice.
 */
export async function tryFailedRulesAgain(): Promise<void> {
  await requireActiveWorkspace();
  for (const { platform, customerId, state } of await readRulesStatus()) {
    if (state !== 'failed') continue;
    const started = await startRulesAfterChoice({ platform, customerId });
    if (started) keepAfterAnswer(started.done.then(() => checkNewRules({ platform, customerId })));
  }
}

/**
 * Asks for one hourly check of an ad account whose rules were just made. The end of the set-up starts the first one, so there is none
 * before it. A check that runs, waits or ended in this hour is the answer itself, and no second one starts. Never throws.
 */
async function checkNewRules({ platform, customerId }: { platform: MadisonPlatform; customerId: string }): Promise<void> {
  try {
    const made = (await readRulesStatus()).some((rules) => rules.customerId === customerId && rules.state === 'ready');
    if (made && (await wasSetupDone())) await requestSweep({ kind: 'hourly', platform });
  } catch (error) {
    logger.warn('[setup] no check started for the new rules: the next hour runs it', { platform, error: String(error) });
  }
}

/** Stops the work on the ad account of a platform. Its connection in Zernio stays. */
export const forgetAdAccount = (platform: MadisonPlatform): Promise<SavedAdAccount> => removeAdAccount(platform);
