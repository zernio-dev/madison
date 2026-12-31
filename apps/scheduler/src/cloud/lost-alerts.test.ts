import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The process that makes Madison's alerts ends at any point, or an answer of Zernio gets lost: what the next try does. With the real statements on
// the real migrations, and a Zernio that keeps the alerts. A process that ends is a call that never gives an answer.

const h = vi.hoisted(() => ({ api: null as unknown, v2: null as unknown, accounts: [] as object[], db: null as unknown, readOnly: null }));
vi.mock('@madison/core/madison/user-rules/zernio-rules-api', async (original) => ({
  ...(await original<object>()),
  ownRulesApis: () => ({ api: h.api, v2: h.v2 }),
  whyReadOnly: async () => h.readOnly,
}));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => h.db }));
vi.mock('@madison/core/madison/setup/check-settings', async (original) => ({
  ...(await original<object>()),
  lookForAlertsBehind: async () => {},
}));
vi.mock('@madison/core/madison/workspace-settings-write', async (original) => ({
  ...(await original<object>()),
  readWorkspaceSettingsAgain: async () => {},
}));
vi.mock('@madison/core/madison/setup/setup-access', async (original) => ({
  ...(await original<object>()),
  chosenAccounts: () => h.accounts,
  isChosenNow: async (_db: unknown, { socialAccountId }: { socialAccountId: string }) =>
    (h.accounts as MadisonConfig[]).some((one) => one.socialAccountId === socialAccountId),
}));

import { madisonOwnRules } from '@madison/core/db/schema/madison-own-rules';
import { madisonRulesSetup } from '@madison/core/db/schema/madison-rules-setup';
import { madisonSweeps } from '@madison/core/db/schema/madison-sweeps';
import { madisonState } from '@madison/core/db/schema/madison-state';
import { madisonAccounts, type MadisonConfig } from '@madison/core/madison/config';
import { replaceLoginNote } from '@madison/core/madison/repositories/login-rules.repository';
import { endAskedRule, readAskedRules, readCheckSave, replaceAskedRule } from '@madison/core/madison/repositories/check-save.repository';
import { findOwnRuleIds } from '@madison/core/madison/repositories/own-rules.repository';
import { checkOf, madisonRules, makesNow, STATUS_CHECK, statusAutomationOf } from '@madison/core/madison/rules/definitions';
import { markOf } from '@madison/core/madison/rules/plan-rule-sync';
import { type IsElsewhere, isAlertElsewhere } from '@madison/core/madison/services/lost-alerts';
import { createOwnRule, newRule } from '@madison/core/madison/services/create-own-rule';
import { lookEnded } from '@madison/core/madison/setup/login-rules';
import { runRulesOrder } from '@madison/core/madison/setup/rules-order';
import { readRulesStatus, retryMissingRules } from '@madison/core/madison/setup/setup-rules';
import type { MadisonDb } from '@madison/core/madison/types';
import { type ZernioApi, ZernioApiError } from '@madison/core/zernio-api/client';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const google = madisonAccounts().find(({ platform }) => platform === 'google')!;
const { workspaceId, customerId, platform } = google;
const LOGIN = 'a'.repeat(24);
const OTHER_LOGIN = 'b'.repeat(24);
const on = (login: string): MadisonConfig => ({ ...google, socialAccountId: login });
const config = on(LOGIN);

interface Alert {
  id: string;
  name: string;
  login: string;
  createdAt: string;
  /** The body of the create, and what a person changed since. */
  body: Record<string, unknown>;
}
/** `before` and `after`: the process ends right before or right after Zernio makes the alert. `lost` and `none`: no answer, and Zernio made it or not. */
type Fault = 'before' | 'after' | 'lost' | 'none' | ZernioApiError;
const zernio = {
  alerts: [] as Alert[],
  logins: new Set<string>(),
  /** By the number of the create, from 1. */
  faults: new Map<number, Fault>(),
  creates: 0,
  calls: 0,
  keys: [] as { name: string; key: string | undefined }[],
  /** Zernio's clock. */
  now: () => new Date(),
  ended: () => {},
  /** What the lists of a login answer in place of a list. */
  refuses: new Map<string, Error>(),
  /** Alerts of Madison on another ad account of the same login. */
  ofOtherAccounts: [] as Alert[],
  /** Runs before each create. */
  onCreate: async () => {},
};
const isRule = ({ body }: Alert) => !('trigger' in body);
const asRule = ({ id, name, body, login, createdAt }: Alert) => ({
  campaignIds: null,
  groups: null,
  filters: [],
  ...body,
  lifecycle: body.lifecycle ?? null,
  schedule: { everyMinutes: null, times: null, startsAt: null, endsAt: null, quietHours: null, ...(body.schedule as object) },
  id,
  name,
  accountId: login,
  createdAt,
});
interface Schema {
  parse(value: unknown): unknown;
}
const never = () => {
  zernio.ended();
  return new Promise<never>(() => {});
};
const api = {
  async get(path: string, query: Record<string, string | undefined>, schema: Schema) {
    zernio.calls += 1;
    if (path.endsWith('/hourly-windows')) return schema.parse({ hourlyWindows: true });
    const { accountId } = query;
    const refusal = zernio.refuses.get(accountId ?? '');
    if (refusal) throw refusal;
    const alerts = zernio.alerts.filter(({ login }) => !accountId || login === accountId);
    if (path.endsWith('/automations'))
      return schema.parse({
        // Zernio has each ad rule in this list too, also those of the other ad accounts of the login.
        automations: [...alerts, ...zernio.ofOtherAccounts].map(({ id, name, body, createdAt }) =>
          'trigger' in body
            ? { ...body, id, name, createdAt }
            : {
                id,
                kind: 'ad_rule',
                name,
                status: 'active',
                trigger: { type: 'schedule', every: '1h' },
                conditions: body.conditions,
                steps: [],
                createdAt,
              },
        ),
        nextCursor: null,
      });
    const skip = Number(query.skip);
    return schema.parse({
      rules: alerts
        .filter(isRule)
        .slice(skip, skip + Number(query.limit))
        .map(asRule),
    });
  },
  async post(_path: string, body: Record<string, unknown> & { name: string }, schema: Schema, key?: string) {
    zernio.calls += 1;
    zernio.creates += 1;
    const fault = zernio.faults.get(zernio.creates);
    zernio.keys.push({ name: body.name, key });
    await zernio.onCreate();
    if (fault instanceof ZernioApiError) throw fault;
    if (fault === 'before') return never();
    if (fault === 'none') throw new ZernioApiError('no answer', 'timeout');
    const id = `z-${zernio.creates}`;
    const login = (body.accountId ?? (body.trigger as { accountIds: string[] }).accountIds[0]) as string;
    zernio.alerts.push({ id, name: body.name, login, createdAt: zernio.now().toISOString(), body: structuredClone(body) });
    if (fault === 'after') return never();
    if (fault === 'lost') throw new ZernioApiError('no answer', 'timeout');
    return schema.parse({ rule: { id }, automation: { id } });
  },
  async request() {
    throw new Error('Madison changes no alert here');
  },
};
const v2 = {
  async get(path: string) {
    if (path === '/account-health') return { data: [...zernio.logins].map((id) => ({ id })), pagination: { nextCursor: null } };
    const id = /^\/accounts\/([^/]+)\/health$/.exec(path)?.[1];
    if (!id || !zernio.logins.has(id)) throw new ZernioApiError('Zernio 404', 'http', { status: 404 });
    return { platform: 'googleads', profileId: google.profileId };
  },
};
const http = (status: number) => new ZernioApiError(`Zernio ${status}`, 'http', { status, code: 'x' });

/** The whole set, in the order in which Madison makes it. */
const set = [
  ...madisonRules(config)
    .filter(({ checkKey }) => makesNow(checkKey))
    .map((rule) => ({ check: checkOf(rule), name: rule.body.name, body: { ...rule.body } as Record<string, unknown> })),
  { check: STATUS_CHECK, name: statusAutomationOf(config).name, body: { ...statusAutomationOf(config) } as Record<string, unknown> },
];
const names = set.map(({ name }) => name).sort();
const namesAt = (login = LOGIN) =>
  zernio.alerts
    .filter((one) => one.login === login)
    .map(({ name }) => name)
    .sort();

const log = { info: vi.fn(), warn: vi.fn() };
const HOUR = 3_600_000;
const later = (hours: number) => new Date(Date.now() + hours * HOUR);
const isElsewhere: IsElsewhere = (alert) => isAlertElsewhere(db, alert);
/** Null: a process that sees only its own workspace. */
type Asks = typeof isElsewhere | null;
/** The order of a person's choice, as the queue brings it. */
const order = (asks: Asks = isElsewhere) =>
  runRulesOrder({
    order: { picked: true, usualOn: null, isNew: false, check: false },
    config: h.accounts[0] as MadisonConfig,
    log,
    isElsewhere: asks ?? undefined,
  });
/** The hourly check, so many hours from now. */
const hourly = (hours: number, asks: Asks = isElsewhere) => {
  zernio.now = () => later(hours);
  return retryMissingRules({ db, log, accounts: h.accounts as MadisonConfig[], clock: () => later(hours), isElsewhere: asks ?? undefined });
};
/** Runs a try until its process ends. */
async function cut(at: number, fault: 'before' | 'after', run: () => Promise<unknown> = order) {
  zernio.faults.set(zernio.creates + at, fault);
  await Promise.race([
    new Promise<void>((resolve) => (zernio.ended = resolve)),
    run().then(() => Promise.reject(new Error('It did not end'))),
  ]);
}
const status = async () => (await readRulesStatus())[0];
const row = async () => (await db.select().from(madisonRulesSetup))[0]!;
const ownIds = async () => (await findOwnRuleIds(db, google)) ?? {};
const notes = async () => {
  const [kept] = await db.select().from(madisonState).where(eq(madisonState.customerId, 'install:check-save'));
  return Object.fromEntries(Object.entries(kept?.pendingFindings ?? {}).filter(([key]) => /^(asked|repair):/.test(key)));
};
async function isWhole(login = LOGIN) {
  expect(namesAt(login)).toEqual(names);
  expect(await status()).toMatchObject({ state: 'ready', problem: null });
  const here = zernio.alerts.filter((one) => one.login === login).map(({ id }) => id);
  expect(Object.keys(await ownIds())).toEqual(expect.arrayContaining(here));
  expect(await notes()).toEqual({});
}

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);
beforeEach(async () => {
  zernio.ofOtherAccounts = set.map(({ name, body }, index) => ({
    id: `other-${index}`,
    name,
    login: LOGIN,
    createdAt: new Date().toISOString(),
    body: isRule({ body } as Alert)
      ? body
      : { ...body, trigger: { ...(body.trigger as object), filter: { field: 'adAccountId', op: 'equals', value: '999' } } },
  }));
  for (const table of ['madison_own_rules', 'madison_rules_setup', 'madison_state', 'madison_sweeps'])
    await pg.execute(sql.raw(`delete from ${table}`));
  Object.assign(zernio, { alerts: [], logins: new Set([LOGIN]), faults: new Map(), creates: 0, calls: 0, keys: [], refuses: new Map() });
  Object.assign(zernio, { now: () => new Date(), ended: () => {}, onCreate: async () => {} });
  Object.assign(h, { api, v2, accounts: [config], db });
  vi.stubEnv('MADISON_MODE', 'cloud');
});
afterEach(() => vi.unstubAllEnvs());

const LAST = set.length;
/** The text that sends a person to look for another Madison. */
const OF_ANOTHER = /another Madison may use it/;

describe('a try that is cut', () => {
  it.each([1, 2, 7, LAST])('before Zernio gets the call for number %i: the hourly check makes the rest', async (at) => {
    await cut(at, 'before');
    expect(namesAt()).toHaveLength(at - 1);
    await hourly(1);
    await isWhole();
  });

  it.each([1, 2, 7, LAST])('after Zernio made number %i: the hourly check takes it and makes the rest', async (at) => {
    await cut(at, 'after');
    expect(namesAt()).toHaveLength(at);
    expect(Object.keys(await ownIds())).toHaveLength(at - 1);
    await hourly(1);
    await isWhole();
    expect(zernio.creates).toBe(LAST);
  });

  it('after the id was stored and before the note of the call ended: nothing is made twice', async () => {
    let kept = {};
    zernio.onCreate = async () => void (kept = zernio.creates === 7 ? await notes() : kept);
    await cut(8, 'before');
    // The note of number 7 is there again, as it was before its call.
    await pg.execute(
      sql`update madison_state set pending_findings = pending_findings || ${JSON.stringify(kept)}::jsonb where customer_id = 'install:check-save'`,
    );
    expect(Object.keys(await notes())).toHaveLength(2);
    await hourly(1);
    await isWhole();
    expect(zernio.creates).toBe(LAST + 1);
  });

  it('after the id was stored: an equal alert of the same minutes, of another Madison, is not taken for the noted one', async () => {
    let kept = {};
    zernio.onCreate = async () => void (kept = zernio.creates === 7 ? await notes() : kept);
    await cut(8, 'before');
    await pg.execute(
      sql`update madison_state set pending_findings = pending_findings || ${JSON.stringify(kept)}::jsonb where customer_id = 'install:check-save'`,
    );
    zernio.alerts.push({ ...zernio.alerts[6]!, id: 'theirs' });
    await hourly(1);
    expect(await ownIds()).not.toHaveProperty('theirs');
    expect((await status())!.problem).toMatch(OF_ANOTHER);
  });

  it('comes again from the queue: the second delivery takes what is there', async () => {
    await cut(7, 'after');
    expect(await order()).toBe('held');
    await db.update(madisonRulesSetup).set({ lockedUntil: new Date(Date.now() - 1000) });
    await order();
    await isWhole();
  });

  it('two times one after the other', async () => {
    await cut(3, 'after');
    await cut(4, 'after', () => hourly(1));
    await hourly(2);
    await isWhole();
    expect(zernio.creates).toBe(LAST);
  });

  it('sends the same key again for the same alert, and another one for each other alert', async () => {
    await cut(7, 'before');
    await hourly(1);
    const seventh = zernio.keys.filter(({ name }) => name === set[6]!.name).map(({ key }) => key);
    expect(seventh).toEqual([expect.any(String), seventh[0]]);
    expect(new Set(zernio.keys.map(({ key }) => key)).size).toBe(LAST);
  });

  it.each(['before', 'after'] as const)('%s the call, with the next try after the key ended', async (fault) => {
    await cut(7, fault);
    await hourly(30);
    await isWhole();
    const seventh = zernio.keys.filter(({ name }) => name === set[6]!.name).map(({ key }) => key);
    expect(new Set(seventh).size).toBe(fault === 'before' ? 2 : 1);
  });

  it('on an own server: the hourly check ends the set there too, and nothing is made twice', async () => {
    vi.stubEnv('MADISON_MODE', '');
    await cut(7, 'after');
    await hourly(1, null);
    await isWhole();
    expect(zernio.creates).toBe(LAST);
  });
});

describe('an answer that gets lost', () => {
  it.each([
    [1, 'lost'],
    [7, 'lost'],
    [LAST, 'lost'],
    [1, 'none'],
    [7, 'none'],
    [LAST, 'none'],
  ] as const)('of number %i (%s): the next try makes what is missing, and asks the person for nothing', async (at, fault) => {
    zernio.faults.set(at, fault);
    await order();
    const { state, problem } = (await status())!;
    expect(state).toBe('failed');
    expect(problem).toMatch(/^Zernio did not confirm that it created ".+"\. Madison checks this by itself\.$/);
    await hourly(1);
    await isWhole();
  });

  it('from a gateway, which does not say how the call ended: the next choice waits too', async () => {
    zernio.faults.set(7, new ZernioApiError('502 Bad Gateway', 'http', { status: 502 }));
    await order();
    await order();
    expect(zernio.creates).toBe(7);
    await hourly(1);
    await isWhole();
  });

  it('three times, and another Madison made the same alert between two of them: it stays', async () => {
    await cut(7, 'before');
    zernio.faults.set(8, 'none').set(9, 'none');
    await hourly(1);
    await hourly(8);
    const { name, body } = set[6]!;
    zernio.alerts.push({ id: 'theirs', name, login: LOGIN, createdAt: later(3).toISOString(), body });
    await hourly(16);
    expect(await ownIds()).not.toHaveProperty('theirs');
    expect((await status())!.problem).toMatch(OF_ANOTHER);
  });

  it('of an alert on the login that the person left: Madison knows it, also when Zernio is busy at the first look there', async () => {
    zernio.logins.add(OTHER_LOGIN);
    await cut(7, 'after');
    await db.update(madisonRulesSetup).set({ lockedUntil: new Date(Date.now() - 1000) });
    h.accounts = [on(OTHER_LOGIN)];
    zernio.refuses.set(LOGIN, new ZernioApiError('busy', 'rate-limited', { status: 429 }));
    await order();
    expect((await status())!.state).toBe('failed');
    expect(zernio.creates).toBe(7);
    zernio.refuses.clear();
    await hourly(1);
    expect(await ownIds()).toHaveProperty('z-7');
    expect(namesAt(OTHER_LOGIN)).toEqual(names);
  });

  it('and the settings changed since: the alert is taken, and follows the settings of now', async () => {
    const changed = { ...config, floors: { ...config.floors, clicks: config.floors.clicks + 5 } };
    const at = set.findIndex(({ check }) => check === 'conversion-health');
    await cut(at + 1, 'after');
    h.accounts = [changed];
    await hourly(1);
    expect(await ownIds()).toHaveProperty(`z-${at + 1}`);
    expect((await readCheckSave(db, workspaceId)).behind).toBe(true);
  });

  it('with a choice in the same minute: no second one, also when Zernio makes it only now', async () => {
    zernio.faults.set(7, 'none');
    await order();
    await order();
    expect(zernio.creates).toBe(7);
    expect((await status())!.problem).not.toMatch(OF_ANOTHER);
    const { name, body } = set[6]!;
    zernio.alerts.push({ id: 'late', name, login: LOGIN, createdAt: new Date().toISOString(), body });
    await hourly(1);
    await isWhole();
  });
});

describe('an alert with a name of Madison that nothing proves to be its own', () => {
  const put = (over: Partial<Alert> = {}, { name, body } = set[6]!) =>
    zernio.alerts.push({ id: 'theirs', name, login: LOGIN, createdAt: new Date().toISOString(), body, ...over });
  const isLeftAlone = async () => {
    expect(await ownIds()).not.toHaveProperty('theirs');
    expect(namesAt().filter((name) => name === set[6]!.name)).toHaveLength(1);
    expect(await status()).toMatchObject({ state: 'failed', nextTryAt: null, problem: expect.stringMatching(OF_ANOTHER) });
    const { calls } = zernio;
    for (const hours of [2, 9, 40]) await hourly(hours);
    expect(zernio.calls).toBe(calls);
  };

  it('is of another workspace, which knows it: it stays', async () => {
    await cut(7, 'before');
    put();
    await db.insert(madisonOwnRules).values({ workspaceId: 'another', customerId, ruleChecks: { theirs: set[6]!.check } });
    await hourly(1);
    await isLeftAlone();
  });

  it('is of another workspace that was cut at the same time, and does not know it yet: it stays', async () => {
    await cut(7, 'before');
    put();
    const [note] = Object.entries(await notes());
    await db
      .insert(madisonState)
      .values({ workspaceId: 'another', customerId: 'install:check-save', pendingFindings: { [note![0]]: note![1] } });
    await hourly(1);
    await isLeftAlone();
  });

  it('is of another workspace, and the person gives it another name as the page asks: the next choice makes the rest', async () => {
    await cut(7, 'before');
    put();
    await db.insert(madisonOwnRules).values({ workspaceId: 'another', customerId, ruleChecks: { theirs: set[6]!.check } });
    await hourly(1);
    await isLeftAlone();
    zernio.alerts.find(({ id }) => id === 'theirs')!.name = 'Theirs';
    // The first call is only a moment ago for this choice, so a later try ends it.
    await order();
    await hourly(41);
    expect(namesAt()).toEqual([...names, 'Theirs'].sort());
    expect(await status()).toMatchObject({ state: 'ready', problem: null });
    expect(await ownIds()).not.toHaveProperty('theirs');
    expect(await notes()).toEqual({});
  });

  it('is of a person, who made it with other limits: it stays', async () => {
    await cut(7, 'before');
    put({ body: { ...set[6]!.body, cooldownMinutes: 5 } });
    await hourly(1);
    await isLeftAlone();
  });

  it.each([
    ['only for some campaigns', { campaignIds: ['1'] }],
    ['with a time to end', { schedule: { ...(set[6]!.body.schedule as object), endsAt: '2027-01-01T00:00:00.000Z' } }],
  ])('is of a person, who made it %s: it stays', async (_name, part) => {
    await cut(7, 'before');
    put({ body: { ...set[6]!.body, ...part } });
    await hourly(1);
    await isLeftAlone();
  });

  it.each([
    ['long before', -1],
    ['long after', 0.5],
  ])('was made %s the try of Madison: it stays', async (_name, hours) => {
    await cut(7, 'before');
    put({ createdAt: later(hours).toISOString() });
    await hourly(1);
    await isLeftAlone();
  });

  it('is there two times: no one says which one is of Madison', async () => {
    await cut(7, 'after');
    put({ name: 'The same with another name' });
    await hourly(1);
    expect(await ownIds()).not.toHaveProperty('theirs');
    expect((await status())!.problem).toMatch(OF_ANOTHER);
  });

  it('is on another login: it is not in the way', async () => {
    await cut(7, 'before');
    put({ login: OTHER_LOGIN });
    await hourly(1);
    await isWhole();
  });

  it('is there while nobody can ask the other workspaces: a later try decides, and the page says nothing of another Madison', async () => {
    await cut(7, 'after');
    await hourly(1, null);
    expect(await ownIds()).not.toHaveProperty('z-7');
    const { state, problem } = (await status())!;
    expect(state).toBe('failed');
    expect(problem).not.toMatch(OF_ANOTHER);
    await hourly(2);
    await isWhole();
  });
});

describe('what a person did meanwhile', () => {
  it('an alert that they turned off stays off, and one with a new name keeps it', async () => {
    await cut(7, 'after');
    Object.assign(zernio.alerts[6]!, { name: 'Ours', body: { ...zernio.alerts[6]!.body, enabled: false } });
    await hourly(1);
    expect(namesAt()).toEqual(names.map((name) => (name === set[6]!.name ? 'Ours' : name)).sort());
    expect(await ownIds()).toHaveProperty('z-7');
    expect(zernio.alerts[6]!.body.enabled).toBe(false);
    expect((await status())!.state).toBe('ready');
  });

  it('one with a new name is no version of Madison: a later save of the settings leaves it', async () => {
    await cut(7, 'after');
    zernio.alerts[6]!.name = 'Ours';
    await hourly(1);
    const { written } = await readCheckSave(db, workspaceId);
    expect(written['z-7']).toEqual([markOf(set[6]!.body as unknown as Parameters<typeof markOf>[0])]);
    expect(written['z-7']).not.toEqual([markOf(asRule(zernio.alerts[6]!) as unknown as Parameters<typeof markOf>[0])]);
  });

  it('one that Madison knew and they deleted stays deleted', async () => {
    await cut(7, 'after');
    zernio.alerts = zernio.alerts.filter(({ id }) => id !== 'z-2');
    await hourly(1);
    expect(namesAt()).toEqual(names.filter((name) => name !== set[1]!.name));
  });
});

describe('a set that a version before the notes left', () => {
  const TEXT = `A rule in Zernio has the name of one of Madison's alerts: "${set[6]!.name}". If nobody in your team made it, another Madison may use it. Do not delete it: rename it there, then choose the ad account again.`;
  /** `stored`: the numbers of the alerts whose ids are stored. `lost`: the one that Zernio made right after the last of them. */
  async function left({ stored, lost, problem }: { stored: number[]; lost: number | null; problem: string }) {
    const at = later(-48);
    for (const number of [...stored, ...(lost ? [lost] : [])]) {
      const { name, body } = set[number - 1]!;
      zernio.alerts.push({
        id: `old-${number}`,
        name,
        login: LOGIN,
        createdAt: new Date(at.getTime() + number * 1000).toISOString(),
        body,
      });
    }
    const ruleChecks = Object.fromEntries(stored.map((number) => [`old-${number}`, set[number - 1]!.check]));
    await db
      .insert(madisonOwnRules)
      .values({ workspaceId, customerId, ruleChecks, createdAt: at, updatedAt: new Date(at.getTime() + 7000) });
    await db.insert(madisonRulesSetup).values({ workspaceId, customerId, platform, state: 'failed', made: -1, failures: 1, problem });
    // It is stored before the first alert of a set.
    await replaceLoginNote(db, config, { seen: null, next: lookEnded(config) });
  }
  const textOf = (number: number) => TEXT.replace(set[6]!.name, set[number - 1]!.name);

  it.each([
    ['one is stored, the next one is lost, and the rest was never made', [1], 2],
    ['only number 6 is stored, number 7 is lost, and the ones before were never made', [6], 7],
    ['six are stored and the seventh is lost', [1, 2, 3, 4, 5, 6], 7],
  ])('%s: the hourly check makes the rest, with no click and none twice', async (_name, stored, lost) => {
    await left({ stored, lost, problem: textOf(lost) });
    expect((await status())!.problem).toBe('Madison could not finish the alerts. Madison tries again by itself.');
    await hourly(0);
    await isWhole();
    expect(zernio.creates).toBe(LAST - stored.length - 1);
    const { calls } = zernio;
    for (const hours of [1, 2, 30]) await hourly(hours);
    expect(zernio.calls).toBe(calls);
  });

  it('is not taken for another problem that waits for a person', async () => {
    await left({ stored: [1], lost: 2, problem: 'Zernio does not let Madison make alerts on this ad account.' });
    await hourly(0);
    expect(zernio.calls).toBe(0);
  });

  it('keeps the lost one deleted when a person deleted it since, as the page named it', async () => {
    await left({ stored: [1, 2, 3, 4, 5, 6], lost: null, problem: TEXT });
    await hourly(0);
    expect(namesAt()).toEqual(names.filter((name) => name !== set[6]!.name));
    expect((await status())!.state).toBe('ready');
  });

  it.each([
    [
      'another workspace knows it',
      async () =>
        void (await db.insert(madisonOwnRules).values({ workspaceId: 'another', customerId, ruleChecks: { 'old-7': set[6]!.check } })),
    ],
    ['it is older than the set', async () => void (zernio.alerts.at(-1)!.createdAt = later(-100).toISOString())],
    [
      'it is not the next one of the set',
      async () => void Object.assign(zernio.alerts.at(-1)!, { name: set[10]!.name, body: set[10]!.body }),
    ],
    [
      'a second one of Madison is not known',
      async () => void zernio.alerts.push({ ...zernio.alerts.at(-1)!, id: 'more', name: set[7]!.name, body: set[7]!.body }),
    ],
  ])('stops for a person when %s', async (_name, change) => {
    await left({ stored: [1, 2, 3, 4, 5, 6], lost: 7, problem: TEXT });
    await change();
    await hourly(0);
    expect(await ownIds()).not.toHaveProperty('old-7');
    expect((await status())!.problem).toMatch(OF_ANOTHER);
    expect(zernio.creates).toBe(0);
    const { calls } = zernio;
    for (const hours of [1, 30]) await hourly(hours);
    expect(zernio.calls).toBe(calls);
  });

  describe('and the page named an alert of another workspace, made at another time and with other limits', () => {
    const NEW_NAME = 'Theirs';
    const theirs = () => zernio.alerts.find(({ id }) => id === 'theirs')!;
    const made = () => namesAt().filter((name) => name === set[6]!.name).length;
    beforeEach(async () => {
      await left({ stored: [1, 2, 3, 4, 5, 6], lost: null, problem: TEXT });
      const { name, body } = set[6]!;
      zernio.alerts.push({
        id: 'theirs',
        name,
        login: LOGIN,
        createdAt: later(-500).toISOString(),
        body: { ...body, cooldownMinutes: 5 },
      });
      await db.insert(madisonOwnRules).values({ workspaceId: 'another', customerId, ruleChecks: { theirs: set[6]!.check } });
    });
    const isMadeOnce = async () => {
      expect(namesAt()).toEqual([...names, NEW_NAME].sort());
      expect(await status()).toMatchObject({ state: 'ready', problem: null });
      expect(await ownIds()).not.toHaveProperty('theirs');
      expect(Object.keys(await ownIds()).filter((id) => id.startsWith('deleted:'))).toEqual([]);
      expect(await notes()).toEqual({});
      expect(zernio.creates).toBe(LAST - 6);
    };

    it('the person gave it another name: the hourly check makes the one of Madison, one time', async () => {
      theirs().name = NEW_NAME;
      await hourly(0);
      await isMadeOnce();
      for (const hours of [1, 2, 30]) await hourly(hours);
      await isMadeOnce();
    });

    it('the person gave it another name, and chooses again while the hourly check runs: it is made one time', async () => {
      theirs().name = NEW_NAME;
      await Promise.all([hourly(0), order(), hourly(0)]);
      await isMadeOnce();
      await order();
      await isMadeOnce();
    });

    it('the person deleted it: it stays deleted, also beside an alert of their own', async () => {
      Object.assign(theirs(), { id: 'person', name: 'My own alert' });
      await hourly(0);
      await hourly(1);
      expect(made()).toBe(0);
      expect((await status())!.state).toBe('ready');
    });

    it('an alert with another name that the other workspace made for something else says nothing: it stays deleted', async () => {
      theirs().name = NEW_NAME;
      await db
        .update(madisonOwnRules)
        .set({ ruleChecks: { theirs: set[7]!.check } })
        .where(eq(madisonOwnRules.workspaceId, 'another'));
      await hourly(0);
      expect(made()).toBe(0);
    });

    it.each([
      ['the list of Zernio cannot be read', () => zernio.refuses.set(LOGIN, http(500)), isElsewhere],
      ['nobody can ask the other workspaces', () => {}, null],
    ])('%s: nothing is made or counted as deleted, and a later check makes it', async (_name, change, asks) => {
      theirs().name = NEW_NAME;
      change();
      await hourly(0, asks);
      expect(zernio.creates).toBe(0);
      expect(Object.keys(await ownIds())).toHaveLength(6);
      expect((await status())!.state).toBe('failed');
      zernio.refuses.clear();
      await hourly(8);
      await isMadeOnce();
    });

    it('only the first page of the list can be read: nothing is made or counted as deleted', async () => {
      theirs().name = NEW_NAME;
      const mine = Array.from({ length: 100 }, (_, index) => ({ ...theirs(), id: `mine-${index}`, name: `Mine ${index}` }));
      zernio.alerts.unshift(...mine);
      h.api = {
        ...api,
        get: async (path: string, query: Record<string, string | undefined>, schema: Schema) => {
          if (Number(query.skip) > 0) throw http(500);
          return api.get(path, query, schema);
        },
      };
      await hourly(0);
      expect(zernio.creates).toBe(0);
      expect(Object.keys(await ownIds())).toHaveLength(6);
    });
  });

  it('stops after five tries that fail, and a choice starts again', async () => {
    await left({ stored: [6], lost: 7, problem: TEXT });
    for (let number = 1; number <= 50; number += 1) zernio.faults.set(number, http(500));
    let tries = 0;
    for (let hours = 0; hours < 100; hours += 7) {
      const { creates } = zernio;
      await hourly(hours);
      tries += Number(zernio.creates > creates);
    }
    expect(tries).toBe(5);
    expect((await status())!.problem).toMatch(/Choose the ad account again to make the rest\.$/);
    expect((await row()).nextTryAt).toBeNull();
    zernio.faults.clear();
    zernio.now = () => new Date();
    await order();
    await isWhole();
  });

  it('and the person deleted the alert that the page named: it stays deleted, also when Zernio is busy at the first tries', async () => {
    await left({ stored: [1, 2, 3, 4, 5, 6], lost: null, problem: TEXT });
    log.info.mockClear();
    zernio.refuses.set(LOGIN, new ZernioApiError('busy', 'rate-limited', { status: 429 }));
    await hourly(0);
    await hourly(1);
    zernio.refuses.clear();
    await hourly(8);
    expect(namesAt()).toEqual(names.filter((name) => name !== set[6]!.name));
    expect((await status())!.state).toBe('ready');
    expect(await notes()).toEqual({});
    expect(log.info.mock.calls.flat().filter((line) => /own again/.test(String(line)))).toEqual([]);
  });

  it('stops after five tries also when each one is cut, and a choice makes the rest', async () => {
    await left({ stored: [6], lost: 7, problem: TEXT });
    for (let tries = 0; tries < 5; tries += 1) await cut(1, 'before', () => hourly(tries - 40));
    const { creates } = zernio;
    await hourly(-30);
    await hourly(-1);
    expect(zernio.creates).toBe(creates);
    expect(await status()).toMatchObject({ state: 'failed', problem: expect.stringMatching(/Choose the ad account again/) });
    zernio.now = () => new Date();
    await order();
    await isWhole();
  });

  it('stops after five tries also when the first one is cut', async () => {
    await left({ stored: [6], lost: 7, problem: TEXT });
    await cut(1, 'before', () => hourly(0));
    for (let number = 2; number <= 50; number += 1) zernio.faults.set(number, http(500));
    let tries = 1;
    for (let hours = 1; hours < 100; hours += 7) {
      const { creates } = zernio;
      await hourly(hours);
      tries += Number(zernio.creates > creates);
    }
    expect(tries).toBe(5);
  });

  describe('and whose connection is gone', () => {
    beforeEach(async () => {
      await left({ stored: [6], lost: 7, problem: TEXT });
      zernio.logins.clear();
      h.accounts = [];
    });
    it('says so, and not that Madison tries again; a try after the person connected again says what it found', async () => {
      h.accounts = [config];
      const stopped = { since: new Date(Date.now() + 1000).toISOString() };
      await db.insert(madisonSweeps).values({
        workspaceId,
        customerId,
        kind: 'hourly',
        trigger: 'cron',
        status: 'parked',
        startedAt: new Date(),
        summary: { stopped } as never,
      });
      const gone = {
        state: 'failed',
        nextTryAt: null,
        problem: expect.stringMatching(/^Zernio does not find the connection of this ad account/),
      };
      expect(await status()).toMatchObject(gone);
      const nextTryAt = later(1);
      await db.update(madisonRulesSetup).set({ nextTryAt, problem: 'Madison could not finish the alerts. Madison tries again by itself.' });
      expect(await status()).toMatchObject(gone);
      await db.update(madisonRulesSetup).set({ updatedAt: later(0.5) });
      expect(await status()).toMatchObject({ nextTryAt: nextTryAt.toISOString(), problem: expect.stringMatching(/tries again by itself/) });
    });
    it('gets nothing, and no line in the log each hour', async () => {
      log.warn.mockClear();
      for (const hours of [0, 1, 2]) await hourly(hours);
      expect([zernio.calls, log.warn.mock.calls.length]).toEqual([0, 0]);
    });
    it.each([
      ['the same login', LOGIN],
      ['a new login', OTHER_LOGIN],
    ])('gets the whole set when the person connects again with %s', async (_name, login) => {
      zernio.logins.add(login);
      h.accounts = [on(login)];
      await order();
      expect((await status())!.problem ?? '').not.toMatch(OF_ANOTHER);
      await isWhole(login);
    });
  });
});

describe('two tries at the same time', () => {
  it('of one order that the queue brings two times', async () => {
    const both = await Promise.all([order(), order()]);
    expect([...both].sort()).toEqual(['done', 'held']);
    await isWhole();
  });

  it('of the queue and the hourly check', async () => {
    await Promise.all([order(), hourly(0)]);
    await isWhole();
  });

  it('of the same alert, by a try that lost its hold and the next one: one asks Zernio', async () => {
    const definition = madisonRules(config)[0]!;
    const make = () =>
      createOwnRule({
        config,
        db,
        api: api as unknown as ZernioApi,
        rule: newRule({ check: checkOf(definition), body: definition.body }),
        known: {},
        isElsewhere,
      });
    const ends = await Promise.allSettled([make(), make(), make()]);
    expect(zernio.creates).toBe(1);
    expect(ends.filter((end) => end.status === 'fulfilled').length).toBeGreaterThan(0);
    for (const end of ends) if (end.status === 'fulfilled') expect(end.value).toBe('z-1');
    // Also one that began before the others ended.
    expect(await make()).toBe('z-1');
    expect(zernio.creates).toBe(1);
  });
});

it('says whether an alert can be of another workspace, on this ad account and of that time only', async () => {
  const at = '2026-12-20T10:00:00.000Z';
  await db.insert(madisonOwnRules).values([
    { workspaceId: 'another', customerId, ruleChecks: { r1: 'x' } },
    { workspaceId: 'another', customerId: '999', ruleChecks: { r2: 'x' } },
    { workspaceId, customerId, ruleChecks: { r3: 'x' } },
  ]);
  const pendingFindings = {
    [`asked:${customerId}:x`]: JSON.stringify({ at, key: 'k', keyAt: at, login: LOGIN, body: {}, isOver: false }),
    // As a version before the keys wrote it.
    [`asked:${customerId}:y`]: at,
    'asked:999:z': at,
    behind: '1',
  };
  await db.insert(madisonState).values([
    { workspaceId: 'another', customerId: 'install:check-save', pendingFindings },
    { workspaceId, customerId: 'install:check-save', pendingFindings: { [`asked:${customerId}:mine`]: at } },
  ]);
  const can = (ruleId: string, check = 'other', createdAt = at) =>
    isAlertElsewhere(db, { workspaceId, customerId, ruleId, check, createdAt });
  expect([await can('r1'), await can('r2'), await can('r3'), await can('r')]).toEqual([true, false, false, false]);
  expect([await can('r', 'x'), await can('r', 'y'), await can('r', 'z'), await can('r', 'mine')]).toEqual([true, true, false, false]);
  expect([await can('r', 'x', '2026-12-20T10:06:00.000Z'), await can('r', 'x', '2026-12-20T10:08:00.000Z')]).toEqual([true, false]);
  expect(await can('r', 'x', '2026-12-20T09:57:00.000Z')).toBe(false);
});

it('sees the alert of another workspace also when that one stores the id and ends its note between the two reads', async () => {
  const at = new Date().toISOString();
  const pendingFindings = { [`asked:${customerId}:x`]: at };
  await db.insert(madisonState).values({ workspaceId: 'another', customerId: 'install:check-save', pendingFindings });
  let reads = 0;
  const endsBetween = async () => {
    if (++reads !== 1) return;
    await db.insert(madisonOwnRules).values({ workspaceId: 'another', customerId, ruleChecks: { r: 'x' } });
    await db.update(madisonState).set({ pendingFindings: {} });
  };
  // As the real login of all workspaces, and right after its first answer the other workspace goes on.
  const slow = <T extends object>(query: T): T =>
    new Proxy(query, {
      get(target, name) {
        const value = Reflect.get(target, name) as unknown;
        if (typeof value !== 'function') return value;
        if (name !== 'limit') return (...args: unknown[]) => slow(value.apply(target, args) as object);
        return async (...args: unknown[]) => {
          const rows: unknown = await value.apply(target, args);
          await endsBetween();
          return rows;
        };
      },
    });
  const alert = { workspaceId, customerId, ruleId: 'r', check: 'x', createdAt: at };
  expect(await isAlertElsewhere({ select: slow(db).select } as Pick<MadisonDb, 'select'>, alert)).toBe(true);
  expect(await isAlertElsewhere(db, alert)).toBe(true);
});

it('asks for a note of another workspace that cannot be read, and gets no error', async () => {
  const createdAt = new Date().toISOString();
  for (const [index, note] of ['', 'strange', '{', '{"at":"no"}', '{"v":2}'].entries())
    await db.insert(madisonState).values({
      workspaceId: `another-${index}`,
      customerId: 'install:check-save',
      pendingFindings: { [`asked:${customerId}:x`]: note },
    });
  expect(await isAlertElsewhere(db, { workspaceId, customerId, ruleId: 'r', check: 'x', createdAt })).toBe(false);
});

it('makes an alert whose note cannot be read, and makes no second one by hand when one that it cannot prove is there', async () => {
  vi.stubEnv('MADISON_MODE', '');
  const { check, body, name } = set[6]!;
  const rule = { kind: 'rule', check, name, body } as Parameters<typeof createOwnRule>[0]['rule'];
  const make = (known = {}) => createOwnRule({ config, db, api: api as unknown as ZernioApi, rule, known });
  const pendingFindings = { [`asked:${customerId}:${check}`]: '{"v":2}' };
  await db.insert(madisonState).values({ workspaceId, customerId: 'install:check-save', pendingFindings });
  await make();
  expect(await notes()).toEqual({});
  zernio.alerts = [];
  await db.delete(madisonOwnRules);
  await cut(1, 'after', make);
  // A person changed it since.
  zernio.alerts[0]!.body = { ...body, cooldownMinutes: 5 };
  await expect(make()).rejects.toThrow('no second one is made');
  expect(zernio.alerts).toHaveLength(1);
});

it('ends and replaces only the note that it read', async () => {
  const place = { workspaceId, customerId, check: 'x' };
  const one = { at: new Date(), key: 'one', keyAt: new Date(), login: LOGIN, body: { b: 1, a: [2, null] }, isOver: false };
  const old = { [`asked:${customerId}:x`]: '2026-12-20T10:00:00.000Z' };
  await db.insert(madisonState).values({ workspaceId, customerId: 'install:check-save', pendingFindings: old });
  const read = async () => (await readAskedRules(db, place)).get('x') ?? null;
  const first = await read();
  expect(first).toMatchObject({ login: null, body: null, key: '' });
  expect(await replaceAskedRule(db, place, { seen: null, next: one })).toBeNull();
  const second = await replaceAskedRule(db, place, { seen: first, next: one });
  expect(await read()).toEqual(second);
  expect(await replaceAskedRule(db, place, { seen: first, next: one })).toBeNull();
  await endAskedRule(db, place, first!);
  expect(await read()).toEqual(second);
  await endAskedRule(db, place, second!);
  expect(await read()).toBeNull();
  expect(await replaceAskedRule(db, place, { seen: second, next: one })).toBeNull();
  expect(await replaceAskedRule(db, place, { seen: null, next: one })).toMatchObject({ key: 'one' });
});
