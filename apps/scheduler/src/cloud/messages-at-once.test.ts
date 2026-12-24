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
}));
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
import { withWorkspace } from '@madison/core/db/client';
import { withMadisonRequest } from '@madison/core/madison/workspaces';
import { workspaceContext } from '@madison/core/madison/workspace-context';
import { storeZernioLogin } from '@madison/core/madison/zernio-login/login';
import { consumeSweeps } from './consume';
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
const other = (id: Workspace): Workspace => (id === 'alpha' ? 'bravo' : 'alpha');
const ownerOf = (customerId: string | null) => WORKSPACES.find((id) => customerId && ACCOUNTS[id].includes(customerId));

/** Zernio: each token belongs to a workspace, and each answer has the name of that workspace in all its texts. */
const zernio = {
  calls: [] as Array<{ path: string; token: string; account: string | null }>,
  renewed: [] as string[],
  seed: 1,
  /** What each call waits for, when it is set. */
  hold: null as ((token: string) => Promise<void>) | null,
};
const pause = () => {
  // A row of numbers that is the same in each run of the test.
  zernio.seed = (zernio.seed * 48_271) % 2_147_483_647;
  return new Promise<void>((resolve) => setTimeout(resolve, zernio.seed % 6));
};
const workspaceOf = (token: string): Workspace => WORKSPACES.find((id) => token.includes(id))!;
const answerOf = (path: string, query: URLSearchParams, of: Workspace): unknown => {
  const now = new Date().toISOString();
  const page = { page: 1, pages: 1 };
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
const fakeZernio = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const request = new Request(input, init);
  const { pathname, searchParams } = new URL(request.url);
  if (request.method === 'POST' && pathname.endsWith('/oauth/token')) {
    const refresh = new URLSearchParams(await request.text()).get('refresh_token')!;
    await pause();
    zernio.renewed.push(refresh);
    const of = workspaceOf(refresh);
    return Response.json({ access_token: `new-access-${of}`, refresh_token: `new-refresh-${of}`, expires_in: 3600, scope: SCOPE });
  }
  const token = request.headers.get('authorization')?.replace('Bearer ', '') ?? '';
  zernio.calls.push({ path: pathname, token, account: searchParams.get('adAccountId') });
  await zernio.hold?.(token);
  await pause();
  const answer = Response.json(answerOf(pathname, searchParams, workspaceOf(token)));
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
  BRAIN: { get: async () => null, head: async () => null, list: async () => ({ objects: [], truncated: false }) },
  ...CLOUD,
  ...SECRETS,
} as unknown as SchedulerBindings;

const HOUR = () => new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000).toISOString();
const message = (workspaceId: Workspace, customerId: string) => ({
  id: `m-${customerId}`,
  body: { v: 1, workspaceId, customerId, hour: HOUR(), kinds: ['hourly'] },
  attempts: 1,
  ack: vi.fn(),
  retry: vi.fn(),
});
/** One call of the queue, as `queue` of the Worker makes it. */
const consume = (one: ReturnType<typeof message>) =>
  withRequestDatabase(
    'postgres://h',
    () =>
      consumeSweeps(
        [one],
        cloudSweepDeps(bindings, () => {}),
      ),
    undefined,
    2,
  );

const asOwner = async <T>(run: () => Promise<T>): Promise<T> => {
  await h.client.exec('reset role');
  try {
    return await run();
  } finally {
    await h.client.exec('set role madison_app');
  }
};
const TABLES = ['madison_sweeps', 'madison_findings', 'madison_events', 'madison_state', 'madison_agent_jobs', 'madison_feed_items'];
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

beforeAll(async () => {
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
  Object.assign(zernio, { calls: [], renewed: [], hold: null });
  asked.length = 0;
  jobs.mockClear();
  await asOwner(async () => {
    for (const table of [
      ...TABLES,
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
      const settings = {
        workspace: { id, name: id },
        accounts: ACCOUNTS[id].map((customerId) => ({
          platform: customerId.startsWith('act_') ? 'meta' : 'google',
          customerId,
          socialAccountId: `connection-${id}`,
          profileId: 'p1',
          currency: 'EUR',
          timeZone: 'UTC',
        })),
      };
      // Only whether the row is there counts: with it a problem starts a review.
      await h.client.query(
        "insert into madison_secrets (workspace_id, name, sealed, last4, created_at, updated_at) values ($1, 'anthropic-api-key', 'made-up', 'none', now(), now())",
        [id],
      );
      await h.client.query(
        'insert into madison_workspace_settings (workspace_id, settings, created_at, updated_at) values ($1, $2::jsonb, now(), now())',
        [id, JSON.stringify(settings)],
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
        if (row.customer_id) expect([table, ACCOUNTS[of]]).toEqual([table, expect.arrayContaining([row.customer_id])]);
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
