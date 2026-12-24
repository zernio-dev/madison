import { relayedWords } from '@madison/errors';
import { z } from 'zod';
import { logger } from '@madison/core/logger';
import { getDb } from '../../db';
import { activeCompanyConfig, activeWorkspaceId } from '../active-workspace';
import type { AgentLogin, ModelLogin } from '../agent-login';
import { MADISON_PLATFORMS, type MadisonPlatform } from '../config';
import { cloudMode } from '../install-mode';
import { readAgentState } from '../services/agent-client';
import { readCloudKeys } from './cloud-keys';
import { CLOUD_PROVIDER_KEYS } from './cloud-keys-contract';
import { type ZernioApi, ZernioApiError, zernioApiKey, zernioV2 } from '../../zernio-api';
import { adAccountName, knownAdAccountName } from './ad-account-list';
import { isLimitedKey } from './change-zernio-key';
import { isSetupComplete, needsAttention, type AdsConnection, type AdsState, type SetupStatus, type ZernioState } from './contract';
import { loginState, readModelState } from './model-state';

/** The ads connections of each platform, by Zernio's name for it. */
const ADS_PLATFORM: Record<MadisonPlatform, string> = { google: 'googleads', meta: 'metaads' };
/** The connections that the settings may name. Meta ads also go through the Facebook or Instagram login. */
const ADS_LOGINS: Record<MadisonPlatform, readonly string[]> = { google: ['googleads'], meta: ['metaads', 'facebook', 'instagram'] };
const TIMEOUT_MS = 10_000;
/** The set-up page opens after this, also when Zernio has not answered. */
const QUICK_MS = 3_000;

/**
 * How much a read of the set-up asks Zernio. `all`: the state of each login and the name of each ad account. `quick`: the first look of a
 * page that is empty until it has an answer: it waits 3 seconds at most, takes only the names that are known, and says when a read of
 * `all` has more (`later`, `checking`). `states`: no names, for a press that needs the states. `nothing`: for a press that needs none:
 * each login is `unknown`, which stops nobody.
 */
export type ZernioLook = 'all' | 'quick' | 'states' | 'nothing';

interface Call {
  route: string;
  from: number;
  /** Its time and how it ended. Missing while it is open. */
  end?: string;
}

/** The same client, which notes how long each call took: the route with no id, and never what was asked or answered. */
function timed(zernio: ZernioApi, calls: Call[]): ZernioApi {
  return {
    ...zernio,
    get: async (path, query, schema) => {
      const call: Call = { route: path.replace(/^\/accounts\/[^/]+/, '/accounts/:id'), from: Date.now() };
      calls.push(call);
      const end = (how: string) => {
        call.end = `${Date.now() - call.from} ms${how}`;
      };
      try {
        const answer = await zernio.get(path, query, schema);
        end('');
        return answer;
      } catch (error) {
        end(`, ${error instanceof ZernioApiError ? error.reason : 'failed'}`);
        throw error;
      }
    },
  };
}

const healthSchema = z.object({
  id: z.string(),
  platform: z.string(),
  username: z.string().nullish(),
  displayName: z.string().nullish(),
  needsReconnect: z.boolean(),
  issues: z.array(z.string()).default([]),
});
const healthPageSchema = z.object({ data: z.array(healthSchema) });
type Health = z.infer<typeof healthSchema>;

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Who watches what: only the accounts of this install's own settings, never the ones built into the code. */
const watchedAccount = (platform: MadisonPlatform) =>
  activeCompanyConfig().accounts?.find((account) => account.platform === platform) ?? null;

function adsConnection(
  platform: MadisonPlatform,
  state: AdsState,
  health: Health | null = null,
  chosenName: string | null = null,
): AdsConnection {
  return {
    platform,
    state,
    customerId: watchedAccount(platform)?.customerId ?? null,
    name: health ? health.displayName || health.username || null : null,
    adAccountName: chosenName,
    issues: (health?.issues ?? []).map((issue) => relayedWords(issue) ?? 'Zernio found a problem with this login. Look at it in Zernio.'),
  };
}

/** What a refusal says: a made-up or malformed id, or one that the key does not reach; or a key that may not read accounts. */
function refusedState(error: unknown): AdsState | null {
  if (!(error instanceof ZernioApiError)) return null;
  const { status, code } = error.details;
  // Zernio names its reason. A refusal without one is from something in between, such as a company proxy.
  if (!code) return null;
  if (status === 403) return 'no_access';
  return status === 400 || status === 404 ? 'not_found' : null;
}

async function readAds(zernio: ZernioApi, platform: MadisonPlatform, look: ZernioLook): Promise<AdsConnection> {
  const account = watchedAccount(platform);
  if (!account) {
    const { data } = await zernio.get('/account-health', { platform: ADS_PLATFORM[platform], limit: 1 }, healthPageSchema);
    return adsConnection(platform, data.length > 0 ? 'not_chosen' : 'missing');
  }
  const { socialAccountId, customerId } = account;
  try {
    const state = zernio.get(`/accounts/${encodeURIComponent(socialAccountId)}/health`, {}, healthSchema);
    // The name of the ad account is not in the settings: it is read from the list of the connection, and kept for some minutes. It is
    // asked for next to the state, not after it.
    const asked = look === 'all' ? adAccountName(zernio, platform, socialAccountId, customerId) : null;
    const health = await state;
    if (!ADS_LOGINS[platform].includes(health.platform)) return adsConnection(platform, 'not_found');
    // A login that ended cannot list its ad accounts.
    if (health.needsReconnect) return adsConnection(platform, 'reconnect', health);
    const chosenName = asked ? await asked : knownAdAccountName(platform, socialAccountId, customerId).name;
    return adsConnection(platform, 'connected', health, chosenName);
  } catch (error) {
    const state = refusedState(error);
    if (state) return adsConnection(platform, state);
    throw error;
  }
}

type AgentPart = Pick<SetupStatus, 'claude' | 'model' | 'modelNone' | 'claudeCode' | 'agentDown' | 'agentHasKey'>;
type Env = Record<string, string | undefined>;

/**
 * The model's login in a hosted Madison with many workspaces: the workspace's chosen provider and whether its API key is stored
 * (cloud-keys.ts). There is no agent service of the install to be down, and no subscription sign-in. A read that fails says
 * nothing, as an agent service that does not answer says nothing: it holds no step back.
 */
async function readCloudLogin(env: Env): Promise<AgentPart> {
  try {
    const { keys, model } = await readCloudKeys(getDb, env);
    const { state } = keys[CLOUD_PROVIDER_KEYS[model.provider]];
    const keyed = state === 'set';
    const runtime = model.provider;
    const login: ModelLogin =
      runtime === 'claude' ? { runtime, needed: !keyed } : { runtime, needed: !keyed, signedIn: keyed, how: keyed ? 'app_key' : null };
    const claude: AgentLogin | null =
      runtime === 'claude'
        ? { state: keyed ? 'ok' : 'needed', setup: 'computer', kind: 'api_key', setting: null, loginSource: keyed ? 'app' : null }
        : null;
    // Only the owner takes a key out. One that is stored and does not open is a fault.
    const none =
      state === 'none' && (await readModelState(getDb(), activeWorkspaceId(), { settings: env })) === 'none'
        ? { modelNone: true as const }
        : {};
    return { claude, model: login, ...none, claudeCode: null, agentDown: false, agentHasKey: null };
  } catch (error) {
    logger.warn('[madison/setup] the keys of the workspace not read', { error: reasonOf(error) });
    return { claude: null, claudeCode: null, agentDown: false, agentHasKey: null };
  }
}

/** The model's login: the agent service's on one install, the workspace's keys in the cloud. */
export const readModelLogin = (env: Env = process.env): Promise<AgentPart> => (cloudMode(env) ? readCloudLogin(env) : readAgent());

async function readAgent(): Promise<AgentPart> {
  try {
    const { login, claudeCode, zernioKey, model } = await readAgentState();
    const state = await loginState(getDb, activeWorkspaceId(), { claude: login, model });
    const none = state === 'none' ? { modelNone: true as const } : {};
    return { claude: login, model, ...none, claudeCode, agentDown: false, agentHasKey: zernioKey };
  } catch (error) {
    logger.warn('[madison/setup] agent service not read', { error: reasonOf(error) });
    return { claude: null, claudeCode: null, agentDown: true, agentHasKey: null };
  }
}

/** The model's login for the first look: with no answer in time it says nothing about the model, and that a full look has more. */
async function quickModelLogin(read: Promise<AgentPart>): Promise<AgentPart & Pick<SetupStatus, 'later'>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<AgentPart & Pick<SetupStatus, 'later'>>((resolve) => {
    timer = setTimeout(() => resolve({ claude: null, claudeCode: null, agentDown: false, agentHasKey: null, later: true }), QUICK_MS);
  });
  return Promise.race([read, late]).finally(() => clearTimeout(timer));
}

/** Whether the row of an ad account that works still waits for its name. */
function nameComesLater({ platform, state }: AdsConnection): boolean {
  const account = watchedAccount(platform);
  return state === 'connected' && account !== null && !knownAdAccountName(platform, account.socialAccountId, account.customerId).current;
}

async function readZernio(zernio: ZernioApi, look: ZernioLook): Promise<Pick<SetupStatus, 'zernio' | 'ads' | 'later'>> {
  let state: ZernioState = 'unknown';
  const ads = await Promise.all(
    MADISON_PLATFORMS.map(async (platform) => {
      try {
        const connection = await readAds(zernio, platform, look);
        if (state === 'unknown') state = 'connected';
        return connection;
      } catch (error) {
        if (look === 'quick' && error instanceof ZernioApiError && error.reason === 'timeout')
          return { ...adsConnection(platform, 'unknown'), checking: true as const };
        // A key that may not read accounts is no use while no ad account is chosen: it must be replaced, not waited for.
        const useless = isLimitedKey(error) && !activeCompanyConfig().accounts?.length;
        if (useless || (error instanceof ZernioApiError && error.details.status === 401)) state = 'wrong_key';
        else logger.warn('[madison/setup] ads connections not read', { platform, error: reasonOf(error) });
        return adsConnection(platform, 'unknown');
      }
    }),
  );
  const later = look === 'quick' && ads.some((connection) => connection.checking || nameComesLater(connection));
  return { zernio: state, ads, ...(later ? { later } : {}) };
}

/** The live state of each set-up step. Every read fails on its own: one that does not answer is `unknown`. */
export async function readSetup(env: Env = process.env, look: ZernioLook = 'all'): Promise<SetupStatus> {
  const key = zernioApiKey(env);
  const calls: Call[] = [];
  const notAsked = {
    zernio: key ? ('unknown' as const) : ('no_key' as const),
    ads: MADISON_PLATFORMS.map((platform) => adsConnection(platform, 'unknown')),
  };
  const client = key ? timed(zernioV2(key, env, { timeoutMs: look === 'quick' ? QUICK_MS : TIMEOUT_MS }), calls) : null;
  const login = readModelLogin(env);
  const [agent, zernio] = await Promise.all([
    look === 'quick' ? quickModelLogin(login) : login,
    client && look !== 'nothing' ? readZernio(client, look) : notAsked,
  ]);
  if (calls.length > 0)
    logger.info('[madison/setup] the calls to Zernio', {
      look,
      calls: calls.map(({ route, from, end }) => `${route} ${end ?? `${Date.now() - from} ms, still open`}`),
    });
  const status = { ...agent, ...zernio };
  return { ...status, complete: isSetupComplete(status), attention: needsAttention(status) };
}
