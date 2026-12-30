/**
 * The keys of a hosted workspace (MADISON_MODE=cloud) as the Settings page shows them: the Zernio API key and the
 * API keys of the model providers. The page gets whether each is set and its last 4 characters, never a key. This file imports
 * nothing, so the browser loads it too.
 */

export const CLOUD_KEY_NAMES = ['zernio', 'anthropic', 'openai', 'gemini'] as const;
export type CloudKeyName = (typeof CLOUD_KEY_NAMES)[number];
/** The keys that pay for a model. */
export type ModelKeyName = Exclude<CloudKeyName, 'zernio'>;

export const CLOUD_KEY_LABELS: Record<CloudKeyName, string> = {
  zernio: 'Zernio API key',
  anthropic: 'Anthropic API key',
  openai: 'OpenAI API key',
  gemini: 'Gemini API key',
};

/** The provider's name, as the cloud's refusal without a key names it ("Madison has no Anthropic API key yet."). */
export const CLOUD_KEY_PROVIDERS: Record<CloudKeyName, string> = {
  zernio: 'Zernio',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Gemini',
};

/**
 * The providers that a hosted workspace may run on: each with its API key only. No subscription sign-in and no custom endpoint
 * (it would send the cloud's model calls to any host): an allow list. The names are the agent's (`MADISON_PROVIDER`): OpenAI
 * runs through Codex, so its provider is `codex`.
 */
export const CLOUD_PROVIDERS = ['claude', 'codex', 'gemini'] as const;
export type CloudProvider = (typeof CLOUD_PROVIDERS)[number];

export const CLOUD_PROVIDER_LABELS: Record<CloudProvider, string> = { claude: 'Claude', codex: 'OpenAI', gemini: 'Gemini' };

/** The key that each provider's calls use. */
export const CLOUD_PROVIDER_KEYS: Record<CloudProvider, ModelKeyName> = { claude: 'anthropic', codex: 'openai', gemini: 'gemini' };

/**
 * A model id that a hosted workspace may choose: letters, digits and . _ - , one rule for every provider (Gemini's model calls
 * carry the id in the path, where the cloud's hook takes no / or :; so no OpenAI fine-tune id with : either), and not the start of
 * an API key (sk-, sk_, AIza, AQ.): a key pasted in the wrong field would be kept unsealed and shown. A prefix check only: a key of
 * another form can still pass.
 */
export const isCloudModelId = (value: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value) && !/^(sk[-_]|AIza|AQ\.)/i.test(value);

/** The model a workspace runs on. `model` null: the provider's own default model. */
export interface CloudModel {
  provider: CloudProvider;
  model: string | null;
}

/**
 * One key. `set`: stored and it opens. `unreadable`: stored, but sealed with another MADISON_SECRET_KEY (paste it again).
 * `none`: no key. `last4`: the last 4 characters of a stored key, else null.
 */
export interface CloudKeyState {
  state: 'set' | 'unreadable' | 'none';
  last4: string | null;
  /** The provider did not take the last call with this key: it refused the key, or the account has no credit left. Only for an owner. */
  lastCall?: 'refused' | 'credit';
}

/**
 * The right that Madison needs for its alerts, in the words of Zernio's page. It says what is needed and not what to press: the page starts
 * "Ads" at "Read" for one Madison and at "Read and write" for another. Every text that names the right takes the words from here.
 */
export const ZERNIO_NEEDS_WRITE = '“Ads” and “Accounts and profiles” need “Read and write” in Zernio';
export const ZERNIO_KEEPS_ALL = 'leave “Ads” and “Accounts and profiles” on';
/** For a person who was at Zernio's page, or goes there now. */
export const ZERNIO_FOR_ALERTS = `For alerts, ${ZERNIO_NEEDS_WRITE}.`;
/** What to choose on Zernio's page. Both are needed, and either can be the missing one. */
export const TO_ALLOW = 'To allow changes, choose “Read and write” for “Ads” and “Accounts and profiles” in Zernio.';
/** Why a login may only read, when it is a choice in Madison (`readOnlyChosen`). */
export const OWNER_VIEWS_ONLY = 'Madison can still only view your ads, because the owner chose “View only” in Settings.';

/** Where "Connect Zernio" starts, and where the person lands after Zernio's page. */
export const ZERNIO_CONNECT_PATHS = {
  setup: '/setup',
  settings: '/settings',
  monitoring: '/',
  rules: '/rules',
  chat: '/chat',
  brain: '/brain',
  accounts: '/ad-accounts',
} as const;
export type ZernioConnectFrom = keyof typeof ZERNIO_CONNECT_PATHS;
/** The page of the app that this address is under: a person who goes to Zernio from there comes back to it. */
export const zernioConnectFromOf = (path: string): ZernioConnectFrom =>
  (Object.entries(ZERNIO_CONNECT_PATHS) as [ZernioConnectFrom, string][]).find(
    ([, page]) => page !== '/' && (path === page || path.startsWith(`${page}/`)),
  )?.[0] ?? 'monitoring';
/**
 * What the person pressed. `allow`: "Allow changes". `read-only`: "Change to read only", which asks Zernio only for reading. `connect`: any
 * other button; it asks for everything, but for reading only while "Read only" is chosen in Settings.
 */
export const ZERNIO_CONNECT_WISHES = ['connect', 'allow', 'read-only'] as const;
export type ZernioConnectWish = (typeof ZERNIO_CONNECT_WISHES)[number];

/**
 * What came of it, as the address of that page says it (`?zernio=<result>`). The first seven are the outcomes of `connectZernioLogin`
 * (zernio-login/connect.ts). `denied`: the person said no at Zernio. `expired`: it took too long, or it started in another browser.
 * `other-account`: a login that went on to connect the workspace came back with another account of Zernio. `renewed`: a login that was
 * stored in place of one of the same Zernio workspace. `still-read-only`: the same, and neither may change ads. `now-may-write` and
 * `now-read-only`: the same, and the right came or went.
 */
export const ZERNIO_CONNECT_RESULTS = [
  'stored',
  'kept',
  'kept-may-write',
  'kept-read-only',
  'kept-key',
  'no-ads',
  'other-workspace',
  'denied',
  'expired',
  'failed',
  'not-saved',
  'not-owner',
  'other-account',
  'renewed',
  'still-read-only',
  'now-may-write',
  'now-read-only',
] as const;
export type ZernioConnectResult = (typeof ZERNIO_CONNECT_RESULTS)[number];

/** The Zernio login of the workspace, which its Zernio calls use before the API key. Never a token. */
export interface CloudZernioLogin {
  /** `reconnect`: it ended, and a person must connect again. `unavailable`: Madison cannot use it now, and tries again. */
  state: 'none' | 'connected' | 'reconnect' | 'unavailable';
  /** The name of the workspace at Zernio. */
  workspaceName: string | null;
  /** Whether the person allowed changes in accounts and ads. */
  mayWrite: boolean;
  /** An owner chose "Read only" in Settings. */
  readOnlyChosen: boolean;
  /** This person closed the bar about the missing right, for this login or this choice. */
  barClosed: boolean;
  /** Who connected it (the user id in Madison): the login lives as long as this person keeps Madison at Zernio. */
  connectedBy: string | null;
}

export interface CloudKeys {
  keys: Record<CloudKeyName, CloudKeyState>;
  /** Missing where a workspace has no Zernio login and cannot make one: people sign in with Google only (`MADISON_SIGN_IN`). */
  zernioLogin?: CloudZernioLogin;
  /** The model that chats and jobs run on (Claude by default). */
  model: CloudModel;
  /** Whether a key can be saved: there is a good MADISON_SECRET_KEY to seal it with. */
  canStore: boolean;
  /** Whether the person may change the keys: an owner of the workspace. Others see the state only. */
  canChange: boolean;
}

/** Whether the workspace can call Zernio: its login decides when it has one, else its API key. */
export const hasZernioAccess = ({ keys, zernioLogin }: Pick<CloudKeys, 'keys' | 'zernioLogin'>): boolean =>
  zernioLogin && zernioLogin.state !== 'none' ? zernioLogin.state !== 'reconnect' : keys.zernio.state === 'set';
