import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Madison's alerts when a person chooses the ad account through another login, with the real statements on the real migrations and a Zernio that
// keeps the rules of each connection.

const h = vi.hoisted(() => ({
  api: null as unknown,
  v2: null as unknown,
  readOnly: null as string | null,
  accounts: [] as object[],
  db: null as unknown,
  behind: vi.fn(async (_customerId: string) => {}),
  /** What another person saves just before the try reads the settings again. */
  beforeRead: null as (() => void) | null,
}));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => h.db }));
vi.mock('@madison/core/madison/user-rules/zernio-rules-api', async (original) => ({
  ...(await original<object>()),
  ownRulesApis: () => ({ api: h.api, v2: h.v2 }),
  whyReadOnly: async () => h.readOnly,
}));
vi.mock('@madison/core/madison/setup/check-settings', async (original) => ({
  ...(await original<object>()),
  lookForAlertsBehind: h.behind,
}));
vi.mock('@madison/core/madison/workspace-settings-write', async (original) => ({
  ...(await original<object>()),
  readWorkspaceSettingsAgain: async () => h.beforeRead?.(),
  previewWorkspaceSettings: async () => ({ now: true }),
}));
vi.mock('@madison/core/madison/config', async (original) => {
  const real = await original<typeof import('@madison/core/madison/config')>();
  return {
    ...real,
    readAccounts: (...args: Parameters<typeof real.readAccounts>) =>
      args[0] && 'now' in args[0] ? h.accounts : real.readAccounts(...args),
  };
});
vi.mock('@madison/core/madison/setup/setup-access', async (original) => ({
  ...(await original<object>()),
  chosenAccounts: () => h.accounts,
  // With the real settings: chosen-now.test.ts.
  isChosenNow: async (_db: unknown, { customerId, socialAccountId }: { customerId: string; socialAccountId: string }) =>
    (h.accounts as MadisonConfig[]).some((one) => one.customerId === customerId && one.socialAccountId === socialAccountId),
}));

import { madisonOwnRules } from '@madison/core/db/schema/madison-own-rules';
import { madisonRulesSetup } from '@madison/core/db/schema/madison-rules-setup';
import { madisonState } from '@madison/core/db/schema/madison-state';
import { madisonAccounts, type MadisonConfig } from '@madison/core/madison/config';
import { readLoginNote } from '@madison/core/madison/repositories/login-rules.repository';
import {
  checkOf,
  madisonRules,
  makesNow,
  readsHourlyWindow,
  STATUS_CHECK,
  statusAutomationOf,
} from '@madison/core/madison/rules/definitions';
import { noteOwnAlerts } from '@madison/core/madison/services/update-own-alerts';
import { addLeftOutRules, checksToAdd } from '@madison/core/madison/setup/left-out-rules';
import type { RulesStatus } from '@madison/core/madison/setup/rules-contract';
import { hasAlertsOf, noteCheckOfLogin, noteLastLogin } from '@madison/core/madison/setup/login-rules';
import { runRulesOrder } from '@madison/core/madison/setup/rules-order';
import { type RulesOrder, setCloudRulesQueue } from '@madison/core/madison/setup/rules-queue';
import { HOLD_MS, readRulesStatus, retryMissingRules, startRulesAfterChoice } from '@madison/core/madison/setup/setup-rules';
import type { MadisonDb } from '@madison/core/madison/types';
import { ZernioApiError } from '@madison/core/zernio-api/client';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const google = madisonAccounts().find(({ platform }) => platform === 'google')!;
const meta = madisonAccounts().find(({ platform }) => platform === 'meta')!;
const OLD = 'a'.repeat(24);
const NEW = 'b'.repeat(24);
const THIRD = 'c'.repeat(24);
const on = (connection: string, config = google): MadisonConfig => ({ ...config, socialAccountId: connection });

interface Rule {
  id: string;
  name: string;
  accountId: string;
  adAccountId: string;
  enabled: boolean;
  createdAt: string;
  [field: string]: unknown;
}
interface Automation {
  id: string;
  name: string;
  status: string;
  trigger: { accountIds: string[] };
  steps: unknown[];
}
const zernio = {
  rules: [] as Rule[],
  automations: [] as Automation[],
  connections: new Set<string>(),
  /** The profile of a connection that a person moved to another one. */
  moved: new Map<string, string>(),
  /** Zernio gives its list of connections. */
  lists: true,
  hourly: true,
  calls: [] as string[],
  /** What the next creates do, in place of an answer. */
  refuse: [] as (Error | null)[],
  /** What happens while Zernio makes a rule: its answer waits for it. */
  onCreate: null as (() => unknown) | null,
  /** What happens with each read of its lists. */
  onRead: null as (() => unknown) | null,
};
const profileOf = (connection: string) => zernio.moved.get(connection) ?? google.profileId;
const http = (status: number) => new ZernioApiError(`Zernio ${status}`, 'http', { status, code: 'x' });
/** Every field of a rule, also the ones that nobody set, as Zernio's list has them. */
const asZernioGivesIt = ({ schedule, ...rule }: Rule) => ({
  campaignIds: null,
  filters: [],
  groups: null,
  lifecycle: null,
  ...rule,
  schedule: { everyMinutes: null, times: null, startsAt: null, endsAt: null, quietHours: null, ...(schedule as object) },
  lastRunAt: null,
  nextRunAt: null,
  updatedAt: rule.createdAt,
});
interface Schema {
  parse(value: unknown): unknown;
}
const api = {
  // As the client does: Madison reads an answer only through its schema.
  get: async (path: string, query: Record<string, string | undefined>, schema: Schema) => schema.parse(await api.answer(path, query)),
  async answer(path: string, query: Record<string, string | undefined> = {}) {
    zernio.calls.push(`GET ${path}`);
    zernio.onRead?.();
    if (path.endsWith('/hourly-windows')) return { hourlyWindows: zernio.hourly };
    const { accountId, adAccountId } = query;
    if (path.endsWith('/automations'))
      return {
        automations: zernio.automations.filter(({ trigger }) => !accountId || trigger.accountIds.includes(accountId)),
        nextCursor: null as string | null,
      };
    const rules = zernio.rules.filter((rule) => rule.adAccountId === adAccountId && (!accountId || rule.accountId === accountId));
    return { rules: rules.slice(Number(query.skip), Number(query.skip) + Number(query.limit)).map(asZernioGivesIt) };
  },
  async post(path: string, body: Record<string, unknown>, schema: Schema) {
    const refusal = zernio.refuse.shift();
    zernio.calls.push(`POST ${path}`);
    if (refusal) throw refusal;
    const { trigger } = body as { trigger?: { profileId: string; accountIds: string[] } };
    if (trigger && trigger.profileId !== profileOf(trigger.accountIds[0]!)) throw http(400);
    const id = `new-${zernio.calls.length}`;
    await zernio.onCreate?.();
    if (path.endsWith('/automations')) zernio.automations.push({ ...body, id } as unknown as Automation);
    else zernio.rules.push({ createdAt: new Date().toISOString(), ...body, id } as unknown as Rule);
    return schema.parse({ rule: { id }, automation: { id } });
  },
  async request({ method, path }: { method: string; path: string }) {
    zernio.calls.push(`${method} ${path}`);
  },
};
const v2 = {
  async get(path: string) {
    if (path === '/account-health') {
      if (!zernio.lists) throw http(503);
      return { data: [...zernio.connections].map((id) => ({ id })), pagination: { nextCursor: null } };
    }
    const id = /^\/accounts\/([^/]+)\/health$/.exec(path)?.[1];
    if (!id || !zernio.connections.has(id)) throw http(404);
    return { platform: (h.accounts as MadisonConfig[])[0]?.platform === 'meta' ? 'metaads' : 'googleads', profileId: profileOf(id) };
  },
};

/** The rules that Madison makes on an ad account now, and the one that only records changes of status. */
const wanted = (config = google) => madisonRules(config).filter(({ checkKey }) => makesNow(checkKey));
/** Madison made its alerts on this connection. */
async function madeOn(connection: string, config = google) {
  const account = on(connection, config);
  zernio.connections.add(connection);
  const rules = wanted(account).map((rule, index) => ({ rule, id: `${connection.slice(0, 1)}-${index}` }));
  for (const { rule, id } of rules) zernio.rules.push({ ...rule.body, id, createdAt: '2026-12-01T00:00:00.000Z' } as unknown as Rule);
  zernio.automations.push({ ...statusAutomationOf(account), id: `${connection.slice(0, 1)}-status` } as unknown as Automation);
  const ruleChecks = {
    ...Object.fromEntries(rules.map(({ rule, id }) => [id, checkOf(rule)])),
    [`${connection.slice(0, 1)}-status`]: STATUS_CHECK,
  };
  const { workspaceId, customerId, platform } = config;
  await db
    .insert(madisonOwnRules)
    .values({ workspaceId, customerId, ruleChecks })
    .onConflictDoUpdate({
      target: [madisonOwnRules.workspaceId, madisonOwnRules.customerId],
      set: { ruleChecks: sql`${madisonOwnRules.ruleChecks} || ${JSON.stringify(ruleChecks)}::jsonb` },
    });
  await db
    .insert(madisonRulesSetup)
    .values({ workspaceId, customerId, platform, state: 'ready', made: rules.length + 1 })
    .onConflictDoNothing();
}
const start = async (order: { picked?: boolean; usual?: boolean } = {}, config = google) =>
  (await startRulesAfterChoice({ platform: config.platform, customerId: config.customerId, ...order }))?.done;
type Stop = 'before the save' | 'after the save' | null;
/** The person chose the ad account through this login (connect-ads.ts). `stops`: the process ends there, or the save is refused. */
async function choose(login: string, config = google, stops: Stop = null, usual = false) {
  zernio.connections.add(login);
  const last = (h.accounts as MadisonConfig[]).find(({ customerId }) => customerId === config.customerId);
  await noteLastLogin(db, config, last?.socialAccountId);
  if (stops === 'before the save') return;
  h.accounts = [on(login, config)];
  if (stops === 'after the save') return;
  await start({ picked: true, usual }, config);
}
/** The person pressed "Make the usual alerts", which is the same save again. */
const pressUsual = (config = google, stops: Stop = null) => choose((h.accounts[0] as MadisonConfig).socialAccountId, config, stops, true);
const log = { info: vi.fn(), warn: vi.fn() };
const hourly = (hours: number) =>
  retryMissingRules({ db, log, accounts: h.accounts as MadisonConfig[], clock: () => new Date(Date.now() + hours * 3_600_000) });
const status = async () => (await readRulesStatus())[0]!;
/** What the page tells after a look, with nothing to say but that the alerts of another login are on. */
const told = (over: Partial<NonNullable<RulesStatus['told']>> = {}) => ({
  elsewhere: true,
  off: [],
  absent: [],
  notMade: [],
  notAll: [],
  onlyTell: [],
  ...over,
});
/** The person turned all alerts of a connection off, as the page asks for the old ones. */
const turnOff = (connection: string) => {
  for (const rule of rulesOn(connection)) rule.enabled = false;
};
/** The key does not see the connection any more, nor anything of it. */
const lose = (connection: string) => {
  zernio.connections.delete(connection);
  zernio.rules = zernio.rules.filter(({ accountId }) => accountId !== connection);
  zernio.automations = zernio.automations.filter(({ trigger }) => !trigger.accountIds.includes(connection));
};
const ownIds = async (workspaceId = google.workspaceId) =>
  (await db.select().from(madisonOwnRules)).find((row) => row.workspaceId === workspaceId)!.ruleChecks;
const creates = () => zernio.calls.filter((call) => call.startsWith('POST')).length;
const ruleOf = (connection: string, check: string) => {
  const { body } = wanted().find((rule) => checkOf(rule) === check)!;
  return rulesOn(connection).find(({ name }) => name === body.name)!;
};
const rulesOn = (connection: string) => zernio.rules.filter(({ accountId }) => accountId === connection);
const namesOn = (connection: string) =>
  rulesOn(connection)
    .map(({ name }) => name)
    .sort();
const allNames = wanted()
  .map(({ body }) => body.name)
  .sort();
const statusOn = (connection: string) => zernio.automations.filter(({ trigger }) => trigger.accountIds.includes(connection));

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);
beforeEach(async () => {
  for (const table of ['madison_own_rules', 'madison_rules_setup', 'madison_state']) await pg.execute(sql.raw(`delete from ${table}`));
  Object.assign(zernio, {
    rules: [],
    automations: [],
    connections: new Set(),
    moved: new Map(),
    lists: true,
    hourly: true,
    calls: [],
    refuse: [],
    onCreate: null,
    onRead: null,
  });
  Object.assign(h, { api, v2, readOnly: null, accounts: [], db, beforeRead: null });
  vi.stubEnv('MADISON_MODE', 'cloud');
});
/**
 * The one rule for every test: the page says "ready" only when each alert is on at the login of now, or the page names it. An hourly one that
 * Madison adds by itself has its own words in the list of the checks.
 */
async function readyIsTrue() {
  const [config] = h.accounts as MadisonConfig[];
  const [row] = await readRulesStatus();
  // A page that asks says that they are not there.
  if (!config || row?.state !== 'ready' || row.asks) return;
  const here = config.socialAccountId;
  const { comes } = await checksToAdd(db, config);
  const named = new Set(Object.values(row.told ?? {}).flatMap((names) => (Array.isArray(names) ? names : [])));
  const ids = (await db.select().from(madisonOwnRules)).find(({ workspaceId }) => workspaceId === config.workspaceId)?.ruleChecks ?? {};
  const silent = wanted(config).flatMap((rule) => {
    const there = rulesOn(here).filter(({ id }) => ids[id] === checkOf(rule));
    return there.some(({ enabled }) => enabled) || comes.has(checkOf(rule)) || [rule.body, ...there].some(({ name }) => named.has(name))
      ? []
      : [rule.body.name];
  });
  const { name } = statusAutomationOf(config);
  if (!statusOn(here).some((one) => one.status === 'active') && !named.has(name)) silent.push(name);
  expect(silent, 'ready, and these are not on and not named').toEqual([]);
}
/** Set by a test that ends before a second check, or where the person deleted the alerts: the page then says "ready" of a login with none. */
let isEarly = false;
afterEach(async () => {
  try {
    if (!isEarly) await readyIsTrue();
  } finally {
    isEarly = false;
    vi.unstubAllEnvs();
  }
});

describe('a connection that a person moved to another Zernio profile after the choice of the ad account', () => {
  const MOVED = 'd'.repeat(24);
  it.each([
    ['Google', google],
    ['Meta', meta],
  ])('gets the whole set on %s, with the profile of now', async (_, config) => {
    zernio.connections.add(OLD);
    zernio.moved.set(OLD, MOVED);
    h.accounts = [on(OLD, config)];
    await start({}, config);
    expect(statusOn(OLD).map(({ trigger }) => trigger)).toEqual([expect.objectContaining({ profileId: MOVED, accountIds: [OLD] })]);
    expect(rulesOn(OLD)).toHaveLength(wanted(on(OLD, config)).length);
    expect(await status()).toMatchObject({ state: 'ready', problem: null });
  });
  it('gets only the missing alert at the next try, when the tries before stopped at it', async () => {
    zernio.connections.add(OLD);
    h.accounts = [on(OLD)];
    zernio.refuse = [...wanted(on(OLD)).map(() => null), http(400)];
    await start();
    expect([rulesOn(OLD).length, statusOn(OLD).length]).toEqual([wanted(on(OLD)).length, 0]);
    expect((await status()).state).toBe('failed');
    zernio.moved.set(OLD, MOVED);
    zernio.calls = [];
    await hourly(1);
    expect(creates()).toBe(1);
    expect(statusOn(OLD)).toHaveLength(1);
    expect(await status()).toMatchObject({ state: 'ready', problem: null });
  });
  it('gets the alerts of the login before on a new login that moved', async () => {
    await madeOn(OLD);
    zernio.moved.set(NEW, MOVED);
    await choose(NEW);
    expect(namesOn(NEW)).toEqual(allNames);
    expect(statusOn(NEW)).toHaveLength(1);
  });
});

describe('the ad account through another login', () => {
  it('gets the alerts there, and the old ones stay as they are', async () => {
    await madeOn(OLD);
    const before = structuredClone(rulesOn(OLD));
    await choose(NEW);
    expect(namesOn(NEW)).toEqual(allNames);
    expect(statusOn(NEW)).toHaveLength(1);
    expect(rulesOn(OLD)).toEqual(before);
    expect(zernio.calls.filter((call) => !/^(GET|POST) /.test(call))).toEqual([]);
    expect(await status()).toMatchObject({ state: 'ready', told: told() });
  });

  // Zernio keeps the alerts of a removed connection, as on, and they watch no ads.
  it.each([
    ['is a connection that was removed: they are at no login', { listed: false, lists: true }, false],
    ['is still a connection', { listed: true, lists: true }, true],
    ['is not known, because Zernio gives no list', { listed: false, lists: false }, true],
  ])('gets the alerts there, and tells of the old ones by their login, which %s', async (_name, { listed, lists }, elsewhere) => {
    await madeOn(OLD);
    if (!listed) zernio.connections.delete(OLD);
    zernio.lists = lists;
    await choose(NEW);
    expect(namesOn(NEW)).toEqual(allNames);
    expect(rulesOn(OLD).every(({ enabled }) => enabled)).toBe(true);
    const { told: said } = await status();
    if (elsewhere) expect(said).toEqual(told());
    else expect(said).toBeUndefined();
  });

  it('does not speak of another login when it asks and the old connection was removed', async () => {
    await madeOn(OLD);
    turnOff(OLD);
    zernio.automations.forEach((one) => (one.status = 'active'));
    zernio.connections.delete(OLD);
    await choose(NEW);
    expect((await status()).problem).toBe('Madison has no alerts on this login yet.');
  });

  it('gets nothing twice when the login comes back on the same connection', async () => {
    await madeOn(OLD);
    await choose(OLD);
    expect(creates()).toBe(0);
    expect(await status()).toEqual(expect.not.objectContaining({ told: expect.anything() }));
    expect(await status()).toMatchObject({ state: 'ready' });
  });

  it.each([
    ['nobody chose the ad account before', []],
    ['Madison worked on it', [on(OLD)]],
  ])('asks when the old ones were turned off before the change, and makes the usual ones after the press: %s', async (_name, before) => {
    await madeOn(OLD);
    h.accounts = before;
    turnOff(OLD);
    await choose(NEW);
    expect(creates()).toBe(0);
    expect(await status()).toMatchObject({
      state: 'failed',
      nextTryAt: null,
      asks: { usual: expect.any(String) },
      problem: 'Madison has no alerts on this login yet. The alerts on your other login stay as they are.',
    });
    await pressUsual();
    expect(namesOn(NEW)).toEqual(allNames);
    expect(rulesOn(OLD).some(({ enabled }) => enabled)).toBe(false);
  });

  it('keeps the choice of a person: off and deleted ones are named and not made, and a new limit, name and time come along', async () => {
    await madeOn(OLD);
    const [off, deleted, changed] = ['zero-delivery', 'cpc-drift', 'spend-pace'].map((check) => ruleOf(OLD, check));
    off!.enabled = false;
    zernio.rules = zernio.rules.filter((rule) => rule !== deleted);
    const limits = JSON.parse(JSON.stringify(changed!.conditions).replace(/"value":[\d.]+/, '"value":7777'));
    const schedule = { everyMinutes: null, times: [{ days: ['mon'], at: '05:05' }], startsAt: null, quietHours: null };
    Object.assign(changed!, { name: 'My spend alert', conditions: limits, schedule, cooldownMinutes: 77 });
    await choose(NEW);
    expect(namesOn(NEW)).toHaveLength(allNames.length - 2);
    expect(rulesOn(NEW).find(({ name }) => name === 'My spend alert')).toMatchObject({
      conditions: limits,
      cooldownMinutes: 77,
      schedule: { times: schedule.times },
      actions: [{ type: 'notify' }],
      enabled: true,
    });
    const { notMade, ...rest } = (await status()).told!;
    expect([...notMade].sort()).toEqual([off!.name, deleted!.name].sort());
    expect({ ...rest, notMade: [] }).toEqual(told());
    // The same choice again makes nothing, and the page still names them.
    zernio.calls = [];
    await choose(NEW);
    expect(creates()).toBe(0);
  });

  it('names the alert that records changes of status when it is off on the old login', async () => {
    await madeOn(OLD);
    statusOn(OLD)[0]!.status = 'paused';
    await choose(NEW);
    expect(namesOn(NEW)).toEqual(allNames);
    expect(statusOn(NEW)).toEqual([]);
    expect((await status()).told).toEqual(told({ notMade: [statusAutomationOf(google).name] }));
  });

  it('takes the money limit of now for an alert that waited with an earlier one of Madison, and names nobody for it', async () => {
    const pace = google.checks['spend-pace'];
    const earlier = {
      ...google,
      checks: { ...google.checks, 'spend-pace': { ...pace, minExpectedSpend: pace.minExpectedSpend * 3 } },
    } as MadisonConfig;
    await madeOn(OLD, earlier);
    // What Madison made its alerts from. The settings have another usual spend since then, and the alert was open, so it kept its limit.
    await noteOwnAlerts(db, on(OLD, earlier));
    const amountOn = (login: string) => JSON.stringify(ruleOf(login, 'spend-pace (under)').conditions);
    const before = amountOn(OLD);
    await choose(NEW);
    const now = wanted(on(NEW)).find((rule) => checkOf(rule) === 'spend-pace (under)')!;
    expect(before).not.toBe(JSON.stringify(now.body.conditions));
    expect(amountOn(NEW)).toBe(JSON.stringify(now.body.conditions));
    expect((await status()).told).toEqual(told());
  });

  it('makes an alert that only tells from one that someone gave an action or a filter, and names it, also after a stop', async () => {
    await madeOn(OLD);
    const rule = rulesOn(OLD)[0]!;
    rule.actions = [{ type: 'notify' }, { type: 'pause' }];
    const limited = ruleOf(OLD, 'cpc-drift');
    limited.campaignIds = ['1'];
    const ended = ruleOf(OLD, 'spend-pace');
    ended.schedule = { ...(ended.schedule as object), endsAt: '2026-01-01T00:00:00.000Z' };
    zernio.refuse = [null, http(500)];
    await choose(NEW);
    expect(rulesOn(NEW).map(({ name }) => name)).toEqual([rule.name]);
    await hourly(1);
    expect(rulesOn(NEW).every(({ actions }) => JSON.stringify(actions) === '[{"type":"notify"}]')).toBe(true);
    const { notAll, onlyTell } = (await status()).told!;
    expect([...notAll].sort()).toEqual([limited.name, ended.name].sort());
    expect(onlyTell).toEqual([rule.name]);
    expect(ruleOf(NEW, 'spend-pace').schedule).not.toHaveProperty('endsAt');
  });

  it('makes an old set as it is now: a former name goes, and the late click price alert does not come', async () => {
    await madeOn(OLD);
    const rule = ruleOf(OLD, 'zero-delivery');
    const { name } = rule;
    rule.name = name.replace(/No impressions.*/, 'No impressions in the last 3 hours');
    expect(rule.name).not.toBe(name);
    const late = madisonRules(on(OLD)).find(({ checkKey }) => checkKey === 'cpc-blowout')!;
    zernio.rules.push({ ...late.body, id: 'late', createdAt: '2026-12-02T00:00:00.000Z' } as unknown as Rule);
    await db.update(madisonOwnRules).set({ ruleChecks: { ...(await ownIds()), late: 'cpc-blowout' } });
    await choose(NEW);
    expect(namesOn(NEW)).toEqual(allNames);
  });

  it('makes the rest of a first set that stopped on the old login, and calls none of them deleted', async () => {
    zernio.refuse = [null, null, null, http(500)];
    await choose(OLD);
    expect(rulesOn(OLD)).toHaveLength(3);
    await choose(NEW);
    expect(namesOn(NEW)).toEqual(allNames);
    expect(statusOn(NEW)).toHaveLength(1);
    expect((await status()).told).toEqual(told());
  });

  it('ends a first set in the cloud that stopped, also when the person chooses the same login again', async () => {
    zernio.refuse = [null, null, null, http(500)];
    await choose(OLD);
    await choose(OLD);
    expect(namesOn(OLD)).toEqual(allNames);
    expect(statusOn(OLD)).toHaveLength(1);
    expect((await status()).told).toBeUndefined();
  });

  it.each(['cloud', ''])(
    'gets the rest of a first set from the hourly try when Zernio was busy at the next choice (MADISON_MODE "%s")',
    async (mode) => {
      vi.stubEnv('MADISON_MODE', mode);
      zernio.refuse = [null, null, null, http(500)];
      await choose(OLD);
      expect(rulesOn(OLD).length).toBeLessThan(allNames.length);
      const busy = vi.spyOn(api, 'answer').mockRejectedValueOnce(http(503));
      await choose(OLD);
      busy.mockRestore();
      expect(await status()).toMatchObject({ state: 'failed', nextTryAt: expect.any(String) });
      await hourly(1);
      expect(namesOn(OLD)).toEqual(allNames);
      expect(statusOn(OLD)).toHaveLength(1);
      expect((await status()).state).toBe('ready');
      expect((await status()).told).toBeUndefined();
    },
  );

  describe('a first set on an own server', () => {
    beforeEach(() => vi.stubEnv('MADISON_MODE', ''));
    const stops = () => [null, null, null, http(500)];

    it('that stopped gets the rest when the person chooses the same login again, and not by itself', async () => {
      zernio.refuse = stops();
      await choose(OLD);
      const made = creates();
      const before = await status();
      expect(before).toMatchObject({
        state: 'failed',
        nextTryAt: null,
        problem: expect.stringMatching(/Choose the ad account again to make the rest\.$/),
      });
      const [row] = await db.select().from(madisonRulesSetup);
      expect(row!.made).toBe(-1);
      for (const hours of [1, 9, 30]) await hourly(hours);
      expect(creates()).toBe(made);
      expect(await db.select().from(madisonRulesSetup)).toEqual([row]);
      expect(await status()).toEqual(before);
      await choose(OLD);
      expect(namesOn(OLD)).toEqual(allNames);
      expect(statusOn(OLD)).toHaveLength(1);
      expect(await status()).toMatchObject({ state: 'ready' });
      expect((await status()).told).toBeUndefined();
    });

    it('keeps an alert deleted that a person deleted after the stop, and names it', async () => {
      zernio.refuse = stops();
      await choose(OLD);
      const [deleted] = rulesOn(OLD);
      zernio.rules = zernio.rules.filter((rule) => rule !== deleted);
      await choose(OLD);
      expect(namesOn(OLD)).toEqual(allNames.filter((name) => name !== deleted!.name));
      expect((await status()).told).toEqual(told({ elsewhere: false, absent: [deleted!.name] }));
    });

    it('names the hourly alerts that Zernio has no place for after a stop', async () => {
      zernio.hourly = false;
      zernio.refuse = stops();
      await choose(OLD);
      await choose(OLD);
      const names = wanted().flatMap(({ body }) => (readsHourlyWindow(body) ? [body.name] : []));
      expect(namesOn(OLD)).toEqual(allNames.filter((name) => !names.includes(name)));
      const { state, told: said } = await status();
      expect([state, [...(said?.absent ?? [])].sort()]).toEqual(['ready', names.sort()]);
    });

    it('comes also on another login that the person chooses after the stop', async () => {
      zernio.refuse = stops();
      await choose(OLD);
      await choose(NEW);
      expect(namesOn(NEW)).toEqual(allNames);
      expect(await status()).toMatchObject({ state: 'ready', told: told() });
    });

    it('makes the rest at the next choice when an answer is lost and the alert is there', async () => {
      const { post } = api;
      // Zernio makes the fourth one, and its answer does not come.
      vi.spyOn(api, 'post').mockImplementation(async (...call) => {
        const answer = await post(...call);
        if (creates() === 4) throw new ZernioApiError('the answer did not come', 'network');
        return answer;
      });
      try {
        await choose(OLD);
      } finally {
        vi.mocked(api.post).mockRestore();
      }
      const lost = zernio.rules.at(-1)!;
      expect((await status()).problem).toBe(
        `Zernio did not confirm that it created "${lost.name}". Choose the ad account again to make the rest.`,
      );
      await choose(OLD);
      expect(namesOn(OLD)).toEqual(allNames);
      expect(await ownIds()).toHaveProperty(lost.id);
      expect(await status()).toMatchObject({ state: 'ready' });
    });
  });

  it('goes on through a login that the person chose after they removed the ad account', async () => {
    await madeOn(OLD);
    await choose(OLD);
    h.accounts = [];
    await hourly(1);
    await choose(NEW);
    expect(namesOn(NEW)).toEqual(allNames);
  });

  it('asks when Zernio shows none of its alerts any more, and makes them after the press, also when that stops', async () => {
    await madeOn(OLD);
    h.accounts = [on(OLD)];
    lose(OLD);
    await choose(NEW);
    expect(await status()).toMatchObject({ asks: { usual: expect.any(String) }, problem: 'Madison has no alerts on this login yet.' });
    await hourly(9);
    expect(creates()).toBe(0);
    zernio.refuse = [null, http(500)];
    await pressUsual();
    expect(await status()).toMatchObject({ state: 'failed', nextTryAt: expect.any(String) });
    await hourly(18);
    expect(namesOn(NEW)).toEqual(allNames);
    expect((await status()).told).toBeUndefined();
  });

  it('asks when all of its alerts here were deleted, and does not bring back the ones that are on elsewhere', async () => {
    await madeOn(OLD);
    await choose(NEW);
    const made = creates();
    zernio.rules = zernio.rules.filter(({ accountId }) => accountId !== NEW);
    zernio.automations = zernio.automations.filter(({ trigger }) => !trigger.accountIds.includes(NEW));
    for (const login of [NEW, THIRD]) {
      await choose(login);
      expect(await status()).toMatchObject({ state: 'failed', asks: { usual: expect.any(String) } });
      expect(creates()).toBe(made);
    }
  });

  it('names an alert that a person deleted here, and does not make it again', async () => {
    await madeOn(OLD);
    await choose(NEW);
    const deleted = ruleOf(NEW, 'zero-delivery');
    zernio.rules = zernio.rules.filter((rule) => rule !== deleted);
    await choose(NEW);
    expect(namesOn(NEW)).toHaveLength(allNames.length - 1);
    expect((await status()).told).toEqual(told({ absent: [deleted.name] }));
  });

  it('goes back to a login where all are on: nothing is made, and the page says that others are on too', async () => {
    await madeOn(OLD);
    await choose(NEW);
    const made = creates();
    await choose(OLD);
    expect(creates()).toBe(made);
    expect(await status()).toMatchObject({ state: 'ready', told: told() });
  });

  it('goes back to a login where some are off, names them, and turns none on', async () => {
    await madeOn(OLD);
    await choose(NEW);
    const off = ruleOf(OLD, 'zero-delivery');
    off.enabled = false;
    await choose(OLD);
    expect((await status()).told).toEqual(told({ off: [off.name] }));
    expect(off.enabled).toBe(false);
  });

  it('never says ready on a login where all ad rules are off, although the one that only records is on', async () => {
    await madeOn(OLD);
    await choose(NEW);
    turnOff(OLD);
    await choose(OLD);
    expect(await status()).toMatchObject({
      state: 'failed',
      asks: { usual: null },
      problem: 'Madison’s alerts on this login are off in Zernio. Turn them on there, then choose the ad account again.',
    });
    // A press that the page does not offer makes nothing.
    const made = creates();
    await pressUsual();
    expect(creates()).toBe(made);
    for (const rule of rulesOn(OLD)) rule.enabled = true;
    await choose(OLD);
    expect((await status()).state).toBe('ready');
  });

  it('takes the alerts of the second login to the third when the first ones were turned off, as the page asks', async () => {
    await madeOn(OLD);
    await choose(NEW);
    ruleOf(NEW, 'zero-delivery').cooldownMinutes = 77;
    turnOff(OLD);
    await choose(THIRD);
    expect(namesOn(THIRD)).toEqual(allNames);
    expect(ruleOf(THIRD, 'zero-delivery').cooldownMinutes).toBe(77);
  });

  it('asks on a third login while the alerts of two others are on', async () => {
    await madeOn(OLD);
    await choose(NEW);
    await choose(THIRD);
    expect(rulesOn(THIRD)).toEqual([]);
    expect(await status()).toMatchObject({ state: 'failed', asks: { usual: expect.any(String) } });
    await pressUsual();
    expect(namesOn(THIRD)).toEqual(allNames);
  });

  it('asks for the rest when the person comes back to a login that got a part', async () => {
    await madeOn(OLD);
    zernio.refuse = [null, null, http(500)];
    await choose(NEW);
    expect(rulesOn(NEW)).toHaveLength(2);
    await choose(OLD);
    expect((await status()).state).toBe('ready');
    await choose(NEW);
    const { state, asks, problem } = await status();
    expect([state, asks]).toEqual(['failed', { usual: NEW }]);
    expect(problem).toMatch(/^These alerts are not on this login: “.*”\. The alerts on your other login stay as they are\.$/);
    for (const { name } of rulesOn(NEW)) expect(problem).not.toContain(name);
    await pressUsual();
    expect(namesOn(NEW)).toEqual(allNames);
  });

  it('asks for the rest when the old alerts were turned off after a stop in the middle', async () => {
    await madeOn(OLD);
    zernio.refuse = [null, null, http(500)];
    await choose(NEW);
    turnOff(OLD);
    await hourly(1);
    expect(rulesOn(NEW)).toHaveLength(2);
    expect(await status()).toMatchObject({ state: 'failed', asks: { usual: expect.any(String) } });
    await pressUsual();
    expect(namesOn(NEW)).toEqual(allNames);
  });

  it('goes on after the process ended in the middle', async () => {
    await madeOn(OLD);
    zernio.refuse = [null, null, http(500)];
    await choose(NEW);
    // As the row is when nobody wrote how the try ended.
    await db.update(madisonRulesSetup).set({ state: 'making', problem: null, lockedUntil: new Date(Date.now() + 60_000) });
    await hourly(1);
    expect(namesOn(NEW)).toEqual(allNames);
  });

  it('goes on to a third login that the person chose while the second one got its alerts', async () => {
    await madeOn(OLD);
    let third: Promise<void> | null = null;
    zernio.onCreate = () => (third ??= choose(THIRD));
    await choose(NEW);
    await third;
    zernio.onCreate = null;
    expect(rulesOn(NEW).length).toBeLessThan(allNames.length);
    expect(await status()).toMatchObject({ state: 'failed', problem: expect.stringContaining('within the hour') });
    await hourly(0.1);
    // Some are on at two others.
    expect(await status()).toMatchObject({ state: 'failed', asks: { usual: expect.any(String) } });
    await pressUsual();
    expect(namesOn(THIRD)).toEqual(allNames);
  });

  it('makes no more on the second login when the person goes back while they are made', async () => {
    await madeOn(OLD);
    let back: Promise<void> | null = null;
    zernio.onCreate = () => (back ??= choose(OLD));
    await choose(NEW);
    await back;
    zernio.onCreate = null;
    expect(rulesOn(NEW).length).toBeLessThan(3);
    expect((await status()).state).not.toBe('ready');
    await hourly(0.1);
    expect(await status()).toMatchObject({ state: 'ready', told: told() });
  });

  it('makes nothing for a check that began before the choice', async () => {
    await madeOn(OLD);
    zernio.refuse = [http(500)];
    await choose(NEW);
    const before = creates();
    const note = await readLoginNote(db, google);
    zernio.connections.add(THIRD);
    for (const login of [OLD, THIRD])
      await retryMissingRules({ db, log, accounts: [on(login)], clock: () => new Date(Date.now() + 6 * 60_000) });
    expect(creates()).toBe(before);
    expect(await readLoginNote(db, google)).toEqual(note);
    await hourly(1);
    expect(namesOn(NEW)).toEqual(allNames);
  });

  it.each(['cloud', ''])('looks by itself when the settings got another login without a choice (MADISON_MODE "%s")', async (mode) => {
    vi.stubEnv('MADISON_MODE', mode);
    await madeOn(OLD);
    await choose(OLD);
    zernio.connections.add(NEW);
    h.accounts = [on(NEW)];
    expect(await status()).toMatchObject({ state: 'failed', problem: expect.stringContaining('within the hour') });
    await hourly(1);
    expect(namesOn(NEW)).toEqual(allNames);
  });

  it('stops between two alerts when another run took the ad account, and leaves its row alone', async () => {
    await madeOn(OLD);
    const lockedUntil = new Date(Date.now() + 9 * 60_000);
    let taken: Promise<unknown> | null = null;
    zernio.onCreate = () => (taken ??= db.update(madisonRulesSetup).set({ lockedUntil }).execute());
    await choose(NEW);
    await taken;
    expect(creates()).toBe(1);
    const [row] = await db.select().from(madisonRulesSetup);
    expect(row).toMatchObject({ state: 'making', lockedUntil });
  });

  it('holds the ad account for some minutes more before each alert, so a slow try is not taken for a dead one', async () => {
    await madeOn(OLD);
    let now = Date.now();
    const held: Array<Promise<number>> = [];
    vi.useFakeTimers({ toFake: ['Date'], now });
    try {
      zernio.onCreate = () => {
        const began = now;
        const read = async () => (await db.select().from(madisonRulesSetup))[0]!.lockedUntil!.getTime() - began;
        held.push(read());
        // Each create takes three minutes.
        vi.setSystemTime((now += 3 * 60_000));
        return held.at(-1);
      };
      await choose(NEW);
    } finally {
      vi.useRealTimers();
    }
    expect(namesOn(NEW)).toEqual(allNames);
    // Longer than a create can be on its way, and than the time in which nobody asks for the same alert again.
    for (const left of await Promise.all(held)) expect(left).toBeGreaterThan(150_000);
  });

  it('ends well when its reads take longer than one hold in all, and nobody else wants the ad account', async () => {
    await madeOn(OLD);
    const began = Date.now();
    let now = began;
    let firstCreate = 0;
    vi.useFakeTimers({ toFake: ['Date'], now });
    try {
      zernio.onRead = () => void vi.setSystemTime((now += 90_000));
      zernio.onCreate = () => void (firstCreate ||= now);
      await choose(NEW);
    } finally {
      vi.useRealTimers();
    }
    expect(firstCreate - began).toBeGreaterThan(HOLD_MS);
    expect(namesOn(NEW)).toEqual(allNames);
    expect(await status()).toMatchObject({ state: 'ready' });
  });

  it('is not taken for a lost one when a longer hold is still on its way and the next page of a slow list asks for one more', async () => {
    let now = Date.now();
    let onTheirWay = 0;
    let atOnce = 0;
    const slowly = () => void vi.setSystemTime((now += 90_000));
    const client = pg.$client;
    const query = client.query.bind(client);
    const database = vi.spyOn(client, 'query').mockImplementation(async (...asked: Parameters<typeof client.query>) => {
      if (!/^update "madison_rules_setup" set "locked_until" = \$1, "updated_at" = \$2 where .*>=/.test(asked[0])) return query(...asked);
      atOnce = Math.max(atOnce, ++onTheirWay);
      // The first of two on their way comes to the database last.
      if (onTheirWay === 1) await new Promise((resolve) => setTimeout(resolve, 20));
      return query(...asked).finally(() => (onTheirWay -= 1));
    });
    const look = v2.get;
    const connection = vi.spyOn(v2, 'get').mockImplementation(async (...asked) => {
      slowly();
      return look(...asked);
    });
    const answer = api.answer;
    const lists = vi.spyOn(api, 'answer').mockImplementation(async (path, asked = {}) => {
      if (!path.endsWith('/automations') || asked.cursor) return answer(path, asked);
      slowly();
      return { automations: [], nextCursor: 'page-2' };
    });
    vi.useFakeTimers({ toFake: ['Date'], now });
    try {
      // The first set of an ad account: the try reads its two lists at once.
      await choose(NEW);
    } finally {
      vi.useRealTimers();
      for (const spy of [database, connection, lists]) spy.mockRestore();
    }
    expect(await status()).toMatchObject({ state: 'ready' });
    expect(namesOn(NEW)).toEqual(allNames);
    expect(atOnce).toBe(1);
  });

  it('stops before the next alert when it was slower than its hold, and the hourly try makes the rest', async () => {
    await madeOn(OLD);
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now });
    try {
      zernio.onCreate = () => void vi.setSystemTime(now + HOLD_MS + 1000);
      await choose(NEW);
      expect(creates()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
    zernio.onCreate = null;
    await hourly(1);
    expect(namesOn(NEW)).toEqual(allNames);
  });

  it('is ended by the hourly try when another run held the ad account at the choice, and is not ready before', async () => {
    await madeOn(OLD);
    await db.update(madisonRulesSetup).set({ lockedUntil: new Date(Date.now() + 60_000) });
    await choose(NEW);
    expect(creates()).toBe(0);
    expect(await status()).toMatchObject({ state: 'failed', problem: expect.stringContaining('within the hour') });
    await hourly(1);
    expect(namesOn(NEW)).toEqual(allNames);
  });

  it('stops at an alert of another workspace on the new login, and leaves the ids of that workspace alone', async () => {
    const other = { ...google, workspaceId: 'another' };
    await madeOn(NEW, other);
    await madeOn(OLD);
    const before = await ownIds('another');
    await choose(NEW);
    expect(creates()).toBe(0);
    expect(await status()).toMatchObject({ state: 'failed', problem: expect.stringContaining('another Madison may use it') });
    expect(await ownIds('another')).toEqual(before);
  });

  it('makes no second one of an alert with the name of a person that Zernio did not confirm', async () => {
    await madeOn(OLD);
    const mine = rulesOn(OLD)[0]!;
    Object.assign(mine, { name: 'My alert', cooldownMinutes: 77 });
    zernio.onCreate = () => {
      zernio.onCreate = null;
      zernio.rules.push({ ...structuredClone(mine), id: 'unconfirmed', accountId: NEW });
      throw http(504);
    };
    await choose(NEW);
    await hourly(1);
    expect(rulesOn(NEW).filter(({ name }) => name === 'My alert')).toHaveLength(1);
    expect((await status()).state).toBe('failed');
  });

  it('names an hourly alert that a person changed and Zernio has no place for: it comes later without the change', async () => {
    await madeOn(OLD);
    const { body } = wanted().find((rule) => readsHourlyWindow(rule.body))!;
    const changed = rulesOn(OLD).find(({ name }) => name === body.name)!;
    changed.cooldownMinutes = 77;
    zernio.hourly = false;
    await choose(NEW);
    expect(namesOn(NEW)).not.toContain(changed.name);
    expect((await status()).told).toEqual(told({ notAll: [changed.name] }));
    const left = Object.values(await ownIds()).filter((check) => check.endsWith('(left out)'));
    expect(left.length).toBeGreaterThan(0);
    expect((await checksToAdd(db, on(NEW))).comes.size).toBe(left.length);
    // Back on the first login they are there.
    await choose(OLD);
    expect(Object.values(await ownIds()).some((check) => check.endsWith('(left out)'))).toBe(false);
  });

  it.each([
    ['cloud', false],
    ['cloud', true],
    ['', false],
    ['', true],
  ])(
    'calls an hourly alert that had no place on the login before neither off nor deleted (MADISON_MODE "%s", a place now: %s)',
    async (mode, place) => {
      vi.stubEnv('MADISON_MODE', mode);
      await madeOn(OLD);
      zernio.hourly = false;
      await choose(NEW);
      lose(OLD);
      zernio.hourly = place;
      await choose(THIRD);
      const names = wanted().flatMap(({ body }) => (readsHourlyWindow(body) ? [body.name] : []));
      expect(namesOn(THIRD)).toEqual(allNames.filter((name) => place || !names.includes(name)));
      const { state, told: said } = await status();
      expect([state, said!.notMade, [...said!.absent].sort()]).toEqual(['ready', [], place || mode === 'cloud' ? [] : names.sort()]);
    },
  );

  describe.each(['cloud', ''])('the first change of login, with no note before (MADISON_MODE "%s")', (mode) => {
    beforeEach(async () => {
      vi.stubEnv('MADISON_MODE', mode);
      await madeOn(OLD);
      h.accounts = [on(OLD)];
    });

    it('looks by itself when the process stops after the save', async () => {
      await choose(NEW, google, 'after the save');
      expect(await status()).toMatchObject({ state: 'failed', problem: expect.stringContaining('within the hour') });
      await hourly(1);
      expect(namesOn(NEW)).toEqual(allNames);
      expect(await status()).toMatchObject({ state: 'ready', told: told() });
    });

    it('changes nothing when the save does not come', async () => {
      const before = await status();
      await choose(NEW, google, 'before the save');
      expect(await status()).toEqual(before);
      for (const hours of [1, 9, 30]) await hourly(hours);
      expect(zernio.calls).toEqual([]);
      expect(await status()).toEqual(before);
      // And the next choice is as the first.
      await choose(NEW);
      expect(namesOn(NEW)).toEqual(allNames);
    });

    it('fails, before the settings change, when the last login cannot be stored', async () => {
      const broken = {
        select: db.select.bind(db),
        insert: () => {
          throw new Error('no database');
        },
      } as unknown as MadisonDb;
      await expect(noteLastLogin(broken, google, OLD)).rejects.toThrow('no database');
      expect(await readLoginNote(db, google)).toBeNull();
      expect((await status()).state).toBe('ready');
    });

    it('looks also when Madison did not work on the ad account at the choice, and the process stops after the save', async () => {
      h.accounts = [];
      await choose(NEW, google, 'after the save');
      expect((await status()).state).toBe('failed');
      await hourly(1);
      expect(namesOn(NEW)).toEqual(allNames);
    });

    it('never makes alerts that a person deleted, from a login of before', async () => {
      // An older version changed the login from the third one to the old one without a word.
      await madeOn(THIRD);
      zernio.rules = zernio.rules.filter(({ accountId }) => accountId !== OLD);
      zernio.automations = zernio.automations.filter(({ trigger }) => !trigger.accountIds.includes(OLD));
      await choose(NEW, google, 'before the save');
      for (const hours of [1, 9, 30]) await hourly(hours);
      expect(creates()).toBe(0);
      await choose(NEW);
      expect(creates()).toBe(0);
      expect(await status()).toMatchObject({ state: 'failed', asks: { usual: NEW } });
    });
  });

  describe.each(['cloud', ''])('a question is open when the person acts (MADISON_MODE "%s")', (mode) => {
    const asks = { state: 'failed', asks: { usual: NEW } };
    beforeEach(async () => {
      vi.stubEnv('MADISON_MODE', mode);
      await madeOn(OLD);
      h.accounts = [on(OLD)];
      turnOff(OLD);
      await choose(NEW);
      expect(await status()).toMatchObject(asks);
    });

    it('keeps the question and its button when the save of another login does not come', async () => {
      const before = await status();
      await choose(THIRD, google, 'before the save');
      for (const hours of [1, 9, 30]) await hourly(hours);
      expect(await status()).toEqual(before);
      expect(creates()).toBe(0);
      await pressUsual();
      expect(namesOn(NEW)).toEqual(allNames);
    });

    it('looks at the other login by itself when the process stops after its save, and asks there', async () => {
      await choose(THIRD, google, 'after the save');
      expect(await status()).toEqual(expect.not.objectContaining({ asks: expect.anything() }));
      expect(await status()).toMatchObject({ state: 'failed', problem: expect.stringContaining('within the hour') });
      await hourly(1);
      expect(await status()).toMatchObject({ state: 'failed', asks: { usual: THIRD } });
      expect(creates()).toBe(0);
    });

    it.each(['before the save', 'after the save'] as const)('keeps the button when the process stops %s of the press', async (stops) => {
      await pressUsual(google, stops);
      for (const hours of [1, 9, 30]) await hourly(hours);
      expect(await status()).toMatchObject(asks);
      expect(creates()).toBe(0);
      await pressUsual();
      expect(namesOn(NEW)).toEqual(allNames);
      expect((await status()).state).toBe('ready');
    });

    it('asks again when Zernio is busy at a try that nobody ordered with a choice, as after a new login at Zernio', async () => {
      h.api = { ...api, get: async () => Promise.reject(http(500)) };
      await start();
      h.api = api;
      expect((await status()).state).toBe('failed');
      for (const hours of [1, 9, 30]) await hourly(hours);
      expect(await status()).toMatchObject(asks);
      expect(creates()).toBe(0);
      await pressUsual();
      expect(namesOn(NEW)).toEqual(allNames);
    });

    it('asks again when the process stops while a try holds the ad account', async () => {
      await db.update(madisonRulesSetup).set({ state: 'making', problem: null, lockedUntil: new Date(Date.now() + 60_000) });
      for (const hours of [1, 9, 30]) await hourly(hours);
      expect(await status()).toMatchObject(asks);
      expect(creates()).toBe(0);
    });

    it('is not asked again by itself while it waits for the person', async () => {
      zernio.calls = [];
      for (const hours of [1, 9, 30]) await hourly(hours);
      expect(zernio.calls).toEqual([]);
      expect(await status()).toMatchObject(asks);
    });

    it('goes on by itself when the process stops while it makes the usual alerts', async () => {
      zernio.refuse = [null, null, http(500)];
      await pressUsual();
      await hourly(1);
      expect(namesOn(NEW)).toEqual(allNames);
      expect(statusOn(NEW)).toHaveLength(1);
    });
  });

  it.each(['cloud', ''])(
    'ends by itself when the process stops after the look and before the end of the row (MADISON_MODE "%s")',
    async (mode) => {
      vi.stubEnv('MADISON_MODE', mode);
      await madeOn(OLD);
      await choose(NEW);
      const ready = await status();
      const stopped = { state: 'making', lockedUntil: new Date(Date.now() + 60_000) } as const;
      await db.update(madisonRulesSetup).set({ ...stopped, made: 0 });
      expect((await status()).state).toBe('making');
      const before = creates();
      await hourly(1);
      expect(await status()).toEqual(ready);
      expect(creates()).toBe(before);
    },
  );

  it('looks at a first set whose process ended in the middle on an own server, and starts none where sync-rules made them', async () => {
    vi.stubEnv('MADISON_MODE', '');
    await madeOn(OLD);
    h.accounts = [on(OLD)];
    await db.update(madisonRulesSetup).set({ state: 'making', made: -1, lockedUntil: new Date(Date.now() + 60_000) });
    await hourly(1);
    // Nothing was left to make.
    expect((await status()).state).toBe('ready');
    expect(creates()).toBe(0);
    await db.delete(madisonRulesSetup);
    zernio.calls = [];
    await hourly(1);
    expect(await readRulesStatus()).toEqual([]);
    expect(zernio.calls).toEqual([]);
  });

  it('names an hourly alert that nobody adds later on an own server', async () => {
    vi.stubEnv('MADISON_MODE', '');
    await madeOn(OLD);
    zernio.hourly = false;
    await choose(NEW);
    const names = wanted().flatMap(({ body }) => (readsHourlyWindow(body) ? [body.name] : []));
    expect([...(await status()).told!.absent].sort()).toEqual(names.sort());
  });

  it('waits with a login that may only read, and makes them when it may change rules', async () => {
    await madeOn(OLD);
    h.readOnly = 'Madison may only read.';
    await choose(NEW);
    await hourly(1);
    expect(creates()).toBe(0);
    expect(await status()).toMatchObject({ state: 'failed', problem: 'Madison may only read.' });
    h.readOnly = null;
    await start();
    expect(namesOn(NEW)).toEqual(allNames);
  });

  it('comes also for a Meta ad account', async () => {
    await madeOn(OLD, meta);
    await choose(NEW, meta);
    expect(namesOn(NEW)).toEqual(namesOn(OLD));
    expect(rulesOn(NEW).length).toBeGreaterThan(0);
    expect(statusOn(NEW)).toHaveLength(1);
  });

  it('reads a note of another version as none', async () => {
    await madeOn(OLD);
    const { workspaceId, customerId } = google;
    for (const text of ['{"state":"later"}', 'no json']) {
      await db.delete(madisonState);
      await db.insert(madisonState).values({ workspaceId, customerId: 'install:login-rules', pendingFindings: { [customerId]: text } });
      expect(await readLoginNote(db, google)).toBeNull();
    }
    await choose(NEW);
    expect(namesOn(NEW)).toEqual(allNames);
  });
});

/** The simple case, with every disturbance, and every thing that a person can do to an alert before it. */
const DISTURBANCES = {
  'nothing goes wrong': () => {},
  'the first look at Zernio fails': () => {
    h.api = { ...api, get: async () => Promise.reject(http(500)) };
  },
  'the try stops in the middle': () => {
    zernio.refuse = [null, null, http(500)];
  },
  'Zernio has no place for one more': () => {
    zernio.refuse = [null, http(402)];
  },
  'two presses come at once': () => {},
  'the process stops after the save': () => {},
  'the process stops before the save, and the person chooses again': () => choose(NEW, google, 'before the save'),
  'another run holds the ad account': () =>
    db
      .update(madisonRulesSetup)
      .set({ lockedUntil: new Date(Date.now() + 60_000) })
      .execute(),
};
const PERSON = {
  'changed nothing': () => {},
  'turned one off': (rule: Rule) => {
    rule.enabled = false;
  },
  'deleted one': (rule: Rule) => {
    zernio.rules = zernio.rules.filter((one) => one !== rule);
  },
  'changed one': (rule: Rule) => {
    rule.cooldownMinutes = 77;
  },
};
describe.each(['cloud', ''])('the same login connected again (MADISON_MODE "%s")', (mode) => {
  const cases = (Object.keys(DISTURBANCES) as (keyof typeof DISTURBANCES)[]).flatMap((disturbance) =>
    (Object.keys(PERSON) as (keyof typeof PERSON)[]).map((person) => ({ disturbance, person })),
  );
  it.each(cases)('the person $person, $disturbance', async ({ disturbance, person }) => {
    vi.stubEnv('MADISON_MODE', mode);
    await madeOn(OLD);
    h.accounts = [on(OLD)];
    const touched = ruleOf(OLD, 'zero-delivery');
    PERSON[person](touched);
    const others = structuredClone(rulesOn(OLD));
    await DISTURBANCES[disturbance]();
    if (disturbance === 'two presses come at once') await Promise.all([choose(NEW), choose(NEW)]);
    else await choose(NEW, google, disturbance === 'the process stops after the save' ? 'after the save' : null);
    await readyIsTrue();
    h.api = api;
    zernio.refuse = [];
    for (const hours of [1, 9, 20]) await hourly(hours);

    const isGone = person === 'turned one off' || person === 'deleted one';
    expect(namesOn(NEW)).toEqual(allNames.filter((name) => !isGone || name !== touched.name));
    expect(statusOn(NEW)).toHaveLength(1);
    if (person === 'changed one') expect(ruleOf(NEW, 'zero-delivery').cooldownMinutes).toBe(77);
    expect(rulesOn(OLD)).toEqual(others);
    expect(await status()).toMatchObject({ state: 'ready', told: told({ notMade: isGone ? [touched.name] : [] }) });
    // It only read, and made new ones: no call changes or deletes one. And nothing more happens after that.
    expect(zernio.calls.filter((call) => !/^(GET|POST) /.test(call))).toEqual([]);
    zernio.calls = [];
    await hourly(30);
    expect(zernio.calls).toEqual([]);
  });
});

/** Everything that Zernio can show on three logins, whatever happened before. */
const SHOWS = {
  'never had one': () => {},
  'all on': async (login: string) => madeOn(login),
  'all off': async (login: string) => {
    await madeOn(login);
    turnOff(login);
  },
  'some on, some off, some deleted': async (login: string) => {
    await madeOn(login);
    const [off, deleted] = rulesOn(login);
    off!.enabled = false;
    zernio.rules = zernio.rules.filter((rule) => rule !== deleted);
  },
  'all deleted': async (login: string) => {
    await madeOn(login);
    lose(login);
  },
};
type Show = keyof typeof SHOWS;
describe.each(['cloud', ''])('whatever Zernio shows (MADISON_MODE "%s")', (mode) => {
  const shows = Object.keys(SHOWS) as Show[];
  const cases = shows.flatMap((first) => shows.flatMap((second) => shows.map((here) => ({ first, second, here }))));
  it.each(cases)('$first on the first login, $second on the second, $here on this one', async ({ first, second, here }) => {
    vi.stubEnv('MADISON_MODE', mode);
    for (const [login, show] of [
      [OLD, first],
      [NEW, second],
      [THIRD, here],
    ] as const)
      await SHOWS[show](login);
    const others = structuredClone(zernio.rules);
    const checksOn = async (login: string) => {
      const ids = (await db.select().from(madisonOwnRules))[0]?.ruleChecks ?? {};
      return [...rulesOn(login), ...statusOn(login)].map(({ id }) => ids[id]);
    };
    await choose(THIRD);
    await readyIsTrue();
    await hourly(1);
    const seen = await status();
    // Ready, or the person is told why not. Never a failure with nothing to do.
    if (seen.state !== 'ready') expect(seen).toMatchObject({ state: 'failed', asks: expect.anything(), problem: expect.any(String) });
    if (seen.asks) expect(creates()).toBe(0);
    if (seen.asks?.usual) {
      await pressUsual();
      expect((await status()).state).toBe('ready');
      expect(new Set(await checksOn(THIRD))).toEqual(new Set([...wanted().map(checkOf), STATUS_CHECK]));
    }
    // None twice, and nothing that was there is changed.
    const checks = await checksOn(THIRD);
    expect(new Set(checks).size).toBe(checks.length);
    expect(zernio.rules.filter(({ id }) => others.some((rule) => rule.id === id))).toEqual(others);
    expect(zernio.calls.filter((call) => !/^(GET|POST) /.test(call))).toEqual([]);
  });
});

describe('the ad account through another login, by an order on the queue', () => {
  const orders: RulesOrder[] = [];
  /** The note of the last login, as it is when the order goes to the queue. */
  const notes: Awaited<ReturnType<typeof readLoginNote>>[] = [];
  beforeEach(() => {
    orders.length = notes.length = 0;
    h.behind.mockClear();
    setCloudRulesQueue(async (order) => {
      notes.push(await readLoginNote(db, google));
      orders.push(order);
    });
  });
  afterEach(() => setCloudRulesQueue(null));
  /** The consumer takes the settings of now (entry.ts). */
  const deliver = (order: RulesOrder) => runRulesOrder({ order, config: (h.accounts as MadisonConfig[])[0]!, log });
  const asks = { state: 'failed', asks: { usual: expect.any(String) } };

  it('gets the alerts once, also when the order comes twice, and the last login is on file before the order goes', async () => {
    await madeOn(OLD);
    h.accounts = [on(OLD)];
    await choose(NEW);
    expect(notes).toEqual([expect.objectContaining({ state: 'done', login: OLD })]);
    expect(creates()).toBe(0);
    expect(await status()).toMatchObject({ state: 'making' });
    expect(await deliver(orders[0]!)).toBe('done');
    expect(namesOn(NEW)).toEqual(allNames);
    expect(await status()).toMatchObject({ state: 'ready', told: told() });
    const made = creates();
    expect(await deliver(orders[0]!)).toBe('done');
    expect(creates()).toBe(made);
  });
  it('gets them from this process when the queue does not answer', async () => {
    setCloudRulesQueue(async () => {
      throw new Error('the queue does not answer');
    });
    await madeOn(OLD);
    h.accounts = [on(OLD)];
    await choose(NEW);
    expect(namesOn(NEW)).toEqual(allNames);
    expect(await status()).toMatchObject({ state: 'ready', told: told() });
  });
  it('gets them from the next hourly check when the order is lost', async () => {
    await madeOn(OLD);
    h.accounts = [on(OLD)];
    await choose(NEW);
    await hourly(1);
    expect(namesOn(NEW)).toEqual(allNames);
    expect(await status()).toMatchObject({ state: 'ready', told: told() });
  });
  it('compares the new alerts with the settings of now, after they are made', async () => {
    await madeOn(OLD);
    h.accounts = [on(OLD)];
    await choose(NEW);
    let there = 0;
    h.behind.mockImplementationOnce(async () => void (there = rulesOn(NEW).length));
    await deliver({ ...orders[0]!, isNew: true });
    expect(h.behind).toHaveBeenCalledExactlyOnceWith(google.customerId);
    expect(there).toBe(allNames.length);
  });
  it('makes no usual ones on another login that was saved after the press', async () => {
    await madeOn(OLD);
    h.accounts = [on(OLD)];
    turnOff(OLD);
    await choose(NEW);
    await deliver(orders[0]!);
    await pressUsual();
    zernio.connections.add(THIRD);
    h.beforeRead = () => void (h.accounts = [on(THIRD)]);
    await deliver(orders[1]!);
    expect(creates()).toBe(0);
    expect(await status()).toMatchObject({ ...asks, asks: { usual: THIRD } });
  });
  it('makes no usual ones where Madison asked when the press was for another login', async () => {
    await madeOn(OLD);
    h.accounts = [on(OLD)];
    turnOff(OLD);
    await choose(NEW);
    await deliver(orders[0]!);
    await choose(THIRD, google, null, true);
    h.beforeRead = () => void (h.accounts = [on(NEW)]);
    await deliver(orders[1]!);
    expect(creates()).toBe(0);
    expect(await status()).toMatchObject({ ...asks, asks: { usual: NEW } });
  });
  it('gets the usual ones after the press when the login went away and came back before the try', async () => {
    await madeOn(OLD);
    h.accounts = [on(OLD)];
    turnOff(OLD);
    await choose(NEW);
    await deliver(orders[0]!);
    await pressUsual();
    h.accounts = [on(THIRD)];
    h.beforeRead = () => void (h.accounts = [on(NEW)]);
    await deliver(orders[1]!);
    expect(namesOn(NEW)).toEqual(allNames);
    expect(await status()).toMatchObject({ state: 'ready' });
  });
  it('gets them on the login of now, and no look at the one of the order, when another one was saved just before the try', async () => {
    await madeOn(OLD);
    h.accounts = [on(OLD)];
    await choose(NEW);
    zernio.connections.add(THIRD);
    h.beforeRead = () => void (h.accounts = [on(THIRD)]);
    expect(await deliver(orders[0]!)).toBe('done');
    expect(namesOn(NEW)).toEqual([]);
    expect(namesOn(THIRD)).toEqual(allNames);
    expect(await readLoginNote(db, google)).toMatchObject({ state: 'done', login: THIRD });
    const made = creates();
    expect(await deliver(orders[0]!)).toBe('done');
    expect(creates()).toBe(made);
    expect(await status()).toMatchObject({ state: 'ready', told: told() });
  });
  it('gets nothing while a save of the settings runs, and the whole set after it', async () => {
    await madeOn(OLD);
    h.accounts = [on(OLD)];
    await choose(NEW);
    const { workspaceId } = google;
    const saves = { until: new Date(Date.now() + 60_000).toISOString() };
    const customerId = 'install:check-save';
    await db.insert(madisonState).values({ workspaceId, customerId, pendingFindings: saves });
    expect(await deliver(orders[0]!)).toBe('held');
    await hourly(0);
    expect(creates()).toBe(0);
    expect(await status()).toMatchObject({ state: 'making' });
    // The look did not begin: the note still names the login of before.
    expect(await readLoginNote(db, google)).toMatchObject({ state: 'done', login: OLD });
    await db.delete(madisonState).where(sql`customer_id = ${customerId}`);
    expect(await deliver(orders[0]!)).toBe('done');
    expect(namesOn(NEW)).toEqual(allNames);
    expect(await status()).toMatchObject({ state: 'ready', told: told() });
  });
  it('asks, and makes the usual ones after the press; a press that is lost keeps the question and its button', async () => {
    await madeOn(OLD);
    h.accounts = [on(OLD)];
    turnOff(OLD);
    await choose(NEW);
    await deliver(orders[0]!);
    expect(await status()).toMatchObject(asks);
    await pressUsual();
    expect(notes[1]).toMatchObject({ state: 'asks', login: NEW });
    await hourly(1);
    expect(creates()).toBe(0);
    expect(await status()).toMatchObject(asks);
    await pressUsual();
    await deliver(orders[2]!);
    expect(namesOn(NEW)).toEqual(allNames);
    expect(await status()).toMatchObject({ state: 'ready' });
  });
  it.each([
    ['before', [1, 2]],
    ['after', [2, 1]],
  ])('never takes a late press for the answer on another login: it comes %s the order of that one', async (_name, turns) => {
    await madeOn(OLD);
    h.accounts = [on(OLD)];
    turnOff(OLD);
    await choose(NEW);
    await deliver(orders[0]!);
    await pressUsual();
    await choose(THIRD);
    for (const turn of turns) await deliver(orders[turn]!);
    expect(creates()).toBe(0);
    expect(await status()).toMatchObject(asks);
  });
});

describe.each(['cloud', ''])('a login that changed before Madison kept a note of it (MADISON_MODE "%s")', (mode) => {
  beforeEach(async () => {
    vi.stubEnv('MADISON_MODE', mode);
    await madeOn(OLD);
    zernio.connections.add(NEW);
    h.accounts = [on(NEW)];
  });
  const T = Date.now();
  /** The hourly check read the whole list of the login. `any`: an alert of Madison is in it. */
  const check = (any: boolean | null, minutes: number, config = (h.accounts as MadisonConfig[])[0]!) =>
    noteCheckOfLogin(db, config, { any, now: new Date(T + minutes * 60_000) });
  const question = {
    // No try is asked for, so no try comes.
    state: 'ready',
    nextTryAt: null,
    // Nobody knows whether the login changed or the person deleted them: it is true for both.
    problem: 'This login has no alerts from Madison.',
    asks: { usual: NEW },
  };

  /** The hourly round of the cloud: the check with the list that Zernio gives, then the alerts that were left out. */
  const round = async (hours: number) => {
    const [config] = h.accounts as MadisonConfig[];
    const now = new Date(T + hours * 3_600_000);
    await noteCheckOfLogin(db, config!, {
      any: hasAlertsOf(config!, { rules: rulesOn(config!.socialAccountId), own: await ownIds() }),
      now,
    });
    if (mode && zernio.hourly) await addLeftOutRules({ db, config: config!, log, clock: () => now });
  };
  const hourlyChecks = wanted()
    .filter(({ body }) => readsHourlyWindow(body))
    .map(checkOf);
  /** The set was made on the old login while Zernio had no hourly numbers. */
  const leaveOut = async () => {
    const own = Object.entries(await ownIds());
    const gone = new Set(own.flatMap(([id, one]) => (hourlyChecks.includes(one) ? [id] : [])));
    expect(gone.size).toBe(4);
    zernio.rules = zernio.rules.filter(({ id }) => !gone.has(id));
    await db.update(madisonOwnRules).set({ ruleChecks: Object.fromEntries(own.filter(([id]) => !gone.has(id))) });
  };
  const comes = async () => (await checksToAdd(db, (h.accounts as MadisonConfig[])[0]!)).comes.size;

  const isQuiet = async () =>
    expect(await status()).toEqual({ platform: 'google', customerId: google.customerId, state: 'ready', nextTryAt: null, problem: null });

  it('is told after two checks, with no call to Zernio and no new alert, and nothing is made by itself', async () => {
    await isQuiet();
    await check(false, 0);
    await isQuiet();
    await check(false, 60);
    expect(await status()).toMatchObject(question);
    for (const hours of [2, 9, 30]) await hourly(hours);
    expect(await status()).toMatchObject(question);
    expect(zernio.calls).toEqual([]);
  });
  it('is told when a check saw the alerts on the login of before', async () => {
    h.accounts = [on(OLD)];
    await check(true, 0);
    h.accounts = [on(NEW)];
    await check(false, 60);
    await check(false, 120);
    expect(await status()).toMatchObject({ ...question, problem: 'Madison has no alerts on this login yet.' });
  });
  it('says nothing to a person who deleted all alerts on the same login', async () => {
    isEarly = true;
    h.accounts = [on(OLD)];
    await check(true, 0);
    lose(OLD);
    zernio.connections.add(OLD);
    const before = await status();
    for (const minutes of [60, 120, 180]) await check(false, minutes);
    expect(await status()).toEqual(before);
    expect(await readLoginNote(db, google)).toBeNull();
  });
  it('gets the usual alerts after the press, and the line goes', async () => {
    await check(false, 0);
    await check(false, 60);
    await pressUsual();
    expect(namesOn(NEW)).toEqual(allNames);
    expect(await status()).toMatchObject({ state: 'ready' });
    expect((await status()).asks).toBeUndefined();
    await check(true, 180);
    expect((await status()).asks).toBeUndefined();
  });
  it.each<[string, () => Promise<unknown>]>([
    ['two checks within minutes', () => check(false, 5)],
    ['a check that does not know', () => check(null, 60)],
    ['a good check between', async () => [await check(true, 30), await check(false, 60)]],
    [
      'another login between',
      async () => {
        zernio.connections.add(THIRD);
        h.accounts = [on(THIRD)];
        await check(false, 60);
      },
    ],
    ['checks of the login of before', async () => [await check(false, 60, on(OLD)), await check(false, 120, on(OLD))]],
  ])('is not told too early: %s', async (_name, then) => {
    isEarly = true;
    await check(false, 0);
    await then();
    await isQuiet();
  });
  it.each(['making', 'failed'] as const)('says nothing over a set-up that is %s', async (state) => {
    await db.update(madisonRulesSetup).set({ state });
    await check(false, 0);
    await check(false, 60);
    expect(await readLoginNote(db, google)).toBeNull();
  });
  it('writes over no note', async () => {
    await choose(NEW);
    const note = await readLoginNote(db, google);
    await check(false, 0);
    await check(false, 60);
    expect(await readLoginNote(db, google)).toEqual(note);
  });
  it('is not told any more when an alert of Madison is there again', async () => {
    await check(false, 0);
    await check(false, 60);
    await madeOn(NEW);
    await check(null, 90);
    expect(await status()).toMatchObject(question);
    await check(true, 120);
    await isQuiet();
  });
  it('keeps the question of a choice when a check finds an alert', async () => {
    turnOff(OLD);
    await choose(NEW);
    const before = await status();
    expect(before.asks).toEqual({ usual: NEW });
    await check(true, 60);
    expect(await status()).toEqual(before);
  });
  it('asks, and gets no alert by itself, when Zernio has the hourly numbers that it had not before', async () => {
    await leaveOut();
    for (const hours of [0, 1, 2, 9]) await round(hours);
    expect(creates()).toBe(0);
    expect(await comes()).toBe(0);
    expect(await status()).toMatchObject(question);
    await pressUsual();
    expect(namesOn(NEW)).toEqual(allNames);
  });
  it('still asks, and gets no alert by itself, when the hourly numbers come after the question', async () => {
    await leaveOut();
    zernio.hourly = false;
    for (const hours of [0, 1]) await round(hours);
    expect(await status()).toMatchObject(question);
    zernio.hourly = true;
    for (const hours of [2, 3, 10]) await round(hours);
    expect(creates()).toBe(0);
    expect(await status()).toMatchObject(question);
    await pressUsual();
    expect(namesOn(NEW)).toEqual(allNames);
  });
  it('gets no left-out alert when the check could not tell what is on the login', async () => {
    isEarly = true;
    await leaveOut();
    await check(null, 0);
    if (mode) await addLeftOutRules({ db, config: on(NEW), log, clock: () => new Date(T) });
    expect(creates()).toBe(0);
  });
  it('still gets the left-out alerts where the others are', async () => {
    await leaveOut();
    h.accounts = [on(OLD)];
    // An own server adds none by itself: there a person runs the command.
    isEarly = !mode;
    await round(0);
    expect(rulesOn(OLD)).toHaveLength(allNames.length - (mode ? 0 : 4));
  });
  it('gives no left-out alert to a person who deleted all', async () => {
    isEarly = true;
    await leaveOut();
    h.accounts = [on(OLD)];
    zernio.hourly = false;
    await round(0);
    lose(OLD);
    zernio.connections.add(OLD);
    zernio.hourly = true;
    for (const hours of [1, 2, 9]) await round(hours);
    expect(creates()).toBe(0);
    expect(await comes()).toBe(0);
    await isQuiet();
  });
  it('still asks when only alerts that read hourly numbers are there', async () => {
    await check(false, 0);
    await check(false, 60);
    zernio.rules.push({ ...ruleOf(OLD, hourlyChecks[0]!), id: 'late', accountId: NEW });
    await db.update(madisonOwnRules).set({ ruleChecks: { ...(await ownIds()), late: hourlyChecks[0]! } });
    await round(2);
    expect(await status()).toMatchObject(question);
  });
  it('says nothing when the key does not see the login, and asks once it does', async () => {
    zernio.connections.delete(NEW);
    await check(false, 0);
    await expect(check(false, 60)).rejects.toThrow('404');
    await isQuiet();
    zernio.connections.add(NEW);
    await check(false, 120);
    expect(await status()).toMatchObject(question);
  });
});
