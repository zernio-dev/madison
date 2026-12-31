import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Messages of two workspaces at the same time in one process: the real consumer, entry, sweeps, database code and row-level security.
// Only Postgres's connections and Zernio are stand-ins. Each answer of Zernio waits a little, another time for each, so the work of the
// messages mixes in every step. No read, write or alert may cross from one workspace to the other.

const h = vi.hoisted(() => ({
  client: null as unknown as PGlite,
  /** PGlite has one connection. Who holds it, holds it until its release, as a connection of the pool. */
  free: Promise.resolve(),
  /** What a try waits for just before it takes the ad account. */
  beforeClaim: null as (() => Promise<unknown>) | null,
  /** What a save waits for just before it stores the settings. */
  beforeStore: null as (() => Promise<unknown>) | null,
}));
vi.mock('@madison/core/madison/repositories/rules-setup.repository', async (original) => {
  const real = await original<typeof import('@madison/core/madison/repositories/rules-setup.repository')>();
  const claimRulesSetup: typeof real.claimRulesSetup = async (...claim) => {
    await h.beforeClaim?.();
    return real.claimRulesSetup(...claim);
  };
  return { ...real, claimRulesSetup };
});
vi.mock('@madison/core/madison/workspace-settings-write', async (original) => {
  const real = await original<typeof import('@madison/core/madison/workspace-settings-write')>();
  const changeWorkspaceSettings: typeof real.changeWorkspaceSettings = async (...change) => {
    await h.beforeStore?.();
    return real.changeWorkspaceSettings(...change);
  };
  return { ...real, changeWorkspaceSettings };
});
vi.mock('pg', () => {
  type Config = string | { text: string; values?: unknown[]; rowMode?: 'array' };
  // drizzle reads dates as the text of Postgres.
  const asText = Object.fromEntries([1082, 1114, 1184, 1186, 1115, 1182, 1185, 1187, 1231].map((type) => [type, (value: string) => value]));
  const query = async (config: Config, values?: unknown[]) => {
    const { text, rowMode, values: own } = typeof config === 'string' ? { text: config, rowMode: undefined, values: undefined } : config;
    const { rows, affectedRows } = await h.client.query(text, values ?? own ?? [], { rowMode, parsers: asText });
    return { rows, rowCount: affectedRows ?? rows.length, fields: [], command: '' };
  };
  const take = async () => {
    const before = h.free;
    let release = () => {};
    h.free = new Promise((resolve) => (release = resolve));
    await before;
    return release;
  };
  class Pool {
    on = () => this;
    connect = async () => {
      const release = await take();
      const connection = { query, release, on: () => connection, removeListener: () => connection };
      return connection;
    };
    query = async (config: Config, values?: unknown[]) => {
      const release = await take();
      return query(config, values).finally(release);
    };
    end = async () => {};
  }
  return { Pool, default: { Pool } };
});

import { withRequestDatabase } from '@madison/core/db/request-database';
import { tenantStatements } from '@madison/core/db/roles';
import { getDb, withWorkspace } from '@madison/core/db/client';
import { changeOrigin } from '@madison/core/madison/classify-change';
import { DEFAULT_SCHEDULES, DEFAULT_SEARCH_INTENT_TEXTS } from '@madison/core/madison/company-defaults';
import { parseCompanyConfig } from '@madison/core/madison/company-schema';
import { readAccounts, type MadisonConfig } from '@madison/core/madison/config';
import { listEvents } from '@madison/core/madison/repositories/events.repository';
import { withMadisonRequest } from '@madison/core/madison/workspaces';
import { previewCheckSettings, saveCheckSettings } from '@madison/core/madison/setup/check-settings';
import { type RulesOrder, setCloudRulesQueue } from '@madison/core/madison/setup/rules-queue';
import { startRulesAfterChoice } from '@madison/core/madison/setup/setup-rules';
import { workspaceContext } from '@madison/core/madison/workspace-context';
import { storeZernioLogin } from '@madison/core/madison/zernio-login/login';
import { consumeSweeps, type CloudSweepDeps } from './consume';
import { cloudSweepDeps, type SchedulerBindings } from './entry';

const CLOUD = { MADISON_MODE: 'cloud', ZERNIO_URL: 'https://zernio.test' };
const SECRETS = {
  // A made-up key of the right shape.
  MADISON_SECRET_KEY: 'ab'.repeat(32),
  ZERNIO_LOGIN_CLIENT_ID: 'cloud-client',
  ZERNIO_LOGIN_CLIENT_SECRET: 'cloud-secret',
};
const WORKSPACES = ['alpha', 'bravo'] as const;
type Workspace = (typeof WORKSPACES)[number];
const ACCOUNTS: Record<Workspace, string[]> = { alpha: ['act_11', '1100000000'], bravo: ['act_21', '2100000000'] };
/**
 * What each company sells, the domain of its own people, the word of a search that it does not pay for, and what it spends a day, which
 * its limits are shares of. No text of it names the workspace, so a text of the other company shows.
 */
const COMPANY = {
  alpha: {
    product: 'kayaks',
    pitch: 'Kayaks for calm rivers',
    question: 'Which boat does the person want?',
    domain: '@north.example',
    unwanted: 'repair',
    dailySpend: 20,
  },
  bravo: {
    product: 'drums',
    pitch: 'Drums for small bands',
    question: 'Which instrument does the person want?',
    domain: '@south.example',
    unwanted: 'lesson',
    dailySpend: 200,
  },
} as const satisfies Record<Workspace, object>;
const other = (id: Workspace): Workspace => (id === 'alpha' ? 'bravo' : 'alpha');
const ownerOf = (customerId: string | null) => WORKSPACES.find((id) => customerId && ACCOUNTS[id].includes(customerId));

/** Zernio: each token belongs to a workspace, and each answer has the name of that workspace in all its texts. */
const zernio = {
  calls: [] as Array<{ method: string; path: string; token: string; account: string | null; connection: string | null }>,
  renewed: [] as string[],
  seed: 1,
  /** What each call waits for, when it is set. */
  hold: null as ((token: string, path: string, account: string | null) => Promise<void>) | null,
  /** The answers of one test, by path, before the usual ones. The same for both workspaces: only their own settings tell them apart. */
  answers: {} as Record<string, (query: URLSearchParams) => unknown>,
  /** The rules and automations of each workspace, when a test makes some. */
  made: null as Record<Workspace, Array<Record<string, unknown> & { id: string; name: string }>> | null,
  /** What a create waits for, by its number. */
  onCreate: null as ((count: number) => Promise<void>) | null,
};
/** The classifier of searches: what it was asked, and what an answer waits for, when that is set. */
const classifier = {
  asks: [] as Array<{ text: string; question: string; products: Record<string, string> }>,
  hold: null as ((text: string) => Promise<void>) | null,
};
/** Zernio for Madison's own alerts: it keeps what a workspace makes. Undefined: another answer. */
async function alertsOf(request: Request, path: string, query: URLSearchParams, of: Workspace): Promise<unknown> {
  if (path.endsWith('/auth/verify'))
    return { access: { readOnly: false, readOnlyResourceGroups: [], disabledResourceGroups: [] }, key: null };
  if (path.endsWith('/health')) return { platform: path.includes(`connection-${of}`) ? 'metaads' : 'none of this login' };
  const made = zernio.made?.[of];
  if (!made || !['/api/v1/ads/rules', '/api/v1/automations'].includes(path)) return undefined;
  const isRule = path.endsWith('/rules');
  if (request.method === 'POST') {
    const body = (await request.json()) as { name: string };
    await zernio.onCreate?.(creates().length);
    const id = `${of}-${made.length + 1}`;
    made.push({ createdAt: new Date().toISOString(), ...body, id });
    return isRule ? { rule: { id } } : { automation: { id } };
  }
  if (!isRule) return { automations: made.filter(({ trigger }) => trigger), nextCursor: null };
  const all = made.filter(({ adAccountId }) => adAccountId && adAccountId === query.get('adAccountId'));
  return { rules: all.slice(Number(query.get('skip') ?? 0)) };
}
const creates = () => zernio.calls.filter(({ method }) => method === 'POST');
const pause = () => {
  // A row of numbers that is the same in each run of the test.
  zernio.seed = (zernio.seed * 48_271) % 2_147_483_647;
  return new Promise<void>((resolve) => setTimeout(resolve, zernio.seed % 6));
};
/** Searches that people make in both ad accounts, with their cost. */
const SAME_SEARCH = 'second hand near me';
/** The classifier is not sure of these: the words of the own brain decide. */
const UNWANTED = { alpha: `${COMPANY.alpha.unwanted} near me`, bravo: `${COMPANY.bravo.unwanted} near me` };
/** Over the least spend of the small account that the audit looks at, and under that of the big one. */
const SMALL_SEARCH = 'cheap offers';
const workspaceOf = (token: string): Workspace => WORKSPACES.find((id) => token.includes(id))!;
const answerOf = (path: string, query: URLSearchParams, of: Workspace): unknown => {
  const now = new Date().toISOString();
  const page = { page: 1, pages: 1 };
  const own = zernio.answers[path]?.(query);
  if (own) return own;
  const gaql = query.get('query') ?? '';
  if (gaql.includes('negative = TRUE') || gaql.includes('shared_')) return { data: [] };
  if (gaql.includes('FROM keyword_view'))
    return {
      data: [
        {
          campaign: { id: '500', name: `Campaign of ${of}` },
          adGroup: { id: '600', name: `Ad group of ${of}` },
          adGroupCriterion: { criterionId: '1', status: 'ENABLED', keyword: { text: `keyword of ${of}`, matchType: 'BROAD' } },
          metrics: { impressions: 90, clicks: 9, costMicros: 9_000_000, conversions: 0 },
        },
      ],
    };
  const days = Array.from({ length: 70 }, (_, index) => new Date(Date.now() - (index + 1) * 86_400_000).toISOString().slice(0, 10));
  if (path === '/api/v1/ads/campaigns/500/analytics')
    return {
      campaign: { id: '500', name: `Campaign of ${of}` },
      analytics: { daily: days.map((date) => ({ date, spend: COMPANY[of].dailySpend, impressions: 900, clicks: 9, conversions: 1 })) },
    };
  if (path === '/api/v1/ads/insights' && query.get('level') === 'campaign')
    return {
      data: days.map((date) => ({
        campaign_id: '500',
        campaign_name: `Campaign of ${of}`,
        spend: String(COMPANY[of].dailySpend),
        impressions: '900',
        clicks: '9',
        date_start: date,
      })),
    };
  if (path === '/api/v1/ads/search-terms')
    return {
      data: [`search of ${of}`, SAME_SEARCH, UNWANTED.alpha, UNWANTED.bravo, SMALL_SEARCH].map((searchTerm) => ({
        searchTerm,
        status: 'NONE',
        matchType: 'BROAD',
        matchSource: 'ADVERTISER_PROVIDED_KEYWORD',
        campaignId: '500',
        campaignName: `Campaign of ${of}`,
        adGroupId: '600',
        adGroupName: `Ad group of ${of}`,
        impressions: 50,
        clicks: 5,
        costMicros: searchTerm === SMALL_SEARCH ? 3_000_000 : 50_000_000,
        conversions: 0,
      })),
    };
  if (path === '/api/v1/ads/accounts/live')
    return query.get('level') === 'adSet'
      ? { adSets: [{ platformAdSetId: '700', platformCampaignId: '500', configuredStatus: 'ACTIVE', dailyBudget: 5 }] }
      : {
          campaigns: [
            {
              platformCampaignId: '500',
              campaignName: `Campaign of ${of}`,
              platformCampaignStatus: 'ACTIVE',
              configuredStatus: 'ACTIVE',
              dailyBudget: 5,
            },
          ],
        };
  if (path === '/api/v1/ads/insights')
    return {
      data: [{ campaign: { id: '500', name: `Campaign of ${of}`, status: 'ENABLED' }, campaignBudget: { id: '7', amountMicros: '5' } }],
    };
  if (path === '/api/v1/ads/activity' && !query.get('adAccountId')?.startsWith('act_'))
    return {
      data: [
        {
          event_type: 'UPDATE',
          event_time: now.replace('T', ' ').slice(0, 19),
          actor_name: `Person of ${of}`,
          object_type: 'CAMPAIGN',
          object_resource_name: 'customers/1/campaigns/500',
          application_name: `App of ${of}`,
          changed_fields: ['name'],
          extra_data: JSON.stringify({ old: { campaign: { name: 'x' } }, new: { campaign: { name: `Campaign of ${of}` } } }),
        },
      ],
    };
  if (path === '/api/v1/ads/activity')
    return {
      data: [
        {
          event_type: 'update_ad_set_budget',
          translated_event_type: 'Ad set budget updated',
          event_time: now,
          actor_id: '9',
          actor_name: `Person of ${of}`,
          object_id: '700',
          object_name: `Ad set of ${of}`,
          object_type: 'CAMPAIGN',
          extra_data: '{"old_value":{"old_value":100},"new_value":{"new_value":900}}',
        },
      ],
    };
  // The same ids in both workspaces: only the token tells them apart.
  if (path === '/api/v1/ads/ad-sets')
    return {
      adSets: [{ platformAdSetId: '700', adSetName: `Ad set of ${of}`, status: 'active', platformCampaignId: '500' }],
      pagination: page,
    };
  if (path === '/api/v1/ads/campaigns')
    return { campaigns: [{ platformCampaignId: '500', campaignName: `Campaign of ${of}`, status: 'active' }], pagination: page };
  if (path === '/api/v1/ads') return { ads: [], pagination: page };
  if (path === '/api/v1/automations') return { automations: [], nextCursor: null };
  if (path === '/api/v1/ads/rules/hourly-windows') return { hourlyWindows: false };
  if (path === '/api/v1/ads/rules/alerts')
    return { alerts: [{ ruleId: 'r1', objectId: '500', severity: 'critical', openedAt: now, lastEvaluatedAt: now }], nextCursor: null };
  if (path === '/api/v1/ads/rules')
    return {
      rules:
        query.get('skip') && query.get('skip') !== '0'
          ? []
          : [{ id: 'r1', name: `Rule of ${of}`, enabled: true, createdAt: now, level: 'campaign', actions: [{ type: 'notify' }] }],
    };
  if (path.endsWith('/runs'))
    return {
      runs: [
        {
          ranAt: now,
          outcome: 'triggered',
          evaluation: {
            today: now.slice(0, 10),
            matched: [{ id: '500', name: `Campaign of ${of}`, conditions: [{ metric: 'spend', window: 'today', actual: 9, met: true }] }],
          },
        },
      ],
    };
  throw new Error(`no answer for ${path}`);
};
/** It picks the first product that it is offered. */
const answerOfClassifier = async (request: Request): Promise<Response> => {
  const { state, questions } = (await request.json()) as {
    state: string;
    questions: { pick: { instructions: string; criteria: Record<string, string> } };
  };
  const text = state.replace('Search: ', '');
  const { competitor, 'off-intent': offIntent, ...products } = questions.pick.criteria;
  expect([competitor, offIntent]).toEqual([expect.any(String), expect.any(String)]);
  classifier.asks.push({ text, question: questions.pick.instructions, products });
  await classifier.hold?.(text);
  await pause();
  const [choice] = Object.keys(products);
  const confidence = text === UNWANTED.alpha || text === UNWANTED.bravo ? 0.1 : 0.99;
  const pick = { type: 'choice', choice, confidence, probabilities: { [choice]: confidence } };
  return Response.json({ answers: { pick }, usage: { input_tokens: 1 } });
};
const fakeZernio = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const request = new Request(input, init);
  if (new URL(request.url).host === 'api.typesafe.ai') return answerOfClassifier(request);
  const { pathname, searchParams } = new URL(request.url);
  if (request.method === 'POST' && pathname.endsWith('/oauth/token')) {
    const refresh = new URLSearchParams(await request.text()).get('refresh_token')!;
    await pause();
    zernio.renewed.push(refresh);
    const of = workspaceOf(refresh);
    return Response.json({ access_token: `new-access-${of}`, refresh_token: `new-refresh-${of}`, expires_in: 3600, scope: SCOPE });
  }
  const token = request.headers.get('authorization')?.replace('Bearer ', '') ?? '';
  zernio.calls.push({
    method: request.method,
    path: pathname,
    token,
    account: searchParams.get('adAccountId'),
    connection: searchParams.get('accountId'),
  });
  await zernio.hold?.(token, pathname, searchParams.get('adAccountId'));
  await pause();
  const of = workspaceOf(token);
  const answer = Response.json((await alertsOf(request, pathname, searchParams, of)) ?? answerOf(pathname, searchParams, of));
  await pause();
  return answer;
};
const SCOPE = 'accounts:read accounts:write ads:read ads:write email';

const startSweep = vi.fn(async () => ({ allowed: true as const }));
const jobs = vi.fn(async (_job: { params?: unknown }) => ({}));
const asked: Array<[object: string, of: string]> = [];
const bindings = {
  HYPERDRIVE: { connectionString: 'postgres://h' },
  SWEEPS: { sendBatch: vi.fn() },
  WORKSPACE: {
    getByName: (name: string) => ({
      check: async () => ({ allowed: true }),
      startSweep: async ({ workspaceId }: { workspaceId: string }) => (asked.push([name, workspaceId]), startSweep()),
    }),
  },
  JOBS: { create: jobs, get: async () => ({ status: async () => ({ status: 'running' }) }) },
  BRAIN: {
    get: async (key: string) => {
      const of = WORKSPACES.find((id) => key === `ws/${id}/brain/knowledge/business/icp.md`);
      if (!of) return null;
      const bytes = new TextEncoder().encode(`## Who not to pay for\n### Irrelevant search words\n- ${COMPANY[of].unwanted}\n`);
      return { key, size: bytes.length, body: new Response(bytes).body, arrayBuffer: async () => bytes.buffer };
    },
    head: async () => null,
    list: async () => ({ objects: [], truncated: false }),
  },
  ...CLOUD,
  ...SECRETS,
} as unknown as SchedulerBindings;

const HOUR = () => new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000).toISOString();
const message = (workspaceId: Workspace, customerId: string, kind: 'hourly' | 'daily' | 'weekly' = 'hourly') => ({
  id: `m-${customerId}`,
  body: { v: 1, workspaceId, customerId, hour: HOUR(), kinds: [kind] as [typeof kind] },
  attempts: 1,
  ack: vi.fn(),
  retry: vi.fn(),
});
/** The settings of the ad account that each check worked with. */
const used: Array<{ of: Workspace; config: MadisonConfig }> = [];
/** The Worker has no key of the classifier, so its checks do not ask it. With a made-up key they do, on the same way. */
const forTheTest = (deps: CloudSweepDeps): CloudSweepDeps => ({
  ...deps,
  resolve: async (target) => {
    const found = await deps.resolve(target);
    if (found) used.push({ of: target.workspaceId as Workspace, config: found.config });
    return found;
  },
  runtime: { ...deps.runtime, env: { ...deps.runtime.env, CLASSIFIER_API_KEY: 'made-up' } },
});
/** One call of the queue, as `queue` of the Worker makes it. */
const consume = (one: Omit<ReturnType<typeof message>, 'body'> & { body: object }) =>
  withRequestDatabase('postgres://h', () => consumeSweeps([one], forTheTest(cloudSweepDeps(bindings, () => {}))), undefined, 2);

const asOwner = async <T>(run: () => Promise<T>): Promise<T> => {
  await h.client.exec('reset role');
  try {
    return await run();
  } finally {
    await h.client.exec('set role madison_app');
  }
};
const TABLES = ['madison_sweeps', 'madison_findings', 'madison_events', 'madison_state', 'madison_agent_jobs', 'madison_feed_items'];
/** What the weekly check of the searches stores. */
const SEARCH_TABLES = ['madison_search_intents', 'madison_keyword_audit_items', 'madison_keyword_audits'];
const SCORECARDS = 'madison_campaign_scorecards';
const rowsOf = (table: string) =>
  asOwner(async () => (await h.client.query<{ workspace_id: string; customer_id?: string }>(`select * from ${table}`)).rows);

/** The login of a workspace, with a token that ends in ten minutes: the check renews it first. */
const connect = (id: Workspace) =>
  withWorkspace(
    id,
    (tx) =>
      storeZernioLogin(
        tx as unknown as Parameters<typeof storeZernioLogin>[0],
        id,
        {
          consent: `consent-${id}`,
          clientId: 'cloud-client',
          accessToken: `access-${id}`,
          refreshToken: `refresh-${id}`,
          accessExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          refreshedAt: new Date().toISOString(),
          scope: SCOPE,
          zernioUserId: 'someone',
          zernioWorkspaceId: `zw-${id}`,
          zernioWorkspaceName: id,
          connectedBy: 'someone',
          connectedAt: new Date().toISOString(),
          reconnectSince: null,
          renewingUntil: null,
          failure: null,
        } as Parameters<typeof storeZernioLogin>[2],
        { ...CLOUD, ...SECRETS },
      ),
    CLOUD,
  );

const settingsOf = (id: Workspace) => ({
  workspace: { id, name: id },
  allowedEmails: [COMPANY[id].domain],
  searchIntents: {
    instructions: COMPANY[id].question,
    products: [{ key: COMPANY[id].product, label: COMPANY[id].product, pitch: COMPANY[id].pitch }],
  },
  accounts: ACCOUNTS[id].map((customerId) => ({
    platform: customerId.startsWith('act_') ? 'meta' : 'google',
    customerId,
    socialAccountId: `connection-${id}`,
    profileId: 'p1',
    currency: 'EUR',
    timeZone: 'UTC',
    dailySpend: COMPANY[id].dailySpend,
  })),
});
const accountsOf = (id: Workspace, settings: object = settingsOf(id)) =>
  readAccounts(parseCompanyConfig({ raw: settings, source: `the settings of ${id}` }), id);

/** What the settings of every workspace start from. An account that names nothing holds these very objects, not copies. */
const theDefaults = () =>
  accountsOf('alpha', {
    ...settingsOf('alpha'),
    accounts: settingsOf('alpha').accounts.map(({ dailySpend: _, ...account }) => account),
  });
const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) Object.values(Object.freeze(value)).forEach(deepFreeze);
  return value;
};

beforeAll(async () => {
  // From here a check that writes into a default throws, in every test of this file.
  for (const value of [theDefaults(), DEFAULT_SCHEDULES, DEFAULT_SEARCH_INTENT_TEXTS]) deepFreeze(value);
  h.client = new PGlite();
  await h.client.exec('create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;');
  await migrate(drizzle(h.client, { casing: 'snake_case' }), {
    migrationsFolder: fileURLToPath(new URL('../../../../packages/core/drizzle', import.meta.url)),
  });
  await h.client.exec('grant select, insert, update, delete on all tables in schema public to madison_app;');
  await h.client.exec('grant usage, select on all sequences in schema public to madison_app;');
  for (const statement of tenantStatements([])) await h.client.exec(statement);
  await h.client.exec('set role madison_app');
}, 60_000);

beforeEach(async () => {
  vi.stubEnv('MADISON_MODE', 'cloud');
  vi.stubEnv('ZERNIO_URL', CLOUD.ZERNIO_URL);
  vi.stubEnv('DATABASE_URL', 'postgres://fake/db');
  vi.stubGlobal('fetch', vi.fn(fakeZernio));
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
  Object.assign(zernio, { calls: [], renewed: [], hold: null, answers: {}, made: null, onCreate: null });
  Object.assign(classifier, { asks: [], hold: null });
  asked.length = 0;
  used.length = 0;
  jobs.mockClear();
  await asOwner(async () => {
    for (const table of [
      ...TABLES,
      ...SEARCH_TABLES,
      SCORECARDS,
      'madison_rules_setup',
      'madison_own_rules',
      'madison_secrets',
      'madison_workspace_settings',
      'madison_workspaces',
    ])
      await h.client.exec(`delete from ${table}`);
    for (const id of WORKSPACES) {
      await h.client.query('insert into madison_workspaces (id, name, slug, created_at, updated_at) values ($1, $1, $1, now(), now())', [
        id,
      ]);
      // Only whether the row is there counts: with it a problem starts a review.
      await h.client.query(
        "insert into madison_secrets (workspace_id, name, sealed, last4, created_at, updated_at) values ($1, 'anthropic-api-key', 'made-up', 'none', now(), now())",
        [id],
      );
      await h.client.query(
        'insert into madison_workspace_settings (workspace_id, settings, created_at, updated_at) values ($1, $2::jsonb, now(), now())',
        [id, JSON.stringify(settingsOf(id))],
      );
      for (const customerId of ACCOUNTS[id]) {
        await h.client.query(
          `insert into madison_rules_setup (workspace_id, customer_id, platform, state, created_at, updated_at) values ($1, $2, $3, 'ready', now(), now())`,
          [id, customerId, customerId.startsWith('act_') ? 'meta' : 'google'],
        );
        // The check reads the changes since an hour ago.
        await h.client.query(
          `insert into madison_state (workspace_id, customer_id, change_event_cursor, created_at, updated_at) values ($1, $2, $3, now(), now())`,
          [id, customerId, new Date(Date.now() - 3_600_000).toISOString().replace('T', ' ').slice(0, 19)],
        );
      }
    }
  });
  for (const id of WORKSPACES) await connect(id);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('messages of two workspaces at the same time in one process', () => {
  it.each([1, 7, 42, 1234])('nothing crosses: no call, no row, no alert and no job (waits %i)', async (seed) => {
    zernio.seed = seed;
    const messages = [
      message('alpha', 'act_11'),
      message('bravo', 'act_21'),
      message('alpha', '1100000000'),
      message('bravo', '2100000000'),
    ];
    const outcomes = await Promise.all(messages.map(consume));
    expect(outcomes).toEqual(messages.map(() => ['done']));

    // The calls were mixed: the token changed many times from one call to the next.
    const order = zernio.calls.map(({ token }) => workspaceOf(token));
    expect(order.filter((id, index) => index > 0 && order[index - 1] !== id).length).toBeGreaterThan(10);
    for (const { account, token, path } of zernio.calls) {
      if (account) expect([path, ownerOf(account)]).toEqual([path, workspaceOf(token)]);
    }
    // The objects of a change are asked by the ids alone, which both workspaces have.
    expect(zernio.calls.filter(({ path }) => path === '/api/v1/ads/ad-sets')).toHaveLength(2);

    for (const table of TABLES)
      for (const row of await rowsOf(table)) {
        const of = row.workspace_id as Workspace;
        // The row of the orders is of the workspace, and names its ad accounts.
        if (row.customer_id === 'install:check-orders') {
          const named = Object.keys((row as unknown as { pending_findings: object }).pending_findings).map((key) =>
            key.slice(key.indexOf(':') + 1),
          );
          expect([of, ACCOUNTS[of]]).toEqual([of, expect.arrayContaining(named)]);
        } else if (row.customer_id) expect([table, ACCOUNTS[of]]).toEqual([table, expect.arrayContaining([row.customer_id])]);
        expect(JSON.stringify(row)).not.toContain(other(of));
      }
    for (const table of ['madison_findings', 'madison_events', 'madison_state'])
      for (const id of WORKSPACES) {
        const own = (await rowsOf(table)).filter((row) => row.workspace_id === id);
        expect([table, id, JSON.stringify(own).includes(`of ${id}`)]).toEqual([table, id, true]);
      }
    expect((await rowsOf('madison_sweeps')).map((row) => (row as unknown as { status: string }).status)).toEqual(Array(4).fill('ok'));
    expect(asked).toHaveLength(4);
    for (const [object, of] of asked) expect(object).toBe(of);
    // No line of the log names both, or gives one the words of the other.
    const lines = [console.log, console.info, console.warn, console.error].flatMap((log) => vi.mocked(log).mock.calls.map(String));
    expect(lines.length).toBeGreaterThan(8);
    for (const line of lines) expect([line, WORKSPACES.filter((id) => line.includes(id)).length < 2]).toEqual([line, true]);
    expect(jobs).toHaveBeenCalled();
    for (const [job] of jobs.mock.calls) {
      const text = JSON.stringify(job);
      expect(WORKSPACES.filter((id) => text.includes(id))).toHaveLength(1);
    }
  });

  it('two checks and a page of one workspace renew its login together: one renewal goes out, and all three go on', async () => {
    zernio.seed = 5;
    const page = () =>
      withRequestDatabase('postgres://h', () =>
        withMadisonRequest('alpha', async () => workspaceContext()?.zernioKey, { ...CLOUD, ...SECRETS }),
      );
    const [first, second, key] = await Promise.all([consume(message('alpha', 'act_11')), consume(message('alpha', '1100000000')), page()]);
    expect([first, second]).toEqual([['done'], ['done']]);
    expect(zernio.renewed).toEqual(['refresh-alpha']);
    expect(['access-alpha', 'new-access-alpha']).toContain(key);
    expect(new Set(zernio.calls.map(({ token }) => workspaceOf(token)))).toEqual(new Set(['alpha']));
  });
});

/** One value of `run` for each workspace, by its id. */
const forEach = <T>(run: (id: Workspace) => T) => Object.fromEntries(WORKSPACES.map((id) => [id, run(id)])) as Record<Workspace, T>;
/** Waits until each workspace came `times` times. */
const meeting = (times = 1) => {
  const came = forEach(() => 0);
  let open = () => {};
  const both = new Promise<void>((resolve) => (open = resolve));
  return (id: Workspace) => {
    came[id]++;
    if (WORKSPACES.every((one) => came[one] >= times)) open();
    return both;
  };
};
type Round = { seed: number; first: Workspace; way: 'the other sleeps' | 'in step' };
const ROUNDS: Round[] = [3, 11, 58].flatMap((seed) =>
  WORKSPACES.flatMap((first) => (['the other sleeps', 'in step'] as const).map((way) => ({ seed, first, way }))),
);
/** In the middle of a check of each kind: its settings are read, and what it does with them comes after. */
const MIDDLE: Record<'hourly' | 'daily' | 'weekly', (path: string, account: string | null) => boolean> = {
  hourly: (path) => path === '/api/v1/ads/activity',
  // Google's numbers come campaign by campaign, Meta's all at once.
  daily: (path, account) =>
    path === '/api/v1/ads/campaigns/500/analytics' || (path === '/api/v1/ads/insights' && !!account?.startsWith('act_')),
  weekly: (path) => path === '/api/v1/ads/search-terms',
};
/**
 * Runs the messages at the same time. No check goes on from the middle of its read before all of both workspaces are there: with no
 * overlap the test stops. Then the checks of `first` run to their end while the others still sleep there, or all go on in step.
 */
async function runAtOnce(messages: Array<ReturnType<typeof message>>, { seed, first, way }: Round) {
  zernio.seed = seed;
  used.length = 0;
  zernio.calls.length = 0;
  const defaults = structuredClone(theDefaults());
  const inTheRead = meeting(messages.length / 2);
  let wake = () => {};
  const firstEnded = new Promise<void>((resolve) => (wake = resolve));
  const arrived = new Set<string>();
  zernio.hold = async (token, path, account) => {
    const of = workspaceOf(token);
    // A check comes here once: what it reads from the same place later does not count.
    const check = `${of} ${account ?? 'google'}`;
    if (!messages.some(({ body }) => body.workspaceId === of && MIDDLE[body.kinds[0]](path, account)) || arrived.has(check)) return;
    arrived.add(check);
    await inTheRead(of);
    if (way === 'the other sleeps' && of !== first) await firstEnded;
  };
  const inTheQuestion = meeting();
  const bothAsk = messages.every(({ body }) => body.kinds[0] === 'weekly');
  classifier.hold = async (text) => {
    const of = WORKSPACES.find((id) => text === `search of ${id}`);
    if (of && bothAsk && way === 'in step') await inTheQuestion(of);
  };
  const inOrder = [...messages].sort((a, b) => Number(b.body.workspaceId === first) - Number(a.body.workspaceId === first));
  const runs = inOrder.map((one) => ({ of: one.body.workspaceId, outcome: consume(one) }));
  void Promise.allSettled(runs.filter(({ of }) => of === first).map(({ outcome }) => outcome)).then(wake);
  expect(await Promise.all(runs.map(({ outcome }) => outcome))).toEqual(messages.map(() => ['done']));
  zernio.hold = null;
  classifier.hold = null;
  expect(arrived.size).toBe(messages.length);
  const sweeps = (await rowsOf('madison_sweeps')) as unknown as Array<{ status: string }>;
  expect(new Set(sweeps.map(({ status }) => status))).toEqual(new Set(['ok']));

  // Each read of Zernio with the login of its own workspace.
  expect(new Set(zernio.calls.map(({ token }) => workspaceOf(token)))).toEqual(new Set(WORKSPACES));
  for (const { account, connection, token, path } of zernio.calls) {
    if (account) expect([path, ownerOf(account)]).toEqual([path, workspaceOf(token)]);
    if (connection) expect([path, connection]).toEqual([path, `connection-${workspaceOf(token)}`]);
  }
  // Each check had the limits of its own workspace, also after it ended, and the defaults are as they were.
  expect(used).toHaveLength(messages.length);
  for (const { of, config } of used)
    expect([of, config]).toEqual([of, accountsOf(of).find(({ customerId }) => customerId === config.customerId)]);
  const leastSpend = (id: Workspace) => new Set(used.filter(({ of }) => of === id).map(({ config }) => config.keywordAudit.minTermSpend));
  expect([leastSpend('alpha'), leastSpend('bravo')]).toEqual([new Set([1]), new Set([10])]);
  expect(theDefaults()).toEqual(defaults);
}

/** What the weekly checks of `ids` asked and stored: each only what is of its own company. */
async function expectOwnSearches(ids: readonly Workspace[]) {
  // The small search is worth a look only by the limits of the small account.
  const textsOf = (id: Workspace) =>
    [`keyword of ${id}`, `search of ${id}`, SAME_SEARCH, UNWANTED.alpha, UNWANTED.bravo, ...(id === 'alpha' ? [SMALL_SEARCH] : [])].sort();
  const askedBy = (id: Workspace) =>
    classifier.asks.filter(({ question }) => question === COMPANY[id].question).map(({ text, products }) => ({ text, products }));
  expect(classifier.asks).toHaveLength(ids.flatMap(textsOf).length);
  for (const id of ids)
    expect([id, askedBy(id).sort((a, b) => (a.text < b.text ? -1 : 1))]).toEqual([
      id,
      textsOf(id).map((text) => ({ text, products: { [COMPANY[id].product]: COMPANY[id].pitch } })),
    ]);
  const stored = async (table: string, id: Workspace) =>
    ((await rowsOf(table)) as unknown as Array<{ workspace_id: Workspace; text: string; intent: string; signals?: string[] }>)
      .filter((row) => row.workspace_id === id)
      .sort((a, b) => (a.text < b.text ? -1 : 1));
  for (const id of WORKSPACES) {
    const own = ids.includes(id) ? textsOf(id).map((text) => [text, COMPANY[id].product]) : [];
    for (const table of ['madison_search_intents', 'madison_keyword_audit_items'])
      expect([table, id, (await stored(table, id)).map(({ text, intent }) => [text, intent])]).toEqual([table, id, own]);
    // The words of the brain: a search that one company does not pay for is a good one for the other.
    const flagged = (await stored('madison_keyword_audit_items', id)).filter(({ signals }) => signals?.includes('off-brand'));
    expect([id, flagged.map(({ text }) => text)]).toEqual([id, ids.includes(id) ? [UNWANTED[id]] : []]);
  }
}

/** A person of each company changed one campaign in both ad accounts. The tool does not say that it was a person: only the address does. */
const PEOPLE = {
  alpha: { actor: `person${COMPANY.alpha.domain}`, campaign: '500' },
  bravo: { actor: `person${COMPANY.bravo.domain}`, campaign: '501' },
};
const ACTIVITY = '/api/v1/ads/activity';
const STATUS = '/api/v1/automations/s1/checks';
/** Google stopped both campaigns: critical, unless a person of the own company changed the campaign in the last day. */
const stopped = (check: string) => ({
  checks: WORKSPACES.map((id) => ({
    checkedAt: new Date().toISOString(),
    outcome: 'triggered',
    event: 'campaign.status_changed',
    eventId: `${check}-${PEOPLE[id].campaign}`,
    subject: { id: PEOPLE[id].campaign },
    facts: { status: 'NOT_ELIGIBLE', previousStatus: 'ELIGIBLE', reasons: '', previousReasons: '', name: null },
  })),
  nextCursor: null,
});
async function peopleChangeCampaigns() {
  const changes = {
    data: WORKSPACES.map((id) => ({
      event_type: 'UPDATE',
      event_time: new Date().toISOString().replace('T', ' ').slice(0, 19),
      actor_name: PEOPLE[id].actor,
      object_type: 'CAMPAIGN',
      object_resource_name: `customers/1/campaigns/${PEOPLE[id].campaign}`,
      application_name: 'INTERNAL_TOOL',
      changed_fields: ['name'],
    })),
  };
  zernio.answers = {
    '/api/v1/automations': () => ({ automations: [{ id: 's1', name: 'Status', status: 'active' }], nextCursor: null }),
    // The Meta accounts have their usual change, whose objects are asked by ids that both workspaces have.
    [ACTIVITY]: (query) => (query.get('adAccountId')?.startsWith('act_') ? undefined : changes),
    [STATUS]: () => stopped('first'),
  };
  await asOwner(async () => {
    for (const id of WORKSPACES)
      await h.client.query(
        `insert into madison_own_rules (workspace_id, customer_id, rule_checks, created_at, updated_at) values ($1, $2, '{"s1":"status-flip"}', now(), now())`,
        [id, ACCOUNTS[id][1]],
      );
  });
}
/** The severity of each stopped campaign in the hourly checks of `ids`: only the change of an own person makes it a small thing. */
async function expectOwnPeople(ids: readonly Workspace[]) {
  const rows = (await rowsOf('madison_findings')) as unknown as Array<{
    workspace_id: Workspace;
    check_key: string;
    severity: string;
    scope: { campaignId: string };
  }>;
  for (const id of WORKSPACES) {
    const found = rows.filter((row) => row.workspace_id === id && row.check_key === 'status-flip');
    expect([id, Object.fromEntries(found.map(({ scope, severity }) => [scope.campaignId, severity]))]).toEqual([
      id,
      ids.includes(id) ? { [PEOPLE[id].campaign]: 'info', [PEOPLE[other(id)].campaign]: 'critical' } : {},
    ]);
  }
}

describe('two companies with other products, people and limits, in checks that overlap', () => {
  it.each(ROUNDS)(
    'weekly: the classifier hears of the own products only, and its answers stay: $first first, $way (waits $seed)',
    async (round) => {
      await runAtOnce(
        WORKSPACES.map((id) => message(id, ACCOUNTS[id][1], 'weekly')),
        round,
      );
      await expectOwnSearches(WORKSPACES);
    },
  );

  it.each(ROUNDS)('daily: each scorecard has the numbers of its own account: $first first, $way (waits $seed)', async (round) => {
    await runAtOnce(
      WORKSPACES.flatMap((id) => ACCOUNTS[id].map((customerId) => message(id, customerId, 'daily'))),
      round,
    );
    const rows = (await rowsOf(SCORECARDS)) as unknown as Array<{
      workspace_id: Workspace;
      customer_id: string;
      campaign_name: string;
      day: { spend: number };
    }>;
    for (const id of WORKSPACES)
      expect(
        rows
          .filter((row) => row.workspace_id === id)
          .map((row) => [row.customer_id, row.campaign_name, row.day.spend])
          .sort(),
      ).toEqual(ACCOUNTS[id].map((customerId) => [customerId, `Campaign of ${id}`, COMPANY[id].dailySpend]).sort());
  });

  it.each(ROUNDS.flatMap((round) => WORKSPACES.map((weekly) => ({ ...round, weekly }))))(
    'weekly in $weekly while the other one runs its hourly check: $first first, $way (waits $seed)',
    async ({ weekly, ...round }) => {
      const hourly = other(weekly);
      await peopleChangeCampaigns();
      await runAtOnce([message(weekly, ACCOUNTS[weekly][1], 'weekly'), message(hourly, ACCOUNTS[hourly][1])], round);
      await expectOwnSearches([weekly]);
      await expectOwnPeople([hourly]);
    },
  );

  it.each(ROUNDS)('hourly: a person of one company is a stranger in the other: $first first, $way (waits $seed)', async (round) => {
    // The changes that the check itself just read.
    await peopleChangeCampaigns();
    await runAtOnce(
      WORKSPACES.flatMap((id) => ACCOUNTS[id].map((customerId) => message(id, customerId))),
      round,
    );
    await expectOwnPeople(WORKSPACES);

    // The changes that are stored: the next check reads no new one.
    await asOwner(() => h.client.exec('delete from madison_findings'));
    zernio.answers[ACTIVITY] = () => ({ data: [] });
    zernio.answers[STATUS] = () => stopped('second');
    const after = new Date().toISOString();
    const next = WORKSPACES.map((id) => message(id, ACCOUNTS[id][1]));
    await runAtOnce(
      next.map((one) => ({ ...one, id: `${one.id}-next`, body: { ...one.body, after } })),
      round,
    );
    await expectOwnPeople(WORKSPACES);

    // The pages of both, open at the same time: who made each change, by the code and by the filter of the database.
    const onThePage = meeting();
    let read = () => {};
    const firstRead = new Promise<void>((resolve) => (read = resolve));
    const page = (id: Workspace) =>
      withRequestDatabase('postgres://h', () =>
        withMadisonRequest(
          id,
          async () => {
            await onThePage(id);
            if (id !== round.first) await firstRead;
            const list = (origin?: 'staff' | 'platform') =>
              listEvents(getDb(), { workspaceId: id, customerId: ACCOUNTS[id][1], since: null, type: 'change', origin, limit: 10 });
            const actors = async (origin: 'staff' | 'platform') => (await list(origin)).map(({ actor }) => actor);
            const madeBy = (await list()).map(({ actor, details }) => [
              actor,
              changeOrigin({ actor, client: details?.change?.client ?? null }),
            ]);
            const seen = { madeBy: Object.fromEntries(madeBy), staff: await actors('staff'), platform: await actors('platform') };
            if (id === round.first) read();
            return seen;
          },
          { ...CLOUD, ...SECRETS },
        ),
      );
    const pages = await Promise.all(WORKSPACES.map(async (id) => [id, await page(id)] as const));
    for (const [id, seen] of pages) {
      const [own, stranger] = [PEOPLE[id].actor, PEOPLE[other(id)].actor];
      expect([id, seen]).toEqual([id, { madeBy: { [own]: 'staff', [stranger]: 'platform' }, staff: [own], platform: [stranger] }]);
    }
  });
});

describe('a read that fails while the results are stored', () => {
  it('takes them back, so the next check finds the problem as a new one and starts its review', async () => {
    const query = h.client.query.bind(h.client);
    const failing = vi.spyOn(h.client, 'query').mockImplementation(async (text, ...rest) => {
      if (/^select .* from "madison_agent_jobs"/s.test(text)) throw new Error('the connection was cut');
      return query(text, ...rest);
    });
    expect(await consume(message('alpha', 'act_11'))).toEqual(['done']);
    failing.mockRestore();
    expect(await rowsOf('madison_findings')).toEqual([]);
    expect(await rowsOf('madison_sweeps')).toEqual([expect.objectContaining({ status: 'failed' })]);
    expect(jobs).not.toHaveBeenCalled();
    const next = message('alpha', 'act_11');
    expect(await consume({ ...next, id: 'next', body: { ...next.body, after: new Date().toISOString() } } as never)).toEqual(['done']);
    expect(jobs).toHaveBeenCalledOnce();
  });
});

describe('the same message once more', () => {
  const states = async () =>
    ((await rowsOf('madison_sweeps')) as unknown as Array<{ status: string; error: string | null }>)
      .map(({ status, error }) => [status, error])
      .sort();

  it('a first run that still lives stores nothing and asks for no job after the next delivery took its place', async () => {
    zernio.seed = 3;
    let wake = () => {};
    const asleep = new Promise<void>((resolve) => (wake = resolve));
    let first = true;
    let slept = () => {};
    const sleeps = new Promise<void>((resolve) => (slept = resolve));
    // The first call of the first run waits until the test wakes it.
    zernio.hold = async () => {
      if (!first) return;
      first = false;
      slept();
      await asleep;
    };
    const old = message('alpha', 'act_11');
    const lost = consume(old);
    await sleeps;
    // Another message of the ad account does not take its place.
    const second = { ...message('alpha', 'act_11'), id: 'another' };
    expect(await consume(second)).toEqual(['retry']);
    const again = { ...message('alpha', 'act_11'), attempts: 2 };
    expect(await consume(again)).toEqual(['done']);
    const after = async () => JSON.stringify(await Promise.all(TABLES.map(rowsOf)));
    const stored = await after();
    expect(jobs).toHaveBeenCalledTimes(1);
    wake();
    expect(await lost).toEqual(['retry']);
    expect(await after()).toBe(stored);
    expect(jobs).toHaveBeenCalledTimes(1);
    expect(await states()).toEqual([
      ['failed', 'abandoned: its message came again'],
      ['ok', null],
    ]);
    // The other message comes again: the check of this hour is done.
    expect(await consume({ ...second, attempts: 2 })).toEqual(['done']);
    expect(await states()).toHaveLength(2);
  });
});

describe('orders for alerts', () => {
  const orders: RulesOrder[] = [];
  beforeEach(async () => {
    zernio.seed = 3;
    zernio.made = { alpha: [], bravo: [] };
    orders.length = 0;
    vi.mocked(bindings.SWEEPS.sendBatch).mockClear();
    setCloudRulesQueue(async (order) => void orders.push(order));
    await asOwner(() => h.client.exec('delete from madison_rules_setup'));
  });
  afterEach(() => setCloudRulesQueue(null));

  /** The person chooses the ad account, in a request of the web app. */
  const press = async (id: Workspace, customerId: string, over: object = {}) => {
    const platform = customerId.startsWith('act_') ? 'meta' : 'google';
    const started = await withRequestDatabase('postgres://h', () =>
      withMadisonRequest(id, () => startRulesAfterChoice({ platform, customerId, picked: true, ...over }), { ...CLOUD, ...SECRETS }),
    );
    expect(started?.ordered).toBe(true);
    return delivery(orders.at(-1)!);
  };
  const delivery = (body: object, attempts = 1) => ({ id: 'order', body, attempts, ack: vi.fn(), retry: vi.fn() });
  const rowOf = async (customerId: string) =>
    (await rowsOf('madison_rules_setup')).find((row) => row.customer_id === customerId) as unknown as { state: string; made: number };
  const namesOf = (id: Workspace, customerId: string) =>
    zernio
      .made![id].filter(({ adAccountId, trigger }) => adAccountId === customerId || JSON.stringify(trigger)?.includes(customerId))
      .map(({ name }) => name);
  const unique = (names: string[]) => expect(names).toEqual([...new Set(names)]);

  it('are made for two workspaces at the same time, and nothing crosses', async () => {
    const all = [
      await press('alpha', 'act_11'),
      await press('bravo', 'act_21'),
      await press('alpha', '1100000000'),
      await press('bravo', '2100000000'),
    ];
    expect((await rowsOf('madison_rules_setup')).map((row) => (row as unknown as { state: string }).state)).toEqual(
      Array(4).fill('making'),
    );
    expect(zernio.calls).toEqual([]);
    expect(await Promise.all(all.map(consume))).toEqual(all.map(() => ['done']));
    const order = zernio.calls.map(({ token }) => workspaceOf(token));
    expect(order.filter((id, index) => index > 0 && order[index - 1] !== id).length).toBeGreaterThan(10);
    for (const { account, token } of zernio.calls) if (account) expect(ownerOf(account)).toBe(workspaceOf(token));
    for (const id of WORKSPACES) {
      const text = JSON.stringify(zernio.made![id]);
      for (const theirs of [...ACCOUNTS[other(id)], `connection-${other(id)}`]) expect(text).not.toContain(theirs);
      for (const customerId of ACCOUNTS[id]) {
        expect(namesOf(id, customerId).length).toBeGreaterThan(3);
        unique(namesOf(id, customerId));
        expect(await rowOf(customerId)).toMatchObject({ workspace_id: id, state: 'ready' });
      }
    }
    for (const row of await rowsOf('madison_own_rules')) {
      const { rule_checks: ids } = row as unknown as { rule_checks: Record<string, string> };
      expect(Object.keys(ids).filter((id) => !id.startsWith(row.workspace_id))).toEqual([]);
    }
    // An order is no check: it uses no place of the workspace's caps.
    expect(asked).toEqual([]);
    const lines = [console.log, console.info, console.warn, console.error].flatMap((log) => vi.mocked(log).mock.calls.map(String));
    for (const line of lines) expect([line, WORKSPACES.filter((id) => line.includes(id)).length < 2]).toEqual([line, true]);
  });

  it('are made once when the same order comes twice, at the same time or again later', async () => {
    const one = await press('alpha', 'act_11');
    const outcomes = await Promise.all([consume(one), consume(delivery(one.body))]);
    expect(outcomes.flat()).toContain('done');
    const made = creates().length;
    unique(namesOf('alpha', 'act_11'));
    expect(await consume(delivery(one.body, 2))).toEqual(['done']);
    expect(creates()).toHaveLength(made);
    expect(await rowOf('act_11')).toMatchObject({ state: 'ready' });
  });

  describe('of a try that was cut', () => {
    const MINUTE = 60_000;
    let start = 0;
    let wanted = 0;
    beforeEach(async () => {
      await consume(await press('bravo', 'act_21'));
      wanted = namesOf('bravo', 'act_21').length;
      start = Date.now();
      vi.useFakeTimers({ toFake: ['Date'], now: start });
    });
    afterEach(() => void vi.useRealTimers());
    /** The process of the first try ends 15 s after its start, while it asks for the third alert. */
    const cut = async () => {
      const one = await press('alpha', 'act_11');
      const before = creates().length;
      let stopped = () => {};
      const inTheMiddle = new Promise<void>((resolve) => (stopped = resolve));
      zernio.onCreate = async (count) => {
        if (count - before === 1) vi.setSystemTime(start + 15_000);
        if (count - before === 3) await (stopped(), new Promise(() => {}));
      };
      void consume(one);
      await inTheMiddle;
      zernio.onCreate = null;
      expect(namesOf('alpha', 'act_11')).toHaveLength(2);
      return one.body;
    };
    /** The queue brings the order again from `first` on, each time after the wait that the consumer asks for. The seconds of each delivery. */
    const deliver = async (body: object, first: number) => {
      const times: number[] = [];
      for (let at = first, attempts = 2; ; attempts++) {
        vi.setSystemTime(start + at * 1000);
        times.push(at);
        const next = delivery(body, attempts);
        const [outcome] = await consume(next);
        if (outcome !== 'retry') return { times, outcome };
        at += (next.retry.mock.calls[0] as unknown as [{ delaySeconds: number }])[0].delaySeconds;
      }
    };
    const isWhole = async () => {
      expect(namesOf('alpha', 'act_11')).toHaveLength(wanted);
      unique(namesOf('alpha', 'act_11'));
      expect(await rowOf('act_11')).toMatchObject({ state: 'ready' });
    };

    it('are finished some minutes later, by the same order', async () => {
      const body = await cut();
      expect(await deliver(body, 49)).toEqual({ times: [49, 169, 409], outcome: 'done' });
      await isWhole();
      // And once more, too late: nothing is made.
      const made = creates().length;
      expect(await consume(delivery(body, 5))).toEqual(['done']);
      expect(creates()).toHaveLength(made);
    });

    it('are not taken from a try of an older version before its own time is over: it says nothing between two alerts', async () => {
      const body = await cut();
      await asOwner(() =>
        h.client.query("update madison_rules_setup set locked_until = $1 where customer_id = 'act_11'", [
          new Date(start + 15 * MINUTE).toISOString(),
        ]),
      );
      const made = creates().length;
      for (const minutes of [1, 5, 14]) {
        vi.setSystemTime(start + minutes * MINUTE);
        expect(await consume(delivery(body, 2))).toEqual(['retry']);
      }
      expect(creates()).toHaveLength(made);
      vi.setSystemTime(start + 15 * MINUTE + 1000);
      expect(await consume(delivery(body, 3))).toEqual(['done']);
      await isWhole();
    });

    it('are made once when the order and the hourly check come at the moment that the hold ends', async () => {
      const body = await cut();
      vi.setSystemTime(start + 5 * MINUTE);
      const [check, order] = await Promise.all([consume(message('alpha', 'act_11')), consume(delivery(body, 2))]);
      expect(check).toEqual(['done']);
      if (order[0] === 'retry') expect(await consume(delivery(body, 3))).toEqual(['done']);
      await isWhole();
    });

    it('are made once when a person chooses the ad account again at the moment that the hold ends', async () => {
      const body = await cut();
      vi.setSystemTime(start + 5 * MINUTE);
      const again = await press('alpha', 'act_11');
      const outcomes = await Promise.all([consume(again), consume(delivery(body, 2)), consume(message('alpha', 'act_11'))]);
      expect(outcomes.flat()).toContain('done');
      if (outcomes[0]![0] === 'retry') expect(await consume(delivery(again.body, 2))).toEqual(['done']);
      await isWhole();
    });

    it('are not made by the first try when it wakes up after another one made them', async () => {
      const one = await press('alpha', 'act_11');
      const before = creates().length;
      let wake = () => {};
      const asleep = new Promise<void>((resolve) => (wake = resolve));
      let slept = () => {};
      const sleeps = new Promise<void>((resolve) => (slept = resolve));
      // It has made its rules, and reads the lists before the last one, the automation.
      zernio.hold = async () => {
        if (creates().length - before < 3 || zernio.calls.at(-1)!.method === 'POST') return;
        zernio.hold = null;
        slept();
        await asleep;
      };
      const first = consume(one);
      await sleeps;
      expect(namesOf('alpha', 'act_11').length).toBeLessThan(wanted);
      vi.setSystemTime(start + 5 * MINUTE);
      expect(await consume(delivery(one.body, 2))).toEqual(['done']);
      await isWhole();
      const made = creates().length;
      wake();
      // Its order comes again, and finds all of them.
      expect(await first).toEqual(['retry']);
      expect(creates()).toHaveLength(made);
      await isWhole();
      expect(await consume(delivery(one.body, 3))).toEqual(['done']);
      expect(creates()).toHaveLength(made);
    });

    it('are not made twice when the answer of the database to a longer hold was lost', async () => {
      const query = h.client.query.bind(h.client);
      let longer = 0;
      const losing = vi.spyOn(h.client, 'query').mockImplementation(async (text, ...rest) => {
        const answer = await query(text, ...rest);
        // The third one: the try has made an alert.
        if (/^update "madison_rules_setup" set "locked_until" = \$1, "updated_at" = \$2 where .*>=/.test(text) && ++longer === 3)
          throw new Error('the connection was cut');
        return answer;
      });
      const one = await press('alpha', 'act_11');
      try {
        await consume(one);
      } finally {
        losing.mockRestore();
      }
      expect(longer).toBe(3);
      expect(namesOf('alpha', 'act_11').length).toBeLessThan(wanted);
      // The try still knows its row, and says there how it ended.
      expect(await rowOf('act_11')).toMatchObject({ state: 'failed', locked_until: null });
      vi.setSystemTime(start + 60 * MINUTE);
      expect(await consume(message('alpha', 'act_11'))).toEqual(['done']);
      await isWhole();
    });
  });

  it('have no double when the hourly check of the same ad account runs at the same time', async () => {
    const one = await press('alpha', 'act_11');
    const [check, order] = await Promise.all([consume(message('alpha', 'act_11')), consume(one)]);
    expect(check).toEqual(['done']);
    if (order[0] === 'retry') expect(await consume(delivery(one.body, 2))).toEqual(['done']);
    unique(namesOf('alpha', 'act_11'));
    expect(namesOf('alpha', 'act_11').length).toBeGreaterThan(3);
    expect(await rowOf('act_11')).toMatchObject({ state: 'ready' });
  });

  it('are made by the next hourly check when the order is lost', async () => {
    await press('alpha', 'act_11');
    expect(await consume(message('alpha', 'act_11'))).toEqual(['done']);
    expect(await rowOf('act_11')).toMatchObject({ state: 'ready' });
    expect(namesOf('alpha', 'act_11').length).toBeGreaterThan(3);
  });

  it('do not bring back an alert that a person deleted', async () => {
    await consume(await press('alpha', 'act_11'));
    const deleted = zernio.made!.alpha.shift()!;
    const made = creates().length;
    expect(await consume(await press('alpha', 'act_11'))).toEqual(['done']);
    expect(creates()).toHaveLength(made);
    expect(namesOf('alpha', 'act_11')).not.toContain(deleted.name);
    expect(await rowOf('act_11')).toMatchObject({ state: 'ready' });
  });

  it('ask for the one check that reads the new alerts, only after the set-up, and only in their workspace', async () => {
    const checks = () => vi.mocked(bindings.SWEEPS.sendBatch).mock.calls.flatMap(([batch]) => [...batch].map(({ body }) => body));
    await consume(await press('alpha', 'act_11', { check: true }));
    expect(checks()).toEqual([]);
    await asOwner(() =>
      h.client.exec(
        "insert into madison_state (workspace_id, customer_id, created_at, updated_at) values ('bravo', 'install:setup-done', now(), now())",
      ),
    );
    await consume(await press('bravo', 'act_21', { check: true }));
    expect(checks().length).toBeGreaterThan(0);
    for (const body of checks()) expect(body).toMatchObject({ workspaceId: 'bravo', kinds: ['hourly'] });
  });

  describe('while an owner saves a new time of the daily check', () => {
    /** A request and a message have a context each, also when one starts in the middle of the other. */
    const outside = AsyncLocalStorage.snapshot();
    const consumeApart = (one: Parameters<typeof consume>[0]) => outside(() => consume(one));
    const inApp = <T>(run: () => Promise<T>) =>
      outside(() => withRequestDatabase('postgres://h', () => withMadisonRequest('alpha', run, { ...CLOUD, ...SECRETS })));
    const times = { dailyHour: 9 };
    /** As the page does it: first what would change, then the save of what the person saw. */
    const save = async (seen: string) => (await inApp(() => saveCheckSettings({ times, seen }))).saved;
    const seenNow = async () => (await inApp(() => previewCheckSettings({ times }))).version;
    /** The times of the daily alerts at Zernio. */
    const madeAt = () => [
      ...new Set(
        zernio.made!.alpha.flatMap(
          ({ schedule }) => (schedule as { times?: { at: string }[] } | undefined)?.times?.map(({ at }) => at) ?? [],
        ),
      ),
    ];
    afterEach(() => void Object.assign(h, { beforeClaim: null, beforeStore: null }));

    it('have the new time when the save ends just before the order takes the ad account', async () => {
      const one = await press('alpha', 'act_11', { isNew: true });
      const seen = await seenNow();
      h.beforeClaim = async () => {
        h.beforeClaim = null;
        expect(await save(seen)).toBe(true);
      };
      expect(await consume(one)).toEqual(['done']);
      expect(madeAt()).toEqual(['08:00']);
      expect(await rowOf('act_11')).toMatchObject({ state: 'ready' });
      // Nothing is behind the settings.
      expect(JSON.stringify(await rowsOf('madison_state'))).not.toContain('behind');
    });

    it('wait for the end of a save that looked before the order took the ad account, and then have the new time', async () => {
      const one = await press('alpha', 'act_11');
      const seen = await seenNow();
      const first = { order: null as unknown };
      h.beforeStore = async () => {
        h.beforeStore = null;
        first.order = await consumeApart(one);
      };
      expect(await save(seen)).toBe(true);
      // The ad account is free, so the next delivery has no 15 minutes to wait.
      expect(await consume(delivery(one.body, 2))).toEqual(['done']);
      expect(madeAt()).toEqual(['08:00']);
      expect(first.order).toEqual(['retry']);
      expect(await rowOf('act_11')).toMatchObject({ state: 'ready' });
    });

    it('are not left behind by a save whose hold ended while Zernio was slow: that save stores nothing', async () => {
      const one = await press('alpha', '1100000000');
      const seen = await seenNow();
      // The save looked at the first ad account, and reads the alerts of the second one.
      zernio.hold = async (_token, _path, account) => {
        if (account !== 'act_11') return;
        zernio.hold = null;
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 100_000 });
        expect(await consumeApart(one)).toEqual(['done']);
      };
      await expect(save(seen).finally(() => vi.useRealTimers())).rejects.toThrow('Zernio took too long');
      expect(madeAt()).toEqual(['06:00']);
      // The next save knows them, and asks before it changes them.
      expect((await inApp(() => previewCheckSettings({ times }))).change.length).toBeGreaterThan(0);
    });

    it('wait for a save that stopped with its process only until its hold ends', async () => {
      const one = await press('alpha', 'act_11');
      const holds = (until: string) =>
        asOwner(() =>
          h.client.exec(`insert into madison_state (workspace_id, customer_id, pending_findings, created_at, updated_at)
            values ('alpha', 'install:check-save', jsonb_build_object('until', '${until}'), now(), now())
            on conflict (workspace_id, customer_id) do update set pending_findings = excluded.pending_findings`),
        );
      await holds(new Date(Date.now() + 60_000).toISOString());
      expect(await consume(one)).toEqual(['retry']);
      // The hourly check makes none either.
      await consume(message('alpha', 'act_11'));
      expect(creates()).toEqual([]);
      await holds(new Date(Date.now() - 1_000).toISOString());
      expect(await consume(delivery(one.body, 2))).toEqual(['done']);
      // The usual time of this platform.
      expect(madeAt()).toEqual(['21:00']);
    });
  });

  it.each(['suspended', 'deleting'])('are not made in a workspace that is %s meanwhile', async (state) => {
    const one = await press('alpha', 'act_11');
    await asOwner(() => h.client.query("update madison_workspaces set status = $1 where id = 'alpha'", [state]));
    expect(await consume(one)).toEqual(['dropped']);
    expect(one.ack).toHaveBeenCalledOnce();
    expect(creates()).toEqual([]);
  });

  it('are not made while the workflow stopped all of Madison', async () => {
    const one = await press('alpha', 'act_11');
    bindings.MADISON_SERVICE_STOPPED = '1';
    try {
      expect(await consume(one)).toEqual(['dropped']);
    } finally {
      delete bindings.MADISON_SERVICE_STOPPED;
    }
    expect(creates()).toEqual([]);
    // The stop is over: the next hourly check makes them.
    expect(await consume(message('alpha', 'act_11'))).toEqual(['done']);
    expect(await rowOf('act_11')).toMatchObject({ state: 'ready' });
  });

  it('are dropped when the ad account is gone or the order is a day old, and wait while the workspace cannot be read', async () => {
    const one = await press('alpha', 'act_11');
    expect(await consume(delivery({ ...one.body, customerId: 'act_99' }))).toEqual(['dropped']);
    const old = new Date(Date.now() - 25 * 3_600_000).toISOString();
    expect(await consume(delivery({ ...one.body, at: old }))).toEqual(['dropped']);
    const query = h.client.query.bind(h.client);
    const failing = vi.spyOn(h.client, 'query').mockImplementation(async (text, ...rest) => {
      if (text.includes('madison_workspaces')) throw new Error('the connection was cut');
      return query(text, ...rest);
    });
    expect(await consume(delivery(one.body))).toEqual(['retry']);
    expect(await consume(delivery(one.body, 8))).toEqual(['dropped']);
    failing.mockRestore();
    expect(creates()).toEqual([]);
  });
});
