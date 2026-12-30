import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The hourly rules that were left out, with the real statements on the real migrations and a Zernio that keeps what it gets.

const h = vi.hoisted(() => ({
  api: null as unknown,
  readOnly: null as string | null,
  /** The settings as they are stored now, and the login that is stored now. */
  accounts: [] as object[],
  login: 'first',
  /** The workspace of the run: set when the tests start. */
  context: undefined as object | undefined,
}));
vi.mock('@madison/core/madison/user-rules/zernio-rules-api', async (original) => ({
  ...(await original<object>()),
  ownRulesApis: () => ({ api: h.api, v2: { get: async () => ({ platform: 'metaads' }) } }),
  whyReadOnly: async () => h.readOnly,
}));

vi.mock('@madison/core/madison/workspace-settings-write', async (original) => ({
  ...(await original<object>()),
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
vi.mock('@madison/core/madison/workspace-context', async (original) => ({
  ...(await original<object>()),
  workspaceContext: () => h.context,
}));
vi.mock('@madison/core/madison/zernio-login/known-workspace', async (original) => ({
  ...(await original<object>()),
  readZernioSource: async () => ({ zernioWorkspaceId: 'z', since: h.login }),
}));

import { madisonOwnRules } from '@madison/core/db/schema/madison-own-rules';
import { madisonRulesSetup } from '@madison/core/db/schema/madison-rules-setup';
import { madisonState } from '@madison/core/db/schema/madison-state';
import { madisonSweeps } from '@madison/core/db/schema/madison-sweeps';
import { madisonAccounts } from '@madison/core/madison/config';
import { claimRulesSetup, tryLeftOutRulesAgain } from '@madison/core/madison/repositories/rules-setup.repository';
import { checkOf, madisonRules, readsHourlyWindow } from '@madison/core/madison/rules/definitions';
import { describeChecks } from '@madison/core/madison/feed/describe-checks';
import { addLeftOutRules, checksToAdd, withReasonsOfNow } from '@madison/core/madison/setup/left-out-rules';
import { readOwnRuleIds } from '@madison/core/madison/services/read-own-rules';
import { markOf } from '@madison/core/madison/rules/plan-rule-sync';
import type { MadisonDb, SweepRow } from '@madison/core/madison/types';
import { ZernioApiError } from '@madison/core/zernio-api/client';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const google = madisonAccounts().find(({ platform }) => platform === 'google')!;
const meta = madisonAccounts().find(({ platform }) => platform === 'meta')!;
const START = Date.parse('2026-12-21T10:00:00Z');
const at = (hours: number) => new Date(START + hours * 3_600_000);
const log = { info: vi.fn(), warn: vi.fn() };

interface Rule {
  id: string;
  name: string;
}
const zernio = {
  rules: [] as Rule[],
  calls: [] as string[],
  hourly: true,
  /** The time at Zernio. */
  now: '',
  /** What the next creates do before the rule is made. */
  refuse: [] as (Error | null)[],
};
const api = {
  async get(path: string) {
    zernio.calls.push(`GET ${path}`);
    if (path.endsWith('/hourly-windows')) return { hourlyWindows: zernio.hourly };
    if (path.endsWith('/automations')) return { automations: [], nextCursor: null };
    return { rules: path.endsWith('/rules') ? zernio.rules : [] };
  },
  async post(path: string, body: { name: string }) {
    zernio.calls.push(`POST ${path}`);
    const refusal = zernio.refuse.shift();
    if (refusal) throw refusal;
    const rule = { ...body, id: `new-${zernio.rules.length}`, enabled: true, createdAt: zernio.now };
    zernio.rules.push(rule);
    return rule;
  },
  async request({ method, path }: { method: string; path: string }) {
    zernio.calls.push(`${method} ${path}`);
  },
};
const NONE = { comes: new Set(), waits: new Set() };
const creates = () => zernio.calls.filter((call) => call.startsWith('POST')).length;

const wanted = (config: typeof google) =>
  madisonRules(config).filter(({ checkKey, body }) => ['spend-pace', 'zero-delivery'].includes(checkKey) && readsHourlyWindow(body));

/** An ad account whose rules were made when Zernio kept no hourly numbers for it. */
async function finished(config: typeof google, { made = 5, ids = {} }: { made?: number; ids?: Record<string, string> } = {}) {
  const daily = madisonRules(config).filter(({ body }) => !readsHourlyWindow(body));
  zernio.rules = daily.map(({ body }, index) => ({ ...body, id: `old-${index}`, createdAt: at(-90).toISOString() }));
  const ruleChecks = { ...Object.fromEntries(daily.map((rule, index) => [`old-${index}`, checkOf(rule)])), ...ids };
  const { workspaceId, customerId, platform } = config;
  await db.insert(madisonOwnRules).values({ workspaceId, customerId, ruleChecks });
  await db.insert(madisonRulesSetup).values({ workspaceId, customerId, platform, state: 'ready', made, updatedAt: at(-90) });
}
const run = (hours = 0, config = google) => {
  zernio.now = at(hours).toISOString();
  return addLeftOutRules({ db, config, log, clock: () => at(hours), isElsewhere: async () => false });
};
const rowOf = async (config = google) =>
  (await db.select().from(madisonRulesSetup).where(eq(madisonRulesSetup.customerId, config.customerId)))[0]!;
const idsOf = async (config = google) =>
  (await db.select().from(madisonOwnRules).where(eq(madisonOwnRules.customerId, config.customerId)))[0]!.ruleChecks;
const saidNotAvailable = (config = google) =>
  db.insert(madisonSweeps).values({
    workspaceId: config.workspaceId,
    customerId: config.customerId,
    kind: 'hourly',
    trigger: 'cron',
    status: 'ok',
    startedAt: at(-3),
    summary: { checks: {}, sources: {}, skipReasons: { 'zero-delivery': 'not-available' } } as never,
  });
const http = (status: number) => new ZernioApiError(`Zernio ${status}`, 'http', { status });

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);
beforeEach(async () => {
  for (const table of ['madison_own_rules', 'madison_rules_setup', 'madison_sweeps', 'madison_state'])
    await pg.execute(sql.raw(`delete from ${table}`));
  Object.assign(zernio, { rules: [], calls: [], hourly: true, refuse: [] });
  h.api = api;
  h.readOnly = null;
  h.login = 'first';
  h.context = { zernioSource: { zernioWorkspaceId: 'z', since: 'first' } };
  h.accounts = [google, meta];
  log.info.mockReset();
  log.warn.mockReset();
  vi.stubEnv('MADISON_MODE', 'cloud');
});
afterEach(() => vi.unstubAllEnvs());

describe('the hourly rules that were left out', () => {
  it.each([google, meta])('are made once on $platform, and nothing that is there changes', async (config) => {
    await finished(config);
    const before = structuredClone(zernio.rules);
    expect([...(await checksToAdd(db, config)).comes].sort()).toEqual(wanted(config).map(checkOf).sort());
    await run(0, config);
    const names = wanted(config).map(({ body }) => body.name);
    expect(names).toHaveLength(config.platform === 'google' ? 4 : 3);
    expect(zernio.rules.slice(0, before.length)).toEqual(before);
    expect(zernio.rules.slice(before.length).map(({ name }) => name)).toEqual(names);
    expect(zernio.calls.filter((call) => !/^(GET|POST \/api\/v1\/ads\/rules$)/.test(call))).toEqual([]);
    expect(Object.values(await idsOf(config))).toEqual(expect.arrayContaining(wanted(config).map(checkOf)));
    expect(await rowOf(config)).toMatchObject({ state: 'ready', failures: 0, nextTryAt: null, lockedUntil: null, problem: null });
    // Nothing is missing now: no call to Zernio.
    zernio.calls = [];
    await run(1, config);
    expect(zernio.calls).toEqual([]);
    expect(await checksToAdd(db, config)).toEqual(NONE);
  });

  it('do not come back when a person deleted one: its id says that it was made', async () => {
    await finished(google, { ids: { gone: 'zero-delivery' } });
    await run();
    expect(creates()).toBe(3);
    expect(zernio.rules.map(({ name }) => name).join()).not.toContain(
      wanted(google).find(({ checkKey }) => checkKey === 'zero-delivery')!.body.name,
    );
  });

  it('are not made for rules that Madison took by their names, until a check said that Zernio had no hourly numbers', async () => {
    await finished(google, { made: 0 });
    await run();
    expect(zernio.calls).toEqual([]);
    await saidNotAvailable();
    await run(1);
    expect(creates()).toBe(4);
  });

  it('are made once by two runs at the same time', async () => {
    await finished(google);
    await Promise.all([run(), run(), run()]);
    expect(creates()).toBe(4);
  });

  it('are tried again after growing waits and one last wait, then no more, until a person gives the right again', async () => {
    await finished(google);
    const tries: number[] = [];
    for (let quarter = 0; quarter < 4 * 24 * 4; quarter += 1) {
      zernio.refuse = [http(500)];
      const before = creates();
      zernio.rules = zernio.rules.filter(({ id }) => id.startsWith('old-'));
      await run(quarter / 4);
      if (creates() > before) tries.push(quarter / 4);
    }
    // 5 minutes, half an hour, 2 hours, 6 hours, and a day, at the next quarter of an hour.
    expect(tries).toEqual([0, 0.25, 0.75, 2.75, 8.75, 32.75]);
    expect(await rowOf()).toMatchObject({ state: 'ready', failures: 6, problem: null, updatedAt: at(-90) });
    expect(log.warn.mock.lastCall![0]).toContain('no next try');
    expect(await checksToAdd(db, google)).toEqual(NONE);
    await tryLeftOutRulesAgain(db, { ...google, now: at(100) });
    zernio.refuse = [];
    await run(100);
    expect(zernio.rules.filter(({ id }) => id.startsWith('new-'))).toHaveLength(4);
  });

  it('wait with no failure when Zernio has no place, and the ones that it took stay', async () => {
    await finished(google);
    zernio.refuse = [null, http(400)];
    zernio.hourly = false;
    await run();
    expect(creates()).toBe(2);
    expect(await rowOf()).toMatchObject({ state: 'ready', failures: 0, nextTryAt: at(6), problem: null, updatedAt: at(-90) });
    expect(log.warn).not.toHaveBeenCalled();
    zernio.calls = [];
    await run(5);
    expect(zernio.calls).toEqual([]);
    zernio.hourly = true;
    await run(6);
    expect(creates()).toBe(3);
    expect(new Set(zernio.rules.map(({ name }) => name)).size).toBe(zernio.rules.length);
  });

  it('counts a refusal as a failure while Zernio has a place', async () => {
    await finished(google);
    zernio.refuse = [http(400)];
    await run();
    expect(await rowOf()).toMatchObject({ state: 'ready', failures: 1 });
  });

  it('make nothing with a login that may only read, and come after the right is given', async () => {
    await finished(google);
    h.readOnly = 'Madison may only read.';
    await run();
    expect(zernio.calls).toEqual([]);
    expect(await rowOf()).toMatchObject({ state: 'ready', failures: 0, nextTryAt: at(6), problem: 'Madison may only read.' });
    expect(await checksToAdd(db, google)).toEqual({ comes: new Set(), waits: new Set(wanted(google).map(checkOf)) });
    h.readOnly = null;
    await tryLeftOutRulesAgain(db, { ...google, now: at(1) });
    await run(1);
    expect(creates()).toBe(4);
  });

  it('are made beside a rule that a person gave the name of one of them, but for that one', async () => {
    await finished(google);
    zernio.rules.push({ ...wanted(google)[0]!.body, id: 'a-person', createdAt: at(-1).toISOString() } as Rule);
    await run();
    expect(creates()).toBe(3);
    expect(log.warn.mock.lastCall![0]).toContain('a-person');
    expect(await idsOf()).not.toHaveProperty('a-person');
  });

  it('are found again when Zernio made one and gave no answer, and the others are made', async () => {
    await finished(google);
    const [first] = wanted(google);
    zernio.refuse = [new ZernioApiError('no answer', 'timeout')];
    await run();
    expect(await rowOf()).toMatchObject({ state: 'ready', failures: 1 });
    // Zernio's clock is a minute behind.
    zernio.rules.push({ ...first!.body, id: 'no-answer', createdAt: at(-1 / 60).toISOString() } as Rule);
    await run(1);
    expect(creates()).toBe(1 + 3);
    expect(await idsOf()).toMatchObject({ 'no-answer': checkOf(first!) });
    expect(zernio.calls.filter((call) => call.startsWith('PATCH'))).toEqual([]);
    expect(await rowOf()).toMatchObject({ state: 'ready', failures: 0 });
  });

  it.each([
    ['was there before the first try', null, -1],
    ['was there before a try that Zernio did not answer for another rule', new ZernioApiError('no answer', 'timeout'), -1],
  ])('do not take an equal rule that %s, however often Madison tries', async (_name, answer, hours) => {
    await finished(google);
    zernio.rules.push({ ...wanted(google)[0]!.body, id: 'a-person', createdAt: at(hours).toISOString() } as Rule);
    if (answer) zernio.refuse = [answer];
    for (const hour of [0, 1, 3]) await run(hour);
    expect(await idsOf()).not.toHaveProperty('a-person');
    expect(zernio.calls.filter((call) => call.startsWith('PATCH'))).toEqual([]);
    expect(creates()).toBe(answer ? 4 : 3);
  });

  it('do not take an equal rule that came after a clear refusal, or long after a try with no answer', async () => {
    for (const answer of [http(400), new ZernioApiError('no answer', 'timeout')]) {
      await finished(google);
      zernio.refuse = [answer];
      await run();
      const createdAt = at(answer.reason === 'http' ? 0 : 0.5).toISOString();
      zernio.rules.push({ ...wanted(google)[0]!.body, id: 'a-person', createdAt } as Rule);
      await run(1);
      expect(await idsOf()).not.toHaveProperty('a-person');
      await db.delete(madisonOwnRules);
      await db.delete(madisonRulesSetup);
    }
  });

  it('are found again also when a person gave the right again in between', async () => {
    await finished(google);
    const [first] = wanted(google);
    zernio.refuse = [new ZernioApiError('no answer', 'timeout')];
    await run();
    zernio.rules.push({ ...first!.body, id: 'no-answer', createdAt: at(0).toISOString() } as Rule);
    await tryLeftOutRulesAgain(db, { ...google, now: at(1) });
    await run(1);
    expect(await idsOf()).toMatchObject({ 'no-answer': checkOf(first!) });
    expect(await rowOf()).toMatchObject({ state: 'ready', failures: 0 });
  });

  it('are made from the settings of now, and not on an ad account that is gone', async () => {
    await finished(google);
    h.accounts = [meta];
    await run();
    expect(zernio.calls).toEqual([]);
    expect(await rowOf()).toMatchObject({ state: 'ready', failures: 0, lockedUntil: null });
    const now = { ...google, socialAccountId: 'another-connection' };
    h.accounts = [now];
    zernio.refuse = [null, null, http(400)];
    await run(1);
    await run(2);
    expect(creates()).toBe(5);
    expect(JSON.stringify(zernio.rules.slice(-4))).toContain('another-connection');
    // What each was made from is noted, also in the run that failed: later settings still move it.
    const [state] = await db.select().from(madisonState).where(eq(madisonState.workspaceId, google.workspaceId));
    for (const { id, name } of zernio.rules.slice(-4)) {
      const { body } = wanted(now).find((rule) => rule.body.name === name)!;
      expect(state!.pendingFindings).toMatchObject({ [`rule:${id}`]: markOf(body) });
    }
  });

  it('do not wait for hours when a person gave the right while the check ran', async () => {
    await finished(google);
    h.readOnly = 'The login may only read.';
    h.login = 'second';
    await run();
    expect(await rowOf()).toMatchObject({ failures: 0, nextTryAt: null, problem: null, lockedUntil: null });
    h.readOnly = null;
    await run(1);
    expect(creates()).toBe(4);
  });

  it('come also when the new login ended the one of the run, on its last try', async () => {
    await finished(google);
    await db.update(madisonRulesSetup).set({ failures: 5 });
    h.login = 'second';
    zernio.refuse = [http(401)];
    await run();
    expect(await rowOf()).toMatchObject({ failures: 1, nextTryAt: null, lockedUntil: null });
    await run(1);
    expect(zernio.rules.filter(({ id }) => id.startsWith('new-'))).toHaveLength(4);
  });

  it('do not take a rule of that name as Madison’s when it differs', async () => {
    await finished(google);
    zernio.refuse = [http(500)];
    await run();
    zernio.rules.push({ ...wanted(google)[0]!.body, cooldownMinutes: 90, id: 'a-person', createdAt: at(0).toISOString() } as Rule);
    await run(1);
    expect(await idsOf()).not.toHaveProperty('a-person');
  });

  it('wait while another run holds the ad account', async () => {
    await finished(google);
    await claimRulesSetup(db, { ...google, trigger: 'choice', now: at(0), holdMs: 60_000 });
    await run();
    expect(zernio.calls).toEqual([]);
  });

  it('are never added by a self-hosted Madison', async () => {
    vi.stubEnv('MADISON_MODE', '');
    await finished(google);
    await run();
    expect(zernio.calls).toEqual([]);
    expect(await checksToAdd(db, google)).toEqual(NONE);
  });

  it('are made once by two Madisons on one ad account, and the second one changes and deletes nothing', async () => {
    await finished(google);
    const second = { ...google, workspaceId: 'the-second' };
    const before = structuredClone(zernio.rules);
    // Its first look takes the rules by their names: the check of the ad account reads the same alerts.
    await readOwnRuleIds({ db, config: second, client: api as never, logger: log });
    const { workspaceId, customerId, platform } = second;
    const taken = async () => (await db.select().from(madisonOwnRules).where(eq(madisonOwnRules.workspaceId, workspaceId)))[0]!.ruleChecks;
    expect(Object.keys(await taken()).sort()).toEqual(before.map(({ id }) => id).sort());
    await db.insert(madisonRulesSetup).values({ workspaceId, customerId, platform, state: 'ready', made: 0, updatedAt: at(-1) });
    await saidNotAvailable(second);
    h.accounts = [google];
    await run();
    h.accounts = [second];
    await run(1, second);
    expect(creates()).toBe(4);
    expect(zernio.rules.slice(0, before.length)).toEqual(before);
    expect(zernio.calls.filter((call) => /^(PATCH|DELETE)/.test(call))).toEqual([]);
    expect(Object.keys(await taken())).toHaveLength(before.length);
  });
});

describe('a page that shows an hourly check of an ad account whose hourly rules come', () => {
  /** The words of now for each reason that the check stored. */
  const shown = async (skipReasons: Record<string, string>) => {
    const sweep = { kind: 'hourly', status: 'ok', summary: { checks: {}, counts: {}, sources: {}, skipReasons } } as unknown as SweepRow;
    return (await withReasonsOfNow(db, google, sweep)).summary!.skipReasons;
  };
  const COMES = { 'spend-pace': 'rule-comes', 'zero-delivery': 'rule-comes', 'cpc-blowout': 'not-made' };
  const WAITS = { 'spend-pace': 'rule-waits', 'zero-delivery': 'rule-waits', 'cpc-blowout': 'not-made' };

  it('says at once that they wait for the right, and at once that they come when a person gave it', async () => {
    await finished(google);
    expect(await shown(COMES)).toEqual(COMES);
    h.readOnly = 'Madison may only read.';
    await run();
    expect(await shown(COMES)).toEqual(WAITS);
    await tryLeftOutRulesAgain(db, { ...google, now: at(1) });
    expect(await shown(WAITS)).toEqual(COMES);
  });

  it('says that they come when they were made since the check: their first run did not come yet', async () => {
    await finished(google);
    await run();
    expect(await shown(WAITS)).toEqual(COMES);
  });

  it('never changes what a check said of a rule that is gone or turned off, or of a missing place at Zernio', async () => {
    await finished(google, { ids: { gone: 'zero-delivery' } });
    const said = { 'spend-pace': 'not-available', 'zero-delivery': 'rule-missing', 'cpc-blowout': 'not-made' };
    expect(await shown(said)).toEqual(said);
  });

  it('never says that an alert comes when a person deleted one of its rules, also while the others still come', async () => {
    await finished(google);
    const pace = madisonRules(google).filter(({ checkKey }) => checkKey === 'spend-pace');
    const made = Object.values(await idsOf());
    const { comes } = await checksToAdd(db, google);
    // One is made and gone at Zernio, and Madison adds the others.
    expect(pace.filter((rule) => made.includes(checkOf(rule)))).toHaveLength(1);
    expect(pace.filter((rule) => comes.has(checkOf(rule))).length).toBe(pace.length - 1);
    for (const others of [{ 'zero-delivery': 'rule-comes' }, { 'zero-delivery': 'rule-waits' }])
      expect(await shown({ 'spend-pace': 'rule-missing', ...others })).toMatchObject({ 'spend-pace': 'rule-missing' });
  });

  it('says that they come once a person repaired the right, after a check that found the last try used up', async () => {
    await finished(google);
    const said = { 'spend-pace': 'rule-missing', 'cpc-blowout': 'not-made' };
    await db.update(madisonRulesSetup).set({ failures: 99 });
    expect(await shown(said)).toEqual(said);
    await tryLeftOutRulesAgain(db, { ...google, now: at(1) });
    expect(await shown(said)).toEqual({ 'spend-pace': 'rule-comes', 'cpc-blowout': 'not-made' });
  });
});

describe('a page that shows an hourly check from before Madison added these rules by itself', () => {
  const HOURLY = ['spend-pace', 'zero-delivery', 'cpc-blowout'];
  /** What that check stored when Zernio began to keep the hourly numbers. */
  const before = (config: typeof google) =>
    ({
      ...config,
      kind: 'hourly',
      status: 'ok',
      startedAt: at(-1),
      finishedAt: at(-1),
      summary: {
        checks: { 'status-flip': 'ran', 'user-rule': 'ran', ...Object.fromEntries(HOURLY.map((key) => [key, 'skipped'])) },
        counts: {},
        sources: {},
        skipReasons: Object.fromEntries(HOURLY.map((key) => [key, 'rule-missing'])),
      },
    }) as unknown as SweepRow;
  const shown = async (config: typeof google) => {
    const hourly = await withReasonsOfNow(db, config, before(config));
    const checks = describeChecks({ latestFinished: { hourly }, config }).filter(({ key }) => HOURLY.includes(key));
    return Object.fromEntries(checks.map(({ key, state, reason }) => [key, [state, reason]]));
  };
  const COMES = ['not-run', 'Madison adds this alert by itself.'];
  const NOT_MADE = ['not-used', 'Madison does not make this alert now.'];
  const MISSING = ['not-set-up', 'Not set up: what it needs in Zernio is missing or turned off.'];

  it.each([google, meta])('says at once on $platform that the alerts come, and never that a person must set them up', async (config) => {
    await finished(config);
    expect(await shown(config)).toEqual({ 'spend-pace': COMES, 'zero-delivery': COMES, 'cpc-blowout': NOT_MADE });
  });

  it('says it also where Madison took the rules by their names, or an older version did not count them', async () => {
    await finished(google, { made: 0 });
    await saidNotAvailable();
    expect((await shown(google))['zero-delivery']).toEqual(COMES);
  });

  it('says that they wait while Madison may only read, and that they come when the right is given', async () => {
    await finished(google);
    h.readOnly = 'Madison may only read.';
    await run();
    const waits = ['not-run', 'Madison can only view your ads. The owner can allow changes in Settings, then Madison adds this alert.'];
    expect(await shown(google)).toEqual({ 'spend-pace': waits, 'zero-delivery': waits, 'cpc-blowout': NOT_MADE });
    await tryLeftOutRulesAgain(db, { ...google, now: at(1) });
    expect((await shown(google))['zero-delivery']).toEqual(COMES);
  });

  it('still says that an alert is not set up when a person deleted it, when every try failed, and on a self-hosted Madison', async () => {
    await finished(google, { ids: { gone: 'zero-delivery', spike: 'cpc-blowout' } });
    expect(await shown(google)).toEqual({ 'spend-pace': COMES, 'zero-delivery': MISSING, 'cpc-blowout': MISSING });
    await db.update(madisonRulesSetup).set({ failures: 6 });
    expect((await shown(google))['spend-pace']).toEqual(MISSING);
    await db.update(madisonRulesSetup).set({ failures: 0 });
    vi.stubEnv('MADISON_MODE', '');
    expect((await shown(google))['spend-pace']).toEqual(MISSING);
  });
});
