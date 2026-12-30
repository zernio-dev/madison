/**
 * A stand-in for Zernio's API for the compose check (.github/workflows/compose.yml): an account that is connected, has
 * Madison's campaign status automation, and has no campaigns, changes or rules. It answers the reads of an hourly sweep
 * and of the set-up page, and takes the writes of `sync-rules`, but keeps none of them. It refuses everything else, so a new
 * read fails the check until it is added here. `POST /mcp` is a small Zernio MCP server with one tool, and `POST /v2/mcp` the one of
 * API v2, whose `call_operation` stages an ad change (`updateCampaign`, `createAdAccountAd`): `/v2/ads/changes` lists it, and confirms or discards
 * it. The confirm of a new ad is a job (`/v2/jobs`), which runs until `POST /__control/end-ad-job`. With KEY set, the fake takes that key only.
 *
 * The browser suite (e2e/) changes what the fake says through `/__control/*`, which needs no key: `POST /__control/reset`, `POST
 * /__control/scenario` with a JSON object (see `SCENARIO` below), `GET /__control/log` (the requests, one line each), `GET /__control/automations` (the store of rules), and
 * `GET /__control/ad-changes` (the staged ad changes), `GET /__control/connects` (the bodies of the connect calls) and `GET
 * /__control/logins` (how many logins are open, and the tokens that Madison ended). Names in it are made up.
 *
 *   node .github/fake-zernio/server.mjs   # 127.0.0.1:4010, or HOST and PORT
 */
import { createServer } from 'node:http';
import { refusedReturn, refusedStart } from './billing.mjs';
import { authorize, endLogins, loginOf, loginsNow, oauth, ownerOf, profileOf, resetOAuth } from './oauth.mjs';

// The first sweep adopts the automation by this name, one per platform, and knows it by id after that (packages/core/madison/rules).
const STATUS_AUTOMATIONS = ['Google', 'Meta'].map((platform) => ({
  id: `status-${platform.toLowerCase()}`,
  name: `10 - (${platform}) Campaign status changed`,
  status: 'active',
  steps: [],
}));

// The connections of the two accounts that .github/compose-check/accounts.yaml chooses, as v2 gives them.
const PROFILE_ID = '000000000000000000000002';
const CONNECTIONS = [
  ['000000000000000000000001', 'googleads'],
  ['000000000000000000000003', 'metaads'],
].map(([id, platform]) => ({
  id,
  platform,
  profileId: PROFILE_ID,
  username: null,
  displayName: `Example ${platform}`,
  needsReconnect: false,
  issues: [],
}));

/** A made-up profile picture (one pixel, inline: no real host is asked). Zernio calls the field `image` in `GET /api/v1/users/me`. */
const AVATAR = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const ANSWERS = {
  '/health': { ok: true },
  '/api/v1/ads/insights': { data: [] },
  '/api/v1/ads/activity': { data: [] },
  '/api/v1/ads/accounts/live': { campaigns: [], adSets: [] },
  '/api/v1/automations': { automations: STATUS_AUTOMATIONS, nextCursor: null },
  ...Object.fromEntries(STATUS_AUTOMATIONS.map(({ id }) => [`/api/v1/automations/${id}/checks`, { checks: [], nextCursor: null }])),
  '/api/v1/ads/rules': { rules: [] },
  '/api/v1/ads/rules/hourly-windows': { hourlyWindows: false },
  '/api/v1/ads/rules/alerts': { alerts: [], nextCursor: null },
  '/v2/account-health': { data: CONNECTIONS },
  // The rules that people made in Zernio, and what rules changed. None.
  '/v2/automations': { data: [], pagination: { nextCursor: null } },
  '/v2/automations/actions': { data: [], pagination: { nextCursor: null } },
  // The name that Madison shows for the owner of a self-hosted install: the person of the key (packages/core/madison/setup/owner-name.ts). A made-up one.
  '/api/v1/users/me': { name: 'Example Person', image: AVATAR },
  ...Object.fromEntries(CONNECTIONS.map((connection) => [`/v2/accounts/${connection.id}/health`, connection])),
};

const HOURLY_WINDOW = /"window":"(last_complete_hour|last_3h|today_so_far)"/;
let rulesMade = 0;
/** The status and body for a write of `sync-rules`; undefined for any other. An ad rule with an hourly window is refused, as Zernio refuses it here. */
function write({ method, pathname, text }) {
  if (method === 'PATCH' && STATUS_AUTOMATIONS.some(({ id }) => pathname === `/api/v1/automations/${id}`)) return [200, {}];
  if (method !== 'POST' || pathname !== '/api/v1/ads/rules') return undefined;
  return HOURLY_WINDOW.test(text)
    ? [400, { error: 'Hourly windows are not available on this ad account yet' }]
    : [201, { rule: { id: `rule-${++rulesMade}` } }];
}

/**
 * What the browser suite can change (`POST /__control/scenario`; `reset` puts back the first values):
 *   keys         { "<key>": "<name of the person>" | { name, email, image } | null }: the keys that Zernio takes, and who they belong to. Not set:
 *                the KEY of the environment, or any key.
 *   down         true: every call but /health and /__control ends with no answer, as when Zernio is not there.
 *   delayMs      Every answer waits this long first.
 *   connections  [{ id, platform: 'googleads' | 'metaads', displayName, needsReconnect }]. Not set: the two of the compose check.
 *   adAccounts   { "<connection id>": [{ id, name, businessName, currency, timezone }] }. Not set: one for each of the two.
 *   connectLogin 'connected' (the first value) | 'same' | 'denied' | { code, message }, a failure with that code: how the fake's sign-in page (`/__login/<id>`, opened by the person's browser) ends. A
 *                connected one adds a new connection with one ad account, and sends the browser back to the `redirectUrl` that Madison gave. 'same':
 *                the person took the login of a connection that ended, and it works again.
 *   newAdAccounts [{ afterMs, adAccounts }]: the ad accounts of a new connection of `connectLogin`, in parts, as Zernio gets them from the ad
 *                platform: each part is in the list so long after Madison first asks for it. [] is none, ever. Not set: one, at once.
 *   nextConnects [{ delayMs?, status?, code?, message?, details? }]: the next answers of `POST /v2/connections`, each used once. One with a
 *                `status` is a refusal in the error shape of v2; one without only waits `delayMs` and then opens the login. Not set: none.
 *   noProfile    true: `GET /v2/profiles` lists none, as for a Zernio account that has no profile yet, and `POST /v2/profiles` makes the one
 *                of the fake. 'refused': the same, and the call to make one answers 403. False: the one of the fake.
 *   userRules    [automation of Zernio's v2 API]. The rules of the store of `/v2/automations`: they replace what it holds now, as `GET /v2/automations`
 *                lists them. The store then takes the writes of the Rules page (create, change with `If-Match`, pause, activate, delete) and keeps them
 *                until `reset`. Not set: the store is empty. The rules that Madison makes with `/api/v1/ads/rules` (with `keep`) are in it too,
 *                with the same id, and stay when `userRules` replaces the rest: Zernio keeps both in one store.
 *   adObjects    { "<ad account id>": { campaigns: [{ id, name }], adSets: [{ id, name, campaignId }], ads: [{ id, name, adSetId, campaignId }] } }. What
 *                `GET /api/v1/ads/campaigns`, `/ads/ad-sets` and `/ads` list, for the pickers of the rule form. Not set: none.
 *   refuseNextWrite  { message, code?, param?, issues?: [{ path, message }] }: the next write to `/v2/automations` answers 400 with this, in the
 *                error shape of v2, and the value is gone after it. Not set: no refusal.
 *   keep         true: the rules and automations that Madison makes are kept and read back. False (as in the compose check): none are.
 *   login        { person, workspace?, readOnly?, refuse?, accessSeconds? }: who is at Zernio's page of "Log in with Zernio", and what they say
 *                (oauth.mjs). Not set: "Example Person", who allows all. `POST /__control/end-logins` ends every login.
 *   billing      { reason, mayChange, at, freeAccounts? }: Zernio refuses a login of an ad platform for its billing (billing.mjs). Not set: no.
 *   uploadFails  The name of a file: the storage answers 500 to its first upload. Not set: each upload goes through.
 *   refuseRuleCreates  A number: the next that many `POST /api/v1/ads/rules` answer 400, as when Zernio refuses a rule. Not set: none.
 */
const FIRST = () => ({
  keys: null,
  down: false,
  delayMs: 0,
  connections: null,
  adAccounts: null,
  keep: false,
  userRules: null,
  adObjects: null,
  refuseNextWrite: null,
  refuseRuleCreates: 0,
  connectLogin: 'connected',
  newAdAccounts: null,
  nextConnects: [],
  noProfile: false,
  login: null,
  billing: null,
  uploadFails: null,
});
let scenario = FIRST();
/** A number of minutes as v2 writes a duration: `1d`, `2h`, `30m`. */
const durationOf = (minutes) =>
  minutes > 0 && minutes % 1440 === 0 ? `${minutes / 1440}d` : minutes > 0 && minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;

/**
 * A rule of `/api/v1/ads/rules` as `/v2/automations` shows it. Zernio keeps both in one store (its libs/ad-rules/to-automation.ts):
 * a rule made with v1 is in the v2 list too, with the same id. Madison makes only rules that notify, so the one step notifies.
 */
const automationOfRule = (rule) => ({
  id: rule.id,
  kind: 'ad_rule',
  version: 'v1',
  name: rule.name,
  status: rule.enabled === false ? 'paused' : 'active',
  trigger: {
    type: 'schedule',
    ...(rule.schedule?.times ? { times: rule.schedule.times } : { every: durationOf(rule.schedule?.everyMinutes ?? 60) }),
  },
  subjects: {
    each: rule.level,
    adAccounts: [{ accountId: rule.accountId, adAccountId: rule.adAccountId }],
    ...(rule.filters?.length ? { filters: rule.filters } : {}),
  },
  conditions: rule.conditions,
  ...(rule.lifecycle ? { alert: rule.lifecycle } : {}),
  steps: [{ id: 'notify', type: 'notify.send' }],
  limits: { cooldown: durationOf(rule.cooldownMinutes ?? 0) },
  lastCheckAt: null,
  createdAt: rule.createdAt,
});
/** The kept v1 rules that the v2 store lacks, into it: after a v1 create, and after a scenario replaces the store. A v2 write stays. */
const keepRulesInV2 = () => {
  for (const rules of kept.rules.values())
    for (const rule of rules) if (!automations.has(rule.id)) automations.set(rule.id, automationOfRule(rule));
};
/** The kept v1 row of a rule, or undefined for a rule that only v2 has. */
const keptRuleOf = (id) => {
  for (const rules of kept.rules.values()) {
    const row = rules.find((rule) => rule.id === id);
    if (row) return row;
  }
  return undefined;
};
/** A v2 change of a rule made with v1, back in its v1 row: its name, conditions and whether it is on. */
const keepV2ChangeInV1 = (automation) => {
  const row = keptRuleOf(automation.id);
  if (!row) return;
  Object.assign(row, { name: automation.name, conditions: automation.conditions, enabled: automation.status === 'active' });
};

/** Kept rules and automations, by `accountId|adAccountId` and by accountId. */
let kept = { rules: new Map(), automations: new Map() };
let keptIds = 0;
const requests = [];
/** The automations of `/v2/automations` (the rules of the Rules page), by id, and the id that each `Idempotency-Key` made. */
let automations = new Map();
let automationCount = 0;
let idempotent = new Map();
/** The bodies of `POST /v2/connections`, as received, and the logins that they opened (by id). */
const connects = [];
const logins = new Map();

const connectionsNow = () =>
  scenario.connections?.map(({ id, platform, displayName, needsReconnect = false }) => ({
    id,
    platform,
    profileId: PROFILE_ID,
    username: null,
    displayName: displayName ?? `Example ${platform}`,
    needsReconnect,
    issues: needsReconnect ? ['Login ended'] : [],
  })) ?? CONNECTIONS;
/** The `newAdAccounts` of a new connection, by its id. */
const lateParts = new Map();
/** When Madison first asked for the ad accounts of a new connection (`newAdAccounts`), by its id. */
const firstAsked = new Map();
/** The parts of `newAdAccounts` that are there now. */
function comeSince(connectionId, parts) {
  if (!firstAsked.has(connectionId)) firstAsked.set(connectionId, Date.now());
  const waited = Date.now() - firstAsked.get(connectionId);
  return parts.filter(({ afterMs }) => waited >= afterMs).flatMap(({ adAccounts }) => adAccounts);
}
const adAccountsOf = (connectionId) =>
  (lateParts.has(connectionId) ? comeSince(connectionId, lateParts.get(connectionId)) : undefined) ??
  scenario.adAccounts?.[connectionId] ??
  (scenario.adAccounts
    ? []
    : (connectionId === CONNECTIONS[0].id ? ['1234567890'] : ['act_1234567890']).map((id) => ({
        id,
        name: `Example ${id.startsWith('act_') ? 'Meta' : 'Google'} ad account`,
        businessName: null,
        currency: 'USD',
        timezone: 'UTC',
      })));

/** A page of a list, as v2 gives it: `limit` rows from the offset that the cursor holds. */
function pageOf(rows, query) {
  const limit = Math.max(1, Math.min(Number(query.get('limit') ?? 100), 100));
  const from = Number(query.get('cursor') ?? 0) || 0;
  return { data: rows.slice(from, from + limit), pagination: { nextCursor: from + limit < rows.length ? String(from + limit) : null } };
}

/** Where the person's browser reaches this fake (the compose network name is not one it knows). */
const PUBLIC_URL = process.env.PUBLIC_URL ?? `http://127.0.0.1:${Number(process.env.PORT ?? 4010)}`;
const connectionPlatforms = ['googleads', 'metaads'];
let loginIds = 0;
const objectId = (n) => n.toString(16).padStart(24, '0');

/** `POST /v2/connections` for an ad platform: it answers the link of the fake's sign-in page, as Zernio answers the link of the real one. */
function startLogin(text) {
  const body = JSON.parse(text || '{}');
  connects.push(body);
  const { platform, profileId, redirectUrl } = body;
  if (!connectionPlatforms.includes(platform) || profileId !== PROFILE_ID || typeof redirectUrl !== 'string' || !URL.canParse(redirectUrl))
    return [
      400,
      { error: { code: 'invalid_field_value', message: 'The fake takes googleads or metaads, its profile, and an absolute redirectUrl' } },
    ];
  const id = objectId(0xd0 + ++loginIds);
  logins.set(id, { platform, redirectUrl, status: 'awaiting_authorization' });
  const now = new Date();
  return [
    201,
    {
      id,
      platform,
      profileId,
      status: 'awaiting_authorization',
      accountIds: [],
      options: null,
      error: null,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 3600_000).toISOString(),
      authUrl: `${PUBLIC_URL}/__login/${id}`,
    },
  ];
}

/** As Zernio has it for Google Ads: the word of Google is in the message. */
const LOGIN_DENIED = { code: 'google_ads_auth_failed', message: 'access_denied' };

function readLogin(id) {
  const login = logins.get(id);
  if (!login) return [404, { error: { code: 'not_found', message: 'No such connection' } }];
  return [
    200,
    {
      id,
      platform: login.platform,
      profileId: PROFILE_ID,
      status: login.status,
      accountIds: login.accountId ? [login.accountId] : [],
      options: null,
      error: login.status === 'failed' ? login.error : null,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    },
  ];
}

/**
 * The fake's sign-in page, for the person's browser (no key). It ends the login as the scenario says, and sends the browser back to the
 * `redirectUrl` with what Zernio adds to it. A connected login makes a new connection with one ad account.
 */
function finishLogin(id) {
  const login = logins.get(id);
  if (!login) return [404, 'No such login'];
  const back = new URL(login.redirectUrl);
  const refused = refusedReturn(scenario.billing);
  if (refused) {
    Object.assign(login, { status: 'failed', error: refused.error });
    for (const [name, value] of Object.entries({ ...refused.params, platform: login.platform })) back.searchParams.set(name, value);
  } else if (scenario.connectLogin === 'same') {
    const connections = connectionsNow();
    const ended = connections.find(({ platform, needsReconnect }) => platform === login.platform && needsReconnect);
    if (!ended) return [404, 'No connection of this platform has ended'];
    scenario.connections = connections.map(({ id: connectionId, platform, displayName, needsReconnect }) => ({
      id: connectionId,
      platform,
      displayName,
      needsReconnect: needsReconnect && connectionId !== ended.id,
    }));
    Object.assign(login, { status: 'connected', accountId: ended.id });
    back.searchParams.set('connected', login.platform);
    back.searchParams.set('accountId', ended.id);
    back.searchParams.set('profileId', PROFILE_ID);
  } else if (scenario.connectLogin !== 'connected') {
    const error = scenario.connectLogin === 'denied' ? LOGIN_DENIED : scenario.connectLogin;
    Object.assign(login, { status: 'failed', error });
    back.searchParams.set('error', error.code);
    back.searchParams.set('error_message', error.message);
  } else {
    const connections = connectionsNow();
    const accountId = objectId(0xc0 + connections.length);
    const google = login.platform === 'googleads';
    const shown = connections.map(({ id: connectionId }) => [connectionId, adAccountsOf(connectionId)]);
    scenario.connections = [
      ...connections.map(({ id: connectionId, platform, displayName, needsReconnect }) => ({
        id: connectionId,
        platform,
        displayName,
        needsReconnect,
      })),
      { id: accountId, platform: login.platform, displayName: `Example ${google ? 'Google' : 'Meta'} login (new)` },
    ];
    scenario.adAccounts = {
      ...Object.fromEntries(shown),
      [accountId]: [
        google
          ? { id: '555-000-1111', name: 'Example New Shop', businessName: 'Example Co', currency: 'USD', timezone: 'America/New_York' }
          : { id: 'act_5550099', name: 'Example New Meta Shop', businessName: 'Example Co', currency: 'USD', timezone: 'America/New_York' },
      ],
    };
    if (scenario.newAdAccounts) lateParts.set(accountId, scenario.newAdAccounts);
    login.status = 'connected';
    login.accountId = accountId;
    back.searchParams.set('connected', login.platform);
    back.searchParams.set('accountId', accountId);
    back.searchParams.set('profileId', PROFILE_ID);
  }
  return [302, back.toString()];
}

/** An error of v2: `{ error: { message, code, param, issues } }`. */
const v2Error = (status, code, message, extra = {}) => [status, { error: { message, code, param: null, ...extra } }];

/** What `GET /v2/automations/catalog` says of ad rules (the levels, metrics, windows, changes and filter fields). Made-up values in Zernio's shape. */
const PLATFORMS = ['google', 'facebook'];
const catalog = () => {
  const metrics = ['spend', 'impressions', 'clicks', 'conversions', 'ctr', 'cpc', 'cpm', 'cpa', 'roas', 'budget_used'].map((metric) => ({
    metric,
    platforms: PLATFORMS,
  }));
  const changes = [
    'ads.pause',
    'ads.activate',
    'ads.change_budget',
    'ads.set_budget',
    'ads.change_bid',
    'ads.set_bid',
    'ads.change_target',
    'ads.set_target',
  ];
  const level = (each, { platforms = PLATFORMS, acts = true } = {}) => ({
    each,
    platforms,
    ...(acts ? {} : { compareTo: ['campaign'] }),
    // As in Zernio, an ad has no budget of its own.
    metrics: metrics
      .filter(({ metric }) => each !== 'ad' || metric !== 'budget_used')
      .map((entry) => ({ ...entry, platforms: entry.platforms.filter((one) => platforms.includes(one)) })),
    steps: [{ type: 'notify.send', platforms }, ...(acts ? changes.map((type) => ({ type, platforms })) : [])],
  });
  return {
    schema: {},
    triggers: [{ kind: 'ad_rule', type: 'schedule', every: ['15m', '30m', '1h', '3h', '6h', '12h', '1d'], times: { at: 'HH:MM', max: 1 } }],
    subjects: [
      level('campaign'),
      level('adset'),
      level('ad'),
      level('keyword', { platforms: ['google'], acts: false }),
      level('search_term', { platforms: ['google'], acts: false }),
    ],
    filters: {
      text: {
        fields: ['name', 'campaign_name', 'adset_name', 'goal'],
        operators: ['contains', 'not_contains', 'equals', 'not_equals', 'starts_with'],
      },
      ids: { fields: ['campaign_id', 'adset_id', 'ad_id'], operators: ['in', 'not_in'] },
      byLevel: {
        campaign: ['name', 'goal', 'campaign_id'],
        adset: ['name', 'campaign_name', 'campaign_id', 'adset_id'],
        ad: ['name', 'campaign_name', 'adset_name', 'campaign_id', 'adset_id', 'ad_id'],
        keyword: ['campaign_name', 'adset_name'],
        search_term: ['campaign_name', 'adset_name'],
      },
    },
    alert: { maxConfirmChecks: 5 },
    conditions: {
      operators: ['>', '>=', '<', '<=', 'top', 'bottom'],
      windows: ['today', 'yesterday', 'last_3d', 'last_7d', 'last_14d', 'last_30d', 'this_month', 'last_month', '<from>_to_<to>_days_ago'],
      hourlyWindows: { windows: ['last_complete_hour', 'last_3h', 'today_so_far'], each: ['campaign'], platforms: PLATFORMS },
      compareTo: ['previous_period', 'usual', 'usual_deviation', 'campaign', '<window>'],
    },
    limits: ['cooldown', 'maxChangesPerDay', 'maxChangesPerObject'],
  };
};

const nextVersion = (version) => `v${(Number(/^v(\d+)$/.exec(version)?.[1]) || 1) + 1}`;
const gone = () => v2Error(404, 'not_found', 'Automation not found', { param: 'automationId' });

/** A new automation of the store: it is paused unless the body says active. */
function createAutomation(text, key) {
  if (!key)
    return v2Error(400, 'idempotency_key_required', 'Send an Idempotency-Key header with this request', { param: 'Idempotency-Key' });
  if (idempotent.has(key)) return [200, automations.get(idempotent.get(key))];
  let body;
  try {
    body = JSON.parse(text || '{}');
  } catch {
    return v2Error(400, 'invalid_json', 'The body is not JSON');
  }
  const issues = ['name', 'trigger', 'subjects', 'conditions', 'steps']
    .filter((field) => body[field] === undefined || body[field] === '')
    .map((field) => ({ path: field, message: `${field} is required` }));
  if (issues.length) return v2Error(400, 'invalid_field_value', issues[0].message, { param: issues[0].path, issues });
  const automation = {
    kind: 'ad_rule',
    ...body,
    id: objectId(0xa00 + ++automationCount),
    version: 'v1',
    status: body.status === 'active' ? 'active' : 'paused',
    lastCheckAt: null,
    createdAt: new Date().toISOString(),
  };
  automations.set(automation.id, automation);
  idempotent.set(key, automation.id);
  return [201, automation];
}

/** A change of the store, as `PATCH` makes it: the fields of the body replace the same fields whole, and the version goes up. */
function changeAutomation(automation, edit, ifMatch) {
  if (ifMatch && ifMatch !== automation.version)
    return v2Error(409, 'automation_stale', 'The automation changed after the version you sent', { currentVersion: automation.version });
  if (!edit || typeof edit !== 'object' || Object.keys(edit).length === 0)
    return v2Error(400, 'invalid_field_value', 'Send at least one field to change');
  Object.assign(automation, edit, { id: automation.id, version: nextVersion(automation.version) });
  return [200, automation];
}

/** `/v2/automations`, its catalog and what each automation has. Undefined for any other path (and for `/actions`). */
function automationsAnswer({ method, pathname, query, text, headers }) {
  if (method === 'GET' && pathname === '/v2/automations/catalog') return [200, catalog()];
  const one = /^\/v2\/automations\/([^/]+)(?:\/(pause|activate))?$/.exec(pathname);
  const isList = pathname === '/v2/automations';
  if (!isList && (!one || one[1] === 'actions')) return undefined;
  if (isList && method === 'GET') {
    const rows = [...automations.values()].filter((row) => !query.get('kind') || row.kind === query.get('kind'));
    return [200, pageOf(rows, query)];
  }
  const writes = method !== 'GET';
  if (writes && scenario.refuseNextWrite) {
    const { message, code = 'invalid_field_value', param = null, issues } = scenario.refuseNextWrite;
    scenario.refuseNextWrite = null;
    return v2Error(400, code, message, { param, ...(issues ? { issues } : {}) });
  }
  if (isList && method === 'POST') return createAutomation(text, headers['idempotency-key']);
  const automation = one ? automations.get(one[1]) : undefined;
  if (!one) return undefined;
  if (!automation) return gone();
  if (method === 'GET' && !one[2]) return [200, automation];
  if (method === 'DELETE' && !one[2]) {
    automations.delete(automation.id);
    // One store, as in Zernio: a rule made with v1 and deleted with v2 is gone from v1 too.
    for (const [where, rules] of kept.rules)
      kept.rules.set(
        where,
        rules.filter(({ id }) => id !== automation.id),
      );
    return [200, { id: automation.id, deleted: true }];
  }
  if (method === 'PATCH' && !one[2]) {
    let edit;
    try {
      edit = JSON.parse(text || '{}');
    } catch {
      return v2Error(400, 'invalid_json', 'The body is not JSON');
    }
    // The real API asks for the version of every change: a page that sends none is a bug that this store must show.
    if (!headers['if-match']) return v2Error(400, 'invalid_field_value', 'Send the version you read as If-Match');
    const changed = changeAutomation(automation, edit, headers['if-match']);
    if (changed[0] === 200) keepV2ChangeInV1(automation);
    return changed;
  }
  if (method === 'POST' && one[2]) {
    const changed = changeAutomation(automation, { status: one[2] === 'pause' ? 'paused' : 'active' }, undefined);
    if (changed[0] === 200) keepV2ChangeInV1(automation);
    return changed;
  }
  return undefined;
}

/** The ad objects of one ad account, as the v1 lists give them (names for the pickers). `rows` are the made-up ones of the scenario. */
function adObjectsAnswer({ method, pathname, query }) {
  if (method !== 'GET') return undefined;
  const level = { '/api/v1/ads/campaigns': 'campaigns', '/api/v1/ads/ad-sets': 'adSets', '/api/v1/ads': 'ads' }[pathname];
  if (!level) return undefined;
  const all = scenario.adObjects?.[query.get('adAccountId') ?? '']?.[level] ?? [];
  const limit = Math.max(1, Math.min(Number(query.get('limit') ?? 100), 500));
  const page = Math.max(1, Number(query.get('page') ?? 1) || 1);
  const rows = all.slice((page - 1) * limit, page * limit);
  const objects = scenario.adObjects?.[query.get('adAccountId') ?? ''] ?? {};
  const nameOf = (list, id) => list?.find((row) => row.id === id)?.name ?? null;
  const shown = {
    campaigns: rows.map(({ id, name }) => ({
      platformCampaignId: id,
      campaignName: name,
      status: 'active',
      platformCampaignStatus: 'ENABLED',
      platformAdAccountName: 'Example ad account',
      currency: 'USD',
      budget: { amount: 50, type: 'daily' },
    })),
    adSets: rows.map(({ id, name, campaignId }) => ({
      platformAdSetId: id,
      adSetName: name,
      status: 'active',
      platformCampaignId: campaignId ?? null,
      budget: null,
    })),
    ads: rows.map(({ id, name, adSetId, campaignId }) => ({
      platformAdId: id,
      name,
      status: 'active',
      platformAdSetId: adSetId ?? null,
      platformCampaignId: campaignId ?? null,
      adSetName: nameOf(objects.adSets, adSetId),
      campaignName: nameOf(objects.campaigns, campaignId),
    })),
  };
  return [200, { [level]: shown[level], pagination: { page, pages: Math.max(1, Math.ceil(all.length / limit)) } }];
}

/** The answer of a read or write that the scenario changes: [status, body], or undefined when the first rules of the fake stay. */
function scenarioAnswer({ method, pathname, query, text, headers }) {
  const connections = connectionsNow();
  if (method === 'GET' && pathname === '/v2/account-health' && scenario.connections) {
    const rows = connections.filter(({ platform }) => !query.get('platform') || platform === query.get('platform'));
    return [200, pageOf(rows, query)];
  }
  const health = /^\/v2\/accounts\/([^/]+)\/health$/.exec(pathname);
  if (method === 'GET' && health && scenario.connections) {
    const found = connections.find(({ id }) => id === health[1]);
    return found ? [200, found] : [404, { error: { message: 'No such account', code: 'not_found' } }];
  }
  if (method === 'GET' && pathname === '/v2/ad-accounts') {
    const rows = adAccountsOf(query.get('connectionId')).map(({ id, ...rest }) => ({
      platformAdAccountId: id,
      name: null,
      businessName: null,
      currency: null,
      timezone: null,
      ...rest,
    }));
    return [200, pageOf(rows, query)];
  }
  if (method === 'GET' && pathname === '/v2/profiles')
    return [200, pageOf(scenario.noProfile ? [] : [{ id: PROFILE_ID, name: 'Example profile', isDefault: true }], query)];
  if (method === 'POST' && pathname === '/v2/profiles') {
    if (!headers['idempotency-key'])
      return v2Error(400, 'idempotency_key_required', 'Send an Idempotency-Key header with this request', { param: 'Idempotency-Key' });
    if (scenario.noProfile === 'refused') return v2Error(403, 'insufficient_permissions', 'This login may not make profiles');
    if (!scenario.noProfile)
      return v2Error(409, 'profile_name_conflict', 'This name is in use', { details: { existingProfileId: PROFILE_ID } });
    scenario.noProfile = false;
    return [201, { id: PROFILE_ID, name: JSON.parse(text).name, isDefault: false }];
  }
  if (method === 'POST' && pathname === '/v2/connections') {
    const refused = refusedStart(scenario.billing);
    return refused ? v2Error(402, 'payment_required', refused.message, { details: refused.details }) : startLogin(text);
  }
  const login = /^\/v2\/connections\/([0-9a-f]{24})$/.exec(pathname);
  if (method === 'GET' && login) return readLogin(login[1]);
  if (method === 'GET' && pathname === '/v2/auth/verify')
    return [
      200,
      {
        access: {
          readOnly: false,
          readOnlyResourceGroups: readsAdsOnly({ headers }) ? ['ads'] : [],
          disabledResourceGroups: [],
          restricted: false,
        },
        ...ownerOf(personOf(headers)),
        // null for the token of a login, as Zernio answers it.
        key: loginOf(bearer({ headers }))
          ? null
          : { id: 'key-1', permission: 'read-write', scope: 'full', profileIds: [], disabledResourceGroups: [] },
      },
    ];
  // The rules of the Rules page, and the objects that its form picks from.
  const automation = automationsAnswer({ method, pathname, query, text, headers });
  if (automation) return automation;
  const objects = adObjectsAnswer({ method, pathname, query });
  if (objects) return objects;
  if (!scenario.keep) return undefined;
  if (pathname === '/api/v1/ads/rules') {
    const where = `${query.get('accountId')}|${query.get('adAccountId')}`;
    if (method === 'GET') {
      // With no connection in the question, Zernio gives the rules of all of them on the ad account.
      const rules = query.has('accountId')
        ? (kept.rules.get(where) ?? [])
        : [...kept.rules].flatMap(([key, list]) => (key.endsWith(`|${query.get('adAccountId')}`) ? list : []));
      return [
        200,
        { rules: rules.slice(Number(query.get('skip') ?? 0), Number(query.get('skip') ?? 0) + Number(query.get('limit') ?? 100)) },
      ];
    }
  }
  if (pathname === '/api/v1/automations' && method === 'GET')
    return [200, { automations: kept.automations.get(query.get('accountId')) ?? [], nextCursor: null }];
  if (pathname === '/api/v1/ads/rules' && method === 'POST' && !HOURLY_WINDOW.test(text)) {
    const body = JSON.parse(text);
    // An id in Zernio's shape (24 hex), as the web app's routes take only such ids; far from the ids of the scenarios and of v2 creates.
    const rule = { enabled: true, ...body, id: objectId(0xc0000 + ++keptIds), createdAt: new Date(Date.now() + keptIds).toISOString() };
    const where = `${body.accountId}|${body.adAccountId}`;
    kept.rules.set(where, [...(kept.rules.get(where) ?? []), rule]);
    keepRulesInV2();
    return [201, { rule: { id: rule.id } }];
  }
  if (pathname === '/api/v1/automations' && method === 'POST') {
    const body = JSON.parse(text);
    const automation = { ...body, id: `automation-${++keptIds}` };
    for (const accountId of body.trigger?.accountIds ?? [])
      kept.automations.set(accountId, [...(kept.automations.get(accountId) ?? []), automation]);
    return [201, { automation: { id: automation.id } }];
  }
  const change = /^\/api\/v1\/(ads\/rules|automations)\/([^/]+)$/.exec(pathname);
  if (method === 'PATCH' && change) {
    const lists = change[1] === 'automations' ? kept.automations : kept.rules;
    for (const rows of lists.values()) {
      const row = rows.find(({ id }) => id === change[2]);
      if (row) {
        Object.assign(row, JSON.parse(text));
        // The v1 change is the rule now: the v2 store shows it, with a new version.
        if (lists === kept.rules) {
          const before = automations.get(row.id);
          automations.set(row.id, { ...automationOfRule(row), version: before ? nextVersion(before.version) : 'v1' });
        }
        return [200, {}];
      }
    }
    return [404, { error: 'No such rule' }];
  }
  return undefined;
}

/** The ad changes that `call_operation` staged, by id, as `GET /v2/ads/changes/{id}` gives them. */
const adChanges = new Map();
/** The one campaign that they can change. */
const CAMPAIGN = {
  id: 'c0ffee000000000000000001',
  name: 'Summer Sale',
  platformCampaignId: '100000000000001000',
  platformAdAccountId: 'act_1234567890',
};

/** The files that a person adds in the chat, by the id of the upload: `POST /v2/media/uploads`, the PUT to the storage, and `/complete`. */
const uploads = new Map();
const UPLOADED = 'https://media.example.com/temp';
function uploadAnswer(method, pathname, text) {
  if (method === 'POST' && pathname === '/v2/media/uploads') {
    const { filename, contentType, size } = JSON.parse(text);
    const id = `upload_${uploads.size + 1}`;
    uploads.set(id, { filename, contentType, size, bytes: null });
    const uploadUrl = `${process.env.STORAGE_URL ?? `http://127.0.0.1:${port}`}/__storage/${id}`;
    return [201, { id, uploadUrl, url: `${UPLOADED}/${id}-${encodeURIComponent(filename)}`, expiresIn: 3600 }];
  }
  const [, id] = /^\/v2\/media\/uploads\/(\w+)\/complete$/.exec(pathname) ?? [];
  if (method !== 'POST' || !id) return undefined;
  const upload = uploads.get(id);
  if (upload?.bytes !== upload?.size) return v2Error(404, 'resource_not_found', 'The file is not there');
  return [200, { id, status: 'completed', url: `${UPLOADED}/${id}-${encodeURIComponent(upload.filename)}` }];
}
/** The storage itself (`STORAGE_URL`: its address for a Madison that takes only https), which the browser of the person asks: as Zernio's, it lets a page of any site send a file, with no header but its type. */
async function storage(request, response, id) {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'PUT',
    'Access-Control-Allow-Headers': 'content-type',
  };
  if (request.method === 'OPTIONS') return void response.writeHead(204, cors).end();
  let bytes = 0;
  for await (const chunk of request) bytes += chunk.length;
  const upload = uploads.get(id);
  let status = upload && request.method === 'PUT' && request.headers['content-type'] === upload.contentType ? 200 : 403;
  if (status === 200 && upload.filename === scenario.uploadFails) {
    scenario.uploadFails = null;
    status = 500;
  }
  if (status === 200) upload.bytes = bytes;
  console.log(`${status} ${request.method} /__storage/${id} ${bytes} bytes`);
  response.writeHead(status, cors).end();
}

/** The jobs of the confirms of new ads, by id. */
const adJobs = new Map();
const isBusy = (job) => job.status === 'running';
/** The job of each `POST /v2/ads/changes/confirmations`, by its key. */
const confirmations = new Map();
const CONFIRMATIONS_MAX = 50;

/** The answer of `call_operation`: a change staged, or why not. Never a write at once: a call with no `stage` is an error here. */
function callOperation({ operation_id: operation, arguments: input = {} }) {
  const { stage, campaignId, body = {} } = input;
  const creates = operation === 'createAdAccountAd' && typeof body.name === 'string';
  if (!(creates || (operation === 'updateCampaign' && campaignId === CAMPAIGN.id)) || String(stage) !== 'true')
    return { isError: true, content: [{ type: 'text', text: `The fake Zernio does not run ${operation} with these arguments` }] };
  const now = Date.now();
  const change = {
    id: (0xad0000 + adChanges.size + 1).toString(16).padStart(24, '0'),
    object: 'ad_change',
    status: 'staged',
    operation,
    platform: creates ? 'facebook' : 'meta',
    accountId: null,
    adAccountId: CAMPAIGN.platformAdAccountId,
    target: creates ? { type: 'ad', id: null, name: null } : { type: 'campaign', id: CAMPAIGN.id, name: CAMPAIGN.name },
    input: { params: creates ? {} : { campaignId }, body },
    diff: Object.entries(body).map(([field, after]) => ({
      field,
      before: field === 'status' ? 'active' : null,
      after,
      beforeAvailable: field === 'status',
    })),
    creates,
    createdBy: 'api',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 7 * 24 * 3600_000).toISOString(),
  };
  adChanges.set(change.id, change);
  return { content: [{ type: 'text', text: JSON.stringify(change) }] };
}

/** Confirms a staged change: the job of a new ad, or null. As Zernio: the jobs of one ad account wait for each other, and each one says `running`. */
function confirmOne(change) {
  change.status = 'confirmed';
  if (!change.creates) return null;
  const job = { id: `job_${change.id}`, type: 'ad_create', status: 'running', errors: [], result: null };
  adJobs.set(job.id, job);
  change.job = { id: job.id };
  return job;
}

/** Several changes with one call: one job, whose result has the outcome of each one. The same key gives the same job. */
function confirmTogether(ids, key) {
  if (!key)
    return v2Error(400, 'idempotency_key_required', 'Send an Idempotency-Key header with this request', { param: 'Idempotency-Key' });
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > CONFIRMATIONS_MAX || new Set(ids).size !== ids.length)
    return v2Error(400, 'invalid_field_value', `Send 1 to ${CONFIRMATIONS_MAX} different ids`, { param: 'ids' });
  if (!confirmations.has(key)) {
    const data = ids.map((id) => {
      const change = adChanges.get(id);
      if (!change) return { id, outcome: 'not_found', jobId: null, error: null };
      if (change.status !== 'staged') return { id, outcome: 'not_staged', jobId: change.job?.id ?? null, error: null };
      return { id, outcome: 'confirmed', jobId: confirmOne(change)?.id ?? null, error: null };
    });
    const job = {
      id: `job_${(0xba0000 + confirmations.size + 1).toString(16)}`,
      type: 'ad_change_confirmations',
      status: 'succeeded',
      errors: [],
      result: { data },
    };
    confirmations.set(key, job);
    adJobs.set(job.id, job);
  }
  const { id, type } = confirmations.get(key);
  return [202, { id, status: 'queued', type }];
}

/** `/v2/ads/changes` and the campaign that a change names. Undefined for any other path. */
function adChangeAnswer({ method, pathname, query, text, headers }) {
  if (method === 'GET' && pathname === `/v2/campaigns/${CAMPAIGN.id}`) return [200, CAMPAIGN];
  const job = adJobs.get(/^\/v2\/jobs\/(job_[0-9a-f]+)$/.exec(pathname)?.[1]);
  if (method === 'GET' && job) return [200, job];
  if (method === 'POST' && pathname === '/v2/ads/changes/confirmations')
    return confirmTogether(JSON.parse(text).ids, headers['idempotency-key']);
  const [, id, confirm] = /^\/v2\/ads\/changes(?:\/([0-9a-f]{24})(\/confirm)?)?$/.exec(pathname) ?? [null];
  if (!pathname.startsWith('/v2/ads/changes')) return undefined;
  if (!id) {
    const status = query.get('status');
    const data = [...adChanges.values()].reverse().filter((change) => !status || change.status === status);
    return method === 'GET' && pathname === '/v2/ads/changes' ? [200, { data, pagination: { nextCursor: null } }] : undefined;
  }
  const change = adChanges.get(id);
  if (!change) return [404, { error: { code: 'resource_not_found', message: 'No such ad change' } }];
  if (method === 'GET' && !confirm) return [200, change];
  if (change.status !== 'staged') return [409, { error: { code: 'invalid_resource_state', message: `This change is ${change.status}` } }];
  if (method === 'POST' && confirm) {
    const job = confirmOne(change);
    return job ? [202, { id: job.id, status: 'queued', type: 'ad_create' }] : [200, { ...change, job: null, result: {}, error: null }];
  }
  if (method === 'DELETE' && !confirm) {
    change.status = 'discarded';
    return [204, undefined];
  }
  return undefined;
}

/** The write waited too long for the others of the ad account, and nothing was made. */
const failJob = (job) =>
  Object.assign(job, {
    status: 'failed',
    errors: [
      {
        code: 'rate_limited',
        message: `Another ad write to Meta ad account ${CAMPAIGN.platformAdAccountId} is still in progress. Wait and send it again.`,
        details: { createdObjects: [] },
      },
    ],
  });

const control = (method, pathname, text) => {
  if (method === 'GET' && pathname === '/__control/log') return [200, { requests }];
  if (method === 'GET' && pathname === '/__control/connects') return [200, { connects }];
  if (method === 'GET' && pathname === '/__control/automations') return [200, { automations: [...automations.values()] }];
  if (method === 'GET' && pathname === '/__control/ad-changes') return [200, { adChanges: [...adChanges.values()] }];
  if (method === 'GET' && pathname === '/__control/logins') return [200, loginsNow()];
  if (method !== 'POST') return [405, { error: 'POST only' }];
  if (pathname === '/__control/reset') {
    scenario = FIRST();
    kept = { rules: new Map(), automations: new Map() };
    automations = new Map();
    automationCount = 0;
    idempotent = new Map();
    requests.length = 0;
    connects.length = 0;
    logins.clear();
    lateParts.clear();
    firstAsked.clear();
    adChanges.clear();
    adJobs.clear();
    confirmations.clear();
    uploads.clear();
    resetOAuth();
    return [200, {}];
  }
  if (pathname === '/__control/end-ad-job') {
    const job = [...adJobs.values()].find(isBusy);
    if (!job) return [404, { error: 'No job of an ad runs' }];
    if (JSON.parse(text || '{}').fails) failJob(job);
    else Object.assign(job, { status: 'succeeded', result: {} });
    return [200, {}];
  }
  if (pathname === '/__control/end-logins') {
    endLogins();
    return [200, {}];
  }
  if (pathname === '/__control/scenario') {
    const change = JSON.parse(text || '{}');
    scenario = { ...scenario, ...change };
    if (Array.isArray(change.userRules)) {
      automations = new Map(change.userRules.map((rule) => [rule.id, { kind: 'ad_rule', version: 'v1', ...rule }]));
      // The rules that Madison made with v1 stay: they are in the same store as in Zernio.
      keepRulesInV2();
      idempotent = new Map();
    }
    return [200, {}];
  }
  return [404, { error: 'No such control' }];
};

const port = Number(process.env.PORT ?? 4010);
const host = process.env.HOST ?? '127.0.0.1';
/** The one tool of each MCP server. */
const V1_TOOL = { name: 'accounts_list', description: 'The accounts', inputSchema: { type: 'object', properties: {} } };
const V2_TOOL = {
  name: 'call_operation',
  description: 'Runs an operation of the API',
  inputSchema: {
    type: 'object',
    properties: { operation_id: { type: 'string' }, arguments: { type: 'object' } },
    required: ['operation_id'],
  },
};
/** One JSON-RPC message of MCP over HTTP; null for a notification. */
function mcp({ id, method, params }, v2) {
  if (id === undefined) return null;
  const results = {
    initialize: {
      protocolVersion: params?.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'fake-zernio', version: '1' },
    },
    'tools/list': { tools: [v2 ? V2_TOOL : V1_TOOL] },
    'tools/call':
      v2 && method === 'tools/call' ? callOperation(params?.arguments ?? {}) : { content: [{ type: 'text', text: 'No accounts' }] },
  };
  return { jsonrpc: '2.0', id, ...(results[method] ? { result: results[method] } : { error: { code: -32601, message: `no ${method}` } }) };
}

const bearer = ({ headers }) => /^Bearer (.+)$/.exec(headers.authorization ?? '')?.[1];
const hasKey = (request) => {
  const key = bearer(request);
  if (!key) return false;
  if (loginOf(key)) return true;
  if (scenario.keys) return Object.hasOwn(scenario.keys, key);
  return process.env.KEY ? key === process.env.KEY : true;
};

/** Whose the key or the token of a request is: `{ person, workspace }`, with nothing in it for a key with no name. */
const personOf = (headers) => {
  const key = bearer({ headers });
  const login = loginOf(key);
  if (login) return login;
  const named = scenario.keys?.[key];
  const person = typeof named === 'string' ? named : named?.name;
  return person ? { person } : {};
};

/** A login that the person let read ads, and not change them. */
const readsAdsOnly = (request) => loginOf(bearer(request))?.scope.split(' ').includes('ads:write') === false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

createServer(async (request, response) => {
  const { pathname, searchParams: query } = new URL(request.url ?? '/', 'http://fake');
  const stored = /^\/__storage\/(\w+)$/.exec(pathname);
  if (stored) return storage(request, response, stored[1]);
  let text = '';
  for await (const chunk of request) text += chunk;
  const send = (status, body) => {
    if (pathname !== '/health' && !pathname.startsWith('/__control')) {
      console.log(`${status} ${request.method} ${request.url}`);
      requests.push(`${status} ${request.method} ${request.url}`);
      if (requests.length > 5000) requests.shift();
    }
    response.writeHead(status, { 'Content-Type': 'application/json' }).end(body === undefined ? undefined : JSON.stringify(body));
  };
  if (pathname.startsWith('/__control/')) return send(...control(request.method, pathname, text));
  const signIn = /^\/__login\/([0-9a-f]{24})$/.exec(pathname);
  if (signIn && request.method === 'GET') {
    const [status, location] = finishLogin(signIn[1]);
    console.log(`${status} GET /__login`);
    return void response
      .writeHead(status, status === 302 ? { Location: location } : { 'Content-Type': 'text/plain' })
      .end(status === 302 ? undefined : location);
  }
  if (scenario.down && pathname !== '/health') return request.socket.destroy();
  if (scenario.delayMs && pathname !== '/health') await sleep(scenario.delayMs);
  if (pathname === '/mcp' || pathname === '/v2/mcp') {
    const allowed = hasKey(request);
    const answer = allowed && request.method === 'POST' ? mcp(JSON.parse(text), pathname === '/v2/mcp') : null;
    const status = !allowed ? 401 : request.method !== 'POST' ? 405 : answer ? 200 : 202;
    console.log(`mcp ${status} ${request.method}`);
    response.writeHead(status, { 'Content-Type': 'application/json' }).end(answer ? JSON.stringify(answer) : undefined);
    return;
  }
  if (pathname === '/oauth/authorize' && request.method === 'GET') {
    const [status, answer] = authorize(query, scenario.login);
    console.log(`${status} GET /oauth/authorize`);
    return void response
      .writeHead(status, status === 302 ? { Location: answer } : { 'Content-Type': 'text/plain' })
      .end(status === 302 ? undefined : answer);
  }
  const login = oauth({ method: request.method, pathname, text, bearer: bearer(request), authorization: request.headers.authorization });
  if (login) return send(...login);
  const keyed = pathname === '/health' || hasKey(request);
  if (!keyed) return send(401, { error: 'No API key' });
  if (pathname === '/api/v1/users/me' && loginOf(bearer(request))) return send(200, profileOf(loginOf(bearer(request)).person));
  if (pathname === '/api/v1/users/me' && scenario.keys) {
    const person = scenario.keys[bearer(request)];
    return send(200, typeof person === 'string' ? { name: person } : (person ?? {}));
  }
  if (
    request.method !== 'GET' &&
    /^\/(api\/v1\/ads\/rules|api\/v1\/automations|v2\/automations)(\/|$)/.test(pathname) &&
    readsAdsOnly(request)
  )
    return send(403, { error: { message: 'This login may only read ads', code: 'insufficient_permissions', param: null } });
  if (request.method === 'POST' && pathname === '/api/v1/ads/rules' && scenario.refuseRuleCreates > 0) {
    scenario.refuseRuleCreates -= 1;
    return send(400, { error: 'The fake Zernio refuses this rule' });
  }
  if (request.method === 'POST' && pathname === '/v2/connections' && scenario.nextConnects.length > 0) {
    const [{ delayMs = 0, status, code, message, details }, ...later] = scenario.nextConnects;
    scenario.nextConnects = later;
    await sleep(delayMs);
    if (status) return send(...v2Error(status, code, message, details ? { details } : {}));
  }
  const answer = request.method === 'GET' ? ANSWERS[pathname] : undefined;
  const [status, body] =
    scenarioAnswer({ method: request.method, pathname, query, text, headers: request.headers }) ??
    write({ method: request.method, pathname, text }) ??
    adChangeAnswer({ method: request.method, pathname, query, text, headers: request.headers }) ??
    uploadAnswer(request.method, pathname, text) ??
    (answer ? [200, answer] : [404, { error: `The fake Zernio API has no ${request.method} ${pathname}` }]);
  send(status, body);
}).listen(port, host, () => console.log(`Fake Zernio API on http://${host}:${port}`));
