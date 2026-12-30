import { initialsPicture } from './avatar';

/** The control routes of the fake Zernio API (.github/fake-zernio/server.mjs). It answers on this computer as well as in the compose network. */
const FAKE = process.env.FAKE_ZERNIO_URL ?? 'http://127.0.0.1:4010';

export const KEY = process.env.FAKE_ZERNIO_KEY ?? '';
if (!KEY) throw new Error('FAKE_ZERNIO_KEY is not set');
export const PERSON = 'Example Person';
export const PERSON_EMAIL = 'example.person@example.test';
/** A made-up profile picture: a coloured square with the letters EP, made by the suite (e2e/lib/avatar.ts), inline: no real host is asked. Zernio calls the field `image`. */
export const PERSON_IMAGE = initialsPicture('EP');

const READS = new Set(['log', 'connects', 'automations', 'ad-changes', 'logins']);

async function control(path: string, body?: unknown): Promise<unknown> {
  // A kept-alive connection that the fake closed meanwhile fails once with "other side closed": a second try uses a new one.
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`${FAKE}/__control/${path}`, {
        method: body === undefined && READS.has(path) ? 'GET' : 'POST',
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: { connection: 'close' },
      });
      if (!response.ok) throw new Error(`The fake Zernio API answered ${response.status} to ${path}`);
      return await response.json();
    } catch (error) {
      if (attempt >= 3) throw error;
    }
  }
}

export const GOOGLE_CONNECTION = '0000000000000000000000a1';
export const META_CONNECTION = '0000000000000000000000b1';

export interface FakeAdAccount {
  id: string;
  name: string | null;
  businessName?: string | null;
  currency?: string | null;
  timezone?: string | null;
}
export interface Billing {
  reason: 'free_tier_exceeded' | 'card_verification_required' | 'workspace_billing_required' | 'enterprise_required';
  /** The person may change the billing of the Zernio workspace. False: they ask its owner. */
  mayChange: boolean;
  at: 'start' | 'return';
  freeAccounts?: number;
}
export interface Scenario {
  keys?: Record<string, string | { name: string; email?: string; image?: string } | null> | null;
  down?: boolean;
  delayMs?: number;
  connections?: { id: string; platform: 'googleads' | 'metaads'; displayName?: string; needsReconnect?: boolean }[] | null;
  adAccounts?: Record<string, FakeAdAccount[]> | null;
  keep?: boolean;
  /**
   * How the fake's login page ends a login that Madison started: `denied`, or a code of Zernio, sends the person back with an error. `same`:
   * the login of a connection that ended, which works again. Not set: connected, as a new connection.
   */
  connectLogin?: 'connected' | 'same' | 'denied' | { code: string; message: string };
  /** The ad accounts of a new connection, in parts: each is there `afterMs` after Madison first asks for the list. []: none, ever. */
  newAdAccounts?: { afterMs: number; adAccounts: FakeAdAccount[] }[] | null;
  /** The next answers of `POST /v2/connections`, each used once: a refusal (`status`), or a wait before the login opens. */
  nextConnects?: { delayMs?: number; status?: number; code?: string; message?: string; details?: Record<string, unknown> }[];
  /** A Zernio account that has no profile yet. `refused`: and Zernio does not let Madison make one. */
  noProfile?: boolean | 'refused';
  /** Who is at Zernio's page of "Log in with Zernio", and what they say there. Not set: `PERSON`, who allows all. */
  login?: { person: string; workspace?: string; readOnly?: boolean; refuse?: boolean; accessSeconds?: number } | null;
  /** Zernio refuses a login of an ad platform for its billing, at its start or after it (.github/fake-zernio/billing.mjs). */
  billing?: Billing | null;
  /** The rules that people made in Zernio (`GET /v2/automations`). */
  userRules?: Record<string, unknown>[] | null;
  /** What the v1 lists of campaigns, ad sets and ads give, by ad account id (the form picks from them by name). */
  adObjects?: Record<
    string,
    {
      campaigns?: { id: string; name: string }[];
      adSets?: { id: string; name: string; campaignId?: string }[];
      ads?: { id: string; name: string; adSetId?: string; campaignId?: string }[];
    }
  > | null;
  /** The next write to `/v2/automations` is refused with a 400 in the error shape of v2. The refusal is used once. */
  refuseNextWrite?: { message: string; code?: string; param?: string | null; issues?: { path: string; message: string }[] } | null;
  /** The next that many `POST /api/v1/ads/rules` (a rule of Madison that it makes) are refused with a 400. */
  refuseRuleCreates?: number;
  /** The storage refuses the first upload of the file with this name. */
  uploadFails?: string | null;
}

export const fake = {
  reset: () => control('reset', {}),
  /** Merges into what the fake says now. */
  scenario: (scenario: Scenario) => control('scenario', scenario),
  /** Every "Log in with Zernio" login ends at Zernio. */
  endLogins: () => control('end-logins', {}),
  /** The logins that are open at Zernio, and the tokens that Madison ended there, in order. */
  logins: async () => (await control('logins')) as { open: number; ended: string[] },
  log: async () => ((await control('log')) as { requests: string[] }).requests,
  /** The bodies of `POST /v2/connections` that Madison sent. */
  connects: async () => ((await control('connects')) as { connects: Record<string, unknown>[] }).connects,
  /** The rules in the fake's store (`/v2/automations`), as the Rules page left them. */
  automations: async () => ((await control('automations')) as { automations: Record<string, unknown>[] }).automations,
  /** The ad changes that Madison staged through the MCP server of Zernio's API v2, decided or not. */
  adChanges: async () => ((await control('ad-changes')) as { adChanges: { id: string; status: string }[] }).adChanges,
  /** Ends the write of the oldest new ad that runs at Zernio: done, or failed because its turn did not come. */
  endAdJob: ({ fails = false } = {}) => control('end-ad-job', { fails }),
};

/** `count` ad accounts with made-up names. */
export function adAccounts(
  count: number,
  {
    platform = 'google',
    name = (n: number) => `Example account ${n}`,
  }: { platform?: 'google' | 'meta'; name?: (n: number) => string } = {},
): FakeAdAccount[] {
  return Array.from({ length: count }, (_, index) => ({
    id: platform === 'google' ? String(2000000000 + index).replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3') : `act_${1000000 + index}`,
    name: name(index + 1),
    businessName: 'Example Co',
    currency: 'USD',
    timezone: 'America/New_York',
  }));
}

/** The usual world: one Google connection with two ad accounts, one Meta connection with one. Rules are kept, so the page reads back what Madison made. */
export const usual = (): Scenario => ({
  keep: true,
  keys: { [KEY]: { name: PERSON, email: PERSON_EMAIL, image: PERSON_IMAGE } },
  connections: [
    { id: GOOGLE_CONNECTION, platform: 'googleads', displayName: 'Example Google login' },
    { id: META_CONNECTION, platform: 'metaads', displayName: 'Example Meta login' },
  ],
  adAccounts: {
    [GOOGLE_CONNECTION]: [
      { id: '123-456-7890', name: 'Example Shop', businessName: 'Example Co', currency: 'USD', timezone: 'America/New_York' },
      { id: '987-654-3210', name: 'Example Outlet', businessName: 'Example Co', currency: 'EUR', timezone: 'Europe/Berlin' },
    ],
    [META_CONNECTION]: [
      { id: 'act_5550001', name: 'Example Meta Shop', businessName: 'Example Co', currency: 'USD', timezone: 'America/New_York' },
    ],
  },
});

/** A second key that the fake takes, of another person. */
export const SECOND_KEY = 'second-zernio-api-key-0002';
export const SECOND_PERSON = 'Another Person';
/** A key that no Zernio knows (long enough to look like one). */
export const UNKNOWN_KEY = 'a-key-that-zernio-does-not-know-0003';
export const BOTH_KEYS = {
  [KEY]: { name: PERSON, email: PERSON_EMAIL, image: PERSON_IMAGE },
  [SECOND_KEY]: { name: SECOND_PERSON, email: 'another.person@example.test' },
};
export const both = (): Scenario => ({ keys: BOTH_KEYS });
export const ONLY_FIRST_KEY = { [KEY]: { name: PERSON, email: PERSON_EMAIL, image: PERSON_IMAGE } };
