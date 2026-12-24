import type { AgentLogin, ModelLogin } from '../agent-login';
import type { MadisonPlatform } from '../config';
import type { SetupStory } from './story';

/** Zernio with the key of this install. `unknown`: no clear answer, for example with no network. */
export type ZernioState = 'connected' | 'no_key' | 'wrong_key' | 'unknown';

/**
 * The ad account of one platform that Madison works on.
 * `connected`: Zernio has its connection, and the login of the connection works.
 * `reconnect`: the ad platform ended that login, so a person must connect it again.
 * `not_found`: the settings name a connection that this key does not reach.
 * `not_chosen`: Zernio has a connection of this platform, but the settings name no ad account.
 * `missing`: neither.
 * `no_access`: the settings name an ad account, and the key may not read accounts. It can still read ads.
 */
export type AdsState = 'connected' | 'reconnect' | 'not_found' | 'not_chosen' | 'missing' | 'no_access' | 'unknown';

export interface AdsConnection {
  platform: MadisonPlatform;
  state: AdsState;
  /** The ad platform's id of the ad account, when the settings name one. */
  customerId: string | null;
  /** The connection's name in Zernio: the login that reaches the ad account. */
  name: string | null;
  /** The name of the chosen ad account, as Zernio lists it. Null when it is not known (the page then shows the connection's name). */
  adAccountName: string | null;
  /** What Zernio says needs attention. A connection can work and have some. */
  issues: string[];
  /** With `unknown`: Zernio has not answered yet, and the next read waits for it. The page says "Checking", never a state. */
  checking?: true;
}

/** Claude Code as the agent service runs it: Madison installs it, and the person has nothing to do. */
export interface ClaudeCodeStatus {
  installed: boolean;
  /** Its version, such as 2.1.346. Null when it does not run. */
  version: string | null;
}

export interface SetupStatus {
  /** Null when the agent service gives no login state. */
  claude: AgentLogin | null;
  /**
   * The login that the install's runtime needs: Claude's, Codex's on a Codex install, or a Gemini key on a Gemini install, where
   * nothing new runs on Claude and no Claude login is needed. Missing when the agent service does not answer: then Claude's.
   */
  model?: ModelLogin;
  /**
   * There is no model, and nothing is wrong: this Madison never had one, or the owner of a hosted workspace has no key of it stored. The
   * checks run without it; its reviews, chats and routines wait for one. Only a clear answer. A login or key that is refused or was lost has
   * no `modelNone`: a person must repair it.
   */
  modelNone?: true;
  /** Null when the agent service does not say (it is down, or from before the field). */
  claudeCode: ClaudeCodeStatus | null;
  /** The agent service did not answer. */
  agentDown: boolean;
  /** Whether the agent service has a Zernio key, which the agent's tools and the Ads tab need. Null when it does not say. */
  agentHasKey: boolean | null;
  zernio: ZernioState;
  ads: AdsConnection[];
  /** A quick read that did not wait for all of Zernio: the full read comes right after it (readSetup). */
  later?: true;
  /** Nothing is known to be missing. One ad platform is enough. */
  complete: boolean;
  /**
   * A person must do something: a step is missing, an ad account of the settings does not work or has issues in Zernio, or the
   * agent service is down or has no Zernio key.
   */
  attention: boolean;
}

/**
 * Where the Zernio key of this install comes from, with no more of it than its last 4 characters.
 * `env`: a setting of the process, which always wins. `stored`: typed in the page. `unreadable`: stored, but sealed with
 * another MADISON_SECRET_KEY, so a person must type it again. `none`: no key yet. On a self-hosted install also `login`: the owner's
 * Zernio login in place of a key, and `reconnect`: that login ended, and the owner must connect again.
 */
export interface ZernioKeyStatus {
  source: 'env' | 'stored' | 'unreadable' | 'none' | 'login' | 'reconnect';
  /** The settings have a second key (`ZERNIO_RULES_API_KEY`), and with it nobody can connect with a Zernio login. */
  noLogin?: true;
  /** `unreadable`, and the owner of the install does not open either: only the old MADISON_SECRET_KEY, or a key in the settings, helps. */
  needsOldSecret?: true;
  last4: string | null;
  /** Whether a key can be typed in the page: there is a good MADISON_SECRET_KEY to seal it with. */
  canStore: boolean;
}

/**
 * The company's name in madison.yaml. `asksName`: the file still has the example company of examples/company, so the first-run page asks
 * for the name. It never asks twice: the name that a person gave is not the example's.
 */
export interface CompanyStatus {
  name: string | null;
  asksName: boolean;
}

/**
 * The data of an earlier Madison that `scripts/setup --web` found and kept. Only setup deletes it: it waits in the terminal and
 * asks the web app for the person's choice. `setupWaits`: setup asked in the last seconds. `choice`: what the person chose, once.
 */
export interface EarlierData {
  setupWaits: boolean;
  choice: 'keep' | 'fresh' | null;
}

/**
 * When the scheduler runs each sweep next, as ISO times, from `schedules` of madison.yaml: the hourly checks, the daily report and
 * the weekly report. Null for a sweep that is `off`. `timeZone`: the zone that the schedules are read in.
 */
export interface NextRuns {
  hourly: string | null;
  daily: string | null;
  weekly: string | null;
  timeZone: string;
}

/**
 * What the page gets. `zernioKey` is null when the database does not say, and `company` when the settings are not read.
 * `earlierData` is null when setup kept no earlier data in this run. `story` (the step of the first-run page) is null when the
 * database does not say, and `nextRuns` when the schedules are not read.
 */
export type SetupAnswer = SetupStatus & {
  /**
   * A workspace of the hosted Madison with many workspaces: its keys and model are the workspace's (Settings), and an ad platform is
   * connected in Zernio, not from this page. Missing on one install.
   */
  cloud?: true;
  zernioKey: ZernioKeyStatus | null;
  company: CompanyStatus | null;
  earlierData: EarlierData | null;
  story: SetupStory | null;
  /** On the last step: each ad account had its first check already. Missing when not, and when the database does not say. */
  checked?: true;
  nextRuns: NextRuns | null;
};

type Steps = Pick<SetupStatus, 'claude' | 'model' | 'modelNone' | 'agentDown' | 'agentHasKey' | 'zernio' | 'ads'>;

/** Whether the install's runtime has no login: Claude's, Codex's, or a Gemini key, whichever runs. Only a clear answer. */
export const loginNeeded = ({ claude, model }: Pick<SetupStatus, 'claude' | 'model'>): boolean =>
  model && model.runtime !== 'claude' ? model.needed : claude?.state === 'needed';

/** Whether the install's runtime has its login: only a clear answer. Neither this nor `loginNeeded` holds while the agent service does not say. */
export const hasModel = ({ claude, model }: Pick<SetupStatus, 'claude' | 'model'>): boolean =>
  model && model.runtime !== 'claude' ? model.signedIn && !model.needed : claude?.state === 'ok';

/** Whether the login is needed because there is none at all: not one that is refused, nor a fault that a login does not repair. */
export const hasNoLogin = ({ claude, model }: Pick<SetupStatus, 'claude' | 'model'>): boolean => {
  if (!loginNeeded({ claude, model })) return false;
  if (model?.runtime === 'codex') return !model.refused && !model.endpointKeyMissing && !model.programMissing;
  return model?.runtime === 'gemini' || claude?.kind === null;
};

/** An ad account is chosen in the settings, and it works or Madison cannot check it now. The set-up page's rule too (story.ts). */
export const hasWorkingAdAccount = (ads: Steps['ads']): boolean =>
  ads.some(({ customerId, state }) => customerId !== null && (state === 'connected' || state === 'no_access' || state === 'unknown'));

/**
 * What stops Madison, as far as it is known. A read with no clear answer stops nothing, and neither does an agent service
 * that restarts: they must not hide the app. No ad account chosen stops it, also while Zernio does not answer.
 */
export function isSetupComplete({ claude, model, zernio, ads }: Pick<Steps, 'claude' | 'model' | 'zernio' | 'ads'>): boolean {
  if (loginNeeded({ claude, model })) return false;
  if (zernio === 'no_key' || zernio === 'wrong_key') return false;
  return hasWorkingAdAccount(ads);
}

/**
 * A person must do something. Also a chosen ad account that works but has issues in Zernio: the page shows it as "Needs attention"
 * (connection-text.ts), so the nav mark and the banner say so too. Such issues do not stop Madison (isSetupComplete).
 */
export const needsAttention = (steps: Steps): boolean => settingsNeedAttention(steps) || accountsNeedAttention(steps);

const keyMissing = (zernio: ZernioState): boolean => zernio === 'no_key' || zernio === 'wrong_key';

/** The part of `needsAttention` that a person fixes in Settings: the agent service, the model's login, the Zernio key. With no model yet nothing is broken. */
export const settingsNeedAttention = ({ agentDown, agentHasKey, claude, model, modelNone, zernio }: Omit<Steps, 'ads'>): boolean =>
  agentDown || agentHasKey === false || (loginNeeded({ claude, model }) && !modelNone) || keyMissing(zernio);

/** The other part, for the Ad accounts page. With no key that works the page can do nothing: that is one for Settings. */
export const accountsNeedAttention = ({ zernio, ads }: Pick<Steps, 'zernio' | 'ads'>): boolean =>
  !keyMissing(zernio) &&
  (!hasWorkingAdAccount(ads) ||
    ads.some(({ state }) => state === 'reconnect' || state === 'not_found') ||
    ads.some(({ state, customerId, issues }) => state === 'connected' && customerId !== null && issues.length > 0));

/** Every step answered, and nothing is missing: more than `complete`, which lets a read with no answer pass. */
export const isSetupProven = ({ claude, model, agentHasKey, zernio, ads }: Omit<Steps, 'agentDown'>): boolean =>
  (model && model.runtime !== 'claude' ? model.signedIn : claude?.state === 'ok') &&
  agentHasKey !== false &&
  zernio === 'connected' &&
  ads.some(({ state }) => state === 'connected' || state === 'no_access');
