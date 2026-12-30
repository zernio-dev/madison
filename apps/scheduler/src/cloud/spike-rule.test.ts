import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { ZodType } from 'zod';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The rule that Madison makes no more, with the real statements on the real migrations and a Zernio that keeps what it gets.

const h = vi.hoisted(() => ({ api: null as unknown, readOnly: null as string | null }));
vi.mock('@madison/core/madison/user-rules/zernio-rules-api', async (original) => ({
  ...(await original<object>()),
  ownRulesApis: () => ({ api: h.api, v2: { get: async () => ({ platform: 'metaads' }) } }),
  whyReadOnly: async () => h.readOnly,
}));

import { madisonOwnRules } from '@madison/core/db/schema/madison-own-rules';
import { madisonRulesSetup } from '@madison/core/db/schema/madison-rules-setup';
import { madisonAccounts } from '@madison/core/madison/config';
import { anotherWorkspaceHasRule, findOwnRuleIds } from '@madison/core/madison/repositories/own-rules.repository';
import { claimCheckSave, endCheckSave, readCheckSave } from '@madison/core/madison/repositories/check-save.repository';
import { checkOf, madisonRules } from '@madison/core/madison/rules/definitions';
import { readRemovedRules } from '@madison/core/madison/repositories/removed-rules.repository';
import { readOwnRuleIds } from '@madison/core/madison/services/read-own-rules';
import { markOf } from '@madison/core/madison/rules/plan-rule-sync';
import { noteOwnAlerts } from '@madison/core/madison/services/update-own-alerts';
import { lateRulesMode, settleLateRules } from '@madison/core/madison/setup/spike-rule';
import type { MadisonDb } from '@madison/core/madison/types';
import { ZernioApiError } from '@madison/core/zernio-api/client';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const google = madisonAccounts().find(({ platform }) => platform === 'google')!;
const meta = madisonAccounts().find(({ platform }) => platform === 'meta')!;
const log = { info: vi.fn(), warn: vi.fn() };
const LATE = '2026-12-23T18:05:00.000Z';
const EARLY = '2026-12-20T09:00:00.000Z';

type Body = ReturnType<typeof madisonRules>[number]['body'];
type Rule = Omit<Body, 'enabled'> & { id: string; createdAt: string; enabled: boolean };
/** `refuse`: how a delete ends. `lost`: the delete or the create works, and no answer comes. `onRead`: what happens before a rule is read alone. */
const zernio = {
  rules: [] as Rule[],
  calls: [] as string[],
  refuse: null as Error | null,
  lost: false,
  onRead: null as (() => void) | null,
  made: 0,
};
const notThere = () => new ZernioApiError('Zernio 404', 'http', { status: 404 });
const noAnswer = () => new ZernioApiError('no answer', 'timeout', {});
/** All that Zernio says of one rule. */
const wholeOf = ({ schedule, ...rule }: Rule) =>
  structuredClone({
    platform: 'googleads',
    campaignIds: null,
    filters: [],
    groups: null,
    lastRunAt: null,
    nextRunAt: null,
    updatedAt: rule.createdAt,
    ...rule,
    schedule: { everyMinutes: null, times: null, startsAt: null, endsAt: null, quietHours: null, ...schedule },
  });
const answered = <T>(answer: T): T => {
  if (zernio.lost) throw noAnswer();
  return answer;
};
const api = {
  async get(path: string) {
    zernio.calls.push(`GET ${path}`);
    if (path.endsWith('/automations')) return { automations: [], nextCursor: null };
    if (path.endsWith('/rules')) return { rules: structuredClone(zernio.rules) };
    zernio.onRead?.();
    const rule = zernio.rules.find(({ id }) => path.endsWith(`/${id}`));
    if (!rule) throw notThere();
    return { rule: wholeOf(rule) };
  },
  async post(path: string, body: Body, schema: ZodType) {
    zernio.calls.push(`POST ${path}`);
    const rule = { ...body, id: `new-${++zernio.made}`, createdAt: LATE };
    zernio.rules.push(rule);
    return schema.parse(answered({ rule }));
  },
  async request({ method, path }: { method: string; path: string }) {
    zernio.calls.push(`${method} ${path}`);
    if (zernio.refuse && !(zernio.refuse instanceof ZernioApiError && zernio.refuse.details.status === 404)) throw zernio.refuse;
    zernio.rules = zernio.rules.filter(({ id }) => !path.endsWith(`/${id}`));
    if (zernio.refuse) throw zernio.refuse;
    return answered({ success: true });
  },
};
const writes = () => zernio.calls.filter((call) => !call.startsWith('GET'));
const ids = () => zernio.rules.map(({ id }) => id);

/** An ad account with every rule of Madison. */
async function withRules({ config = google, createdAt = LATE, made = 8 as number | null, since = '2026-12-23T18:04:00Z' } = {}) {
  zernio.rules = madisonRules(config).map(({ body, ...rule }) => ({ ...body, id: checkOf(rule), createdAt }));
  const { workspaceId, customerId, platform } = config;
  const ruleChecks = Object.fromEntries(ids().map((id) => [id, id]));
  await db.insert(madisonOwnRules).values({ workspaceId, customerId, ruleChecks, createdAt: new Date(since) });
  await db.insert(madisonRulesSetup).values({ workspaceId, customerId, platform, state: 'ready', made });
  await noteOwnAlerts(db, config);
}
const spike = () => zernio.rules.find(({ id }) => id === 'cpc-blowout')!;
const hasOther = vi.fn(async (_checks: readonly string[]) => false);
const isElsewhere = vi.fn(async () => false);
const run = (config = google, mode = 'take') =>
  settleLateRules({ db, config, log, hasOther, isElsewhere, setting: `${mode}:${config.customerId}` });
const removed = async () => [...(await readRemovedRules(db, google.workspaceId))].map(([id, { state }]) => [id, state]);

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  for (const table of ['madison_own_rules', 'madison_rules_setup', 'madison_state']) await pg.execute(sql.raw(`delete from ${table}`));
  Object.assign(zernio, { rules: [], calls: [], refuse: null, lost: false, onRead: null, made: 0 });
  log.info.mockClear();
  log.warn.mockClear();
  h.api = api;
  h.readOnly = null;
});

describe('a click price rule that Madison made late', () => {
  it.each([google, meta])('goes away on $platform, once, and no other rule does', async (config) => {
    await withRules({ config });
    const others = ids().filter((id) => id !== 'cpc-blowout');
    await run(config);
    expect(ids()).toEqual(others);
    expect(writes()).toEqual(['DELETE /api/v1/ads/rules/cpc-blowout']);
    zernio.calls = [];
    await run(config);
    expect(zernio.calls).toEqual([]);
  });

  /** Madison saves its own rule with other money limits, as the daily check does. */
  const savedByMadison = async (marks = 1) => {
    const old = markOf(spike());
    Object.assign(spike(), { cooldownMinutes: 30, updatedAt: '2026-12-24T06:25:00.000Z' });
    const until = await claimCheckSave(db, { workspaceId: google.workspaceId, now: new Date(), holdMs: 60_000 });
    const written = { 'cpc-blowout': [markOf(spike()), old].slice(0, marks) };
    await endCheckSave(db, { workspaceId: google.workspaceId, until: until!, written, keepsBehind: true });
  };

  it('goes away when Madison itself saved it later with other limits, and the line says when it was saved', async () => {
    await withRules();
    await savedByMadison();
    await run();
    expect(ids()).not.toContain('cpc-blowout');
    expect(log.info).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('is deleted'),
      expect.objectContaining({ savedAt: '2026-12-24T06:25:00.000Z' }),
    );
  });

  it('goes away when somebody saved it again without a change', async () => {
    await withRules();
    Object.assign(spike(), { updatedAt: '2026-12-23T18:20:00.000Z' });
    await run();
    expect(ids()).not.toContain('cpc-blowout');
  });

  it.each([
    ['Madison did not note what it wrote', () => pg.execute(sql`delete from madison_state`)],
    ['a save of Madison had no clear end', () => savedByMadison(2)],
  ])('stays when %s, and says so each hour', async (_what, unclear) => {
    await withRules();
    await unclear();
    for (const _hour of [1, 2]) {
      log.info.mockClear();
      await run();
      expect(log.info).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining('is not taken'),
        expect.objectContaining({ why: 'no record' }),
      );
    }
    expect([ids().includes('cpc-blowout'), writes()]).toEqual([true, []]);
    await run(google, 'count');
    expect(log.info).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ count: 0, notTaken: 1, changed: 0, stillOpen: 1 }),
    );
  });

  it.each([
    ['has a part that Madison does not know', 'unknown part', () => void Object.assign(spike(), { budgetGuard: true })],
    ['is from just before the ad account was known', 'two clocks', () => void (spike().createdAt = '2026-12-23T18:02:30.000Z')],
  ])('stays when it %s, and is looked at again each hour', async (_what, why, change) => {
    await withRules();
    const before = structuredClone(spike());
    change();
    for (const _hour of [1, 2]) {
      await run();
      expect(log.info).toHaveBeenLastCalledWith(expect.stringContaining('is not taken'), expect.objectContaining({ why }));
    }
    expect(writes()).toEqual([]);
    // The doubt ends: it goes.
    zernio.rules = zernio.rules.map((rule) => (rule.id === 'cpc-blowout' ? before : rule));
    await run();
    expect(ids()).not.toContain('cpc-blowout');
  });

  it('stays when a person put an older version of Madison back', async () => {
    await withRules();
    const old = structuredClone(spike());
    await savedByMadison();
    Object.assign(spike(), old);
    await run();
    expect(ids()).toContain('cpc-blowout');
  });

  it.each([
    ['a person changed', () => void (spike().cooldownMinutes = 60)],
    ['a person gave another name', () => void (spike().name = 'Expensive clicks')],
    ['a person gave quiet hours', () => void Object.assign(spike().schedule, { quietHours: { from: '22:00', to: '07:00' } })],
    ['is of another ad account', () => void (spike().adAccountId = '999')],
    ['a person turned off', () => void (spike().enabled = false)],
    ['is from before', () => void (spike().createdAt = EARLY)],
  ])('stays when it %s, and nobody asks again', async (_what, change) => {
    await withRules();
    change();
    const all = ids();
    await run();
    expect(ids()).toEqual(all);
    zernio.calls = [];
    await run();
    expect(zernio.calls).toEqual([]);
  });

  it('stays when a person made it: Madison does not know its id', async () => {
    await withRules();
    zernio.rules.push({ ...spike(), id: 'a-person' });
    await run();
    expect(ids()).toContain('a-person');
    expect(ids()).not.toContain('cpc-blowout');
  });

  it('stays when another Madison made it, whose rules this one took by their names', async () => {
    await withRules();
    const second = { ...google, workspaceId: 'the-second' };
    const { workspaceId, customerId, platform } = second;
    await readOwnRuleIds({ db, config: second, client: api as never, logger: log });
    await db.insert(madisonRulesSetup).values({ workspaceId, customerId, platform, state: 'ready', made: 0 });
    // As its set-up does: what it knows of the content is right, and only the time says that it did not make it.
    await noteOwnAlerts(db, second);
    await run(second);
    expect(ids()).toContain('cpc-blowout');
    expect(await removed()).toEqual([]);
    // The one that made it takes it away.
    await run();
    expect(ids()).not.toContain('cpc-blowout');
  });

  it('goes away also after the person chose the ad account again, which forgets how many rules were made', async () => {
    await withRules({ made: 0 });
    await run();
    expect(ids()).not.toContain('cpc-blowout');
  });

  it('waits for the next hour while Madison may only read, while a save of the settings runs, and after an error of Zernio', async () => {
    await withRules();
    h.readOnly = 'Madison may only read.';
    await run();
    h.readOnly = null;
    const until = await claimCheckSave(db, { workspaceId: google.workspaceId, now: new Date(), holdMs: 60_000 });
    await run();
    expect(zernio.calls).toEqual([]);
    expect(log.info.mock.calls.map(([, { why }]) => why)).toEqual(['Madison may only read', 'a save of the settings is under way']);
    await endCheckSave(db, { workspaceId: google.workspaceId, until: until!, written: null });
    zernio.refuse = new ZernioApiError('Zernio 500', 'http', { status: 500 });
    await expect(run()).rejects.toThrow('Zernio 500');
    expect(ids()).toContain('cpc-blowout');
    zernio.refuse = null;
    await run();
    expect(ids()).not.toContain('cpc-blowout');
    expect((await readCheckSave(db, google.workspaceId)).behind).toBe(false);
  });

  it('stays when another Madison made it, also after a try of this one that began and made none', async () => {
    await withRules();
    const second = { ...google, workspaceId: 'the-second' };
    const { workspaceId, customerId, platform } = second;
    await readOwnRuleIds({ db, config: second, client: api as never, logger: log });
    await db.insert(madisonRulesSetup).values({ workspaceId, customerId, platform, state: 'ready', made: 8 });
    // As its set-up does: what it knows of the content is right, and only the time says that it did not make it.
    await noteOwnAlerts(db, second);
    await run(second);
    expect([ids().includes('cpc-blowout'), writes()]).toEqual([true, []]);
  });

  it('leaves no record when Zernio refuses the delete, so a rule that a person deletes later is not called deleted by Madison', async () => {
    await withRules();
    zernio.refuse = new ZernioApiError('Zernio 429', 'rate-limited', { status: 429 });
    await expect(run()).rejects.toThrow('429');
    expect(await removed()).toEqual([]);
    // Also when Zernio answers nothing after that.
    zernio.onRead = () => {
      if (writes().length === 2) throw noAnswer();
    };
    await expect(run()).rejects.toThrow('429');
    zernio.onRead = null;
    expect(await removed()).toEqual([]);
    zernio.rules = zernio.rules.filter(({ id }) => id !== 'cpc-blowout');
    await run();
    await run(google, 'put-back');
    expect([await removed(), writes().filter((call) => call.startsWith('POST'))]).toEqual([[], []]);
  });

  it('stays when a save of the settings takes over before the delete', async () => {
    await withRules();
    let reads = 0;
    zernio.onRead = () => void reads++;
    let hours = 0;
    // The hold of the first claim is over at the next look at the clock, and a save takes the row.
    const clock = () => new Date(Date.now() - (hours++ === 0 ? 3_600_000 : 0));
    let taken = false;
    const between = new Proxy(pg, {
      get(target, name) {
        if (name === 'select' && reads > 0 && !taken) {
          taken = true;
          void claimCheckSave(db, { workspaceId: google.workspaceId, now: new Date(), holdMs: 60_000 });
        }
        const value = Reflect.get(target, name) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const setting = `take:${google.customerId}`;
    await expect(settleLateRules({ db: between as unknown as MadisonDb, config: google, log, hasOther, clock, setting })).rejects.toThrow(
      'came between',
    );
    expect([writes(), await removed()]).toEqual([[], []]);
  });

  it('is no rule of ours when somebody deleted it at the same time', async () => {
    await withRules();
    zernio.refuse = notThere();
    await run();
    expect(await removed()).toEqual([]);
    zernio.calls = [];
    await run();
    expect(zernio.calls).toEqual([]);
  });

  it('stays when a person changed it between the look and the delete', async () => {
    await withRules();
    let reads = 0;
    zernio.onRead = () => {
      if (++reads === 2) spike().cooldownMinutes = 60;
    };
    await run();
    expect(ids()).toContain('cpc-blowout');
    expect(writes()).toEqual([]);
    expect(await removed()).toEqual([]);
  });

  it('is deleted only after the whole rule is stored, and is called deleted only when it is gone', async () => {
    await withRules();
    const whole = structuredClone(spike());
    zernio.refuse = noAnswer();
    await expect(run()).rejects.toThrow('no answer');
    // Zernio still has it, so the next hour asks again.
    expect(await removed()).toEqual([['cpc-blowout', 'asked']]);
    zernio.refuse = null;
    zernio.lost = true;
    await run();
    expect(ids()).not.toContain('cpc-blowout');
    expect((await readRemovedRules(db, google.workspaceId)).get('cpc-blowout')).toMatchObject({
      state: 'deleted',
      customerId: google.customerId,
      rule: wholeOf(whole),
    });
  });

  it('is deleted, and not asked again, when only the next hour learns that the delete worked', async () => {
    await withRules();
    zernio.refuse = noAnswer();
    await expect(run()).rejects.toThrow('no answer');
    zernio.rules = zernio.rules.filter(({ id }) => id !== 'cpc-blowout');
    zernio.calls = [];
    await run();
    expect([await removed(), writes()]).toEqual([[['cpc-blowout', 'deleted']], []]);
  });

  it('says what Zernio said to the delete, also when it does not answer after it', async () => {
    await withRules();
    zernio.refuse = noAnswer();
    zernio.onRead = () => {
      if (writes().length > 0) throw new Error('a second error');
    };
    await expect(run()).rejects.toThrow('no answer');
    expect(await removed()).toEqual([['cpc-blowout', 'asked']]);
  });

  it('stays when it is stored nowhere: nothing is deleted without its record', async () => {
    await withRules();
    const { insert } = pg;
    const broken = Object.assign(Object.create(pg) as typeof pg, {
      insert: (table: Parameters<typeof insert>[0]) => {
        const into = insert.call(pg, table);
        const values = into.values.bind(into);
        return Object.assign(into, {
          values: (row: { customerId?: string }) => {
            if (row.customerId === 'install:removed-rules') throw new Error('no database');
            return values(row as never);
          },
        });
      },
    });
    const setting = `take:${google.customerId}`;
    await expect(settleLateRules({ db: broken as unknown as MadisonDb, config: google, log, hasOther, setting })).rejects.toThrow(
      'no database',
    );
    expect(writes()).toEqual([]);
  });

  it('stays when no set-up of Madison is on record and the rule is older than what Madison knows of the ad account', async () => {
    await withRules({ since: '2026-12-23T18:08:00Z' });
    await pg.execute(sql`delete from madison_rules_setup`);
    await run();
    expect(log.info).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ why: 'from before' }));
    zernio.calls = [];
    await run();
    expect([ids().includes('cpc-blowout'), zernio.calls]).toEqual([true, []]);
    await pg.execute(sql`delete from madison_own_rules`);
    await run();
    expect([ids().includes('cpc-blowout'), writes()]).toEqual([true, []]);
  });
});

describe('the setting of the late rules', () => {
  it('is nothing without a mode and an ad account, and `trial` takes one ad account by its id', () => {
    const modeOf = (setting: string | undefined) => lateRulesMode(setting, '123');
    for (const setting of [undefined, '', 'take', 'take:', 'all', ':all', 'remove:all', 'take:1234', 'trial:all', 'trial:123,9'])
      expect(modeOf(setting)).toBeNull();
    // A part that is wrong: also the part that is right does nothing.
    for (const setting of [
      'take:123:9',
      'take:all:count',
      'take:123,',
      'trial:123:9',
      'put-back:123 9',
      'take:123;9',
      'take:all,123',
      'take:123,all',
      'count:123, all',
    ])
      expect(modeOf(setting)).toBeNull();
    for (const setting of [
      'take:123',
      'take:all',
      'take:all ',
      'take: 9, 123',
      'take:9,alles,123',
      'count:all',
      'put-back:123',
      'trial:123',
    ])
      expect(modeOf(setting)).toBe(setting.split(':')[0]);
  });

  it('says that it does not understand it, and only then', async () => {
    const said = async (setting: string | undefined) => {
      log.warn.mockClear();
      await settleLateRules({ db, config: google, log, hasOther, setting });
      return log.warn.mock.calls.length;
    };
    for (const setting of ['take', 'take:', 'all', 'remove:all', 'Take:all', 'trial:all', 'trial:123,9', 'take:1:2'])
      expect(await said(setting)).toBe(1);
    for (const setting of [undefined, '', ' ', 'take:999', 'count:all', 'put-back: 9, 123', 'trial:999'])
      expect(await said(setting)).toBe(0);
  });

  it('asks Zernio nothing and changes nothing without it', async () => {
    await withRules();
    for (const setting of [undefined, 'take:999']) await settleLateRules({ db, config: google, log, hasOther, setting });
    expect(zernio.calls).toEqual([]);
  });

  it('only counts with `count`: what `take` takes after it, and nothing is written', async () => {
    await withRules();
    const rows = async () => (await pg.execute(sql`select * from madison_state`)).rows;
    const before = await rows();
    await run(google, 'count');
    expect(log.info.mock.calls).toEqual([
      [
        expect.any(String),
        {
          count: 1,
          notTaken: 0,
          changed: 0,
          stillOpen: 0,
          twoWorkspaces: false,
          mayDelete: true,
          platform: 'google',
          customerId: google.customerId,
        },
      ],
    ]);
    expect([writes(), await rows()]).toEqual([[], before]);
    spike().createdAt = EARLY;
    await run(google, 'count');
    expect(log.info).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ count: 0, notTaken: 1 }));
  });

  it('counts an ad account on which two workspaces have it, and `take:all` leaves that one out', async () => {
    await withRules();
    const { workspaceId, customerId } = google;
    const settle = (setting: string) =>
      settleLateRules({
        db,
        config: google,
        log,
        setting,
        hasOther: (checks) => anotherWorkspaceHasRule(db, { workspaceId, customerId, checks }),
      });
    const other = (id: string, ruleChecks: Record<string, string>) =>
      db.insert(madisonOwnRules).values({ workspaceId: id, customerId, ruleChecks });
    // Another workspace on the ad account with none of these rules, and one with such a rule on another ad account.
    await other('the-second', { x: 'cpc-drift' });
    await db.insert(madisonOwnRules).values({ workspaceId: 'the-third', customerId: '999', ruleChecks: { x: 'cpc-blowout' } });
    await settle('count:all');
    expect(log.info).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ count: 1, twoWorkspaces: false }));
    await other('the-fourth', { x: 'cpc-blowout' });
    await settle('count:all');
    expect(log.info).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ count: 1, twoWorkspaces: true }));
    await settle('take:all');
    expect([ids().includes('cpc-blowout'), writes()]).toEqual([true, []]);
    expect(log.info.mock.lastCall![0]).toContain('another workspace has them too');
    // It is not settled: its own id in the setting still takes it.
    await settle(`take:${customerId}`);
    expect(ids()).not.toContain('cpc-blowout');
  });

  it('takes nothing with `take:all` when nobody can say whether another workspace has it', async () => {
    await withRules();
    hasOther.mockRejectedValueOnce(new Error('no staff database'));
    await expect(settleLateRules({ db, config: google, log, hasOther, setting: 'take:all' })).rejects.toThrow('no staff database');
    expect([ids().includes('cpc-blowout'), writes()]).toEqual([true, []]);
  });
});

describe('a late rule that went away', () => {
  /** What Zernio says of a rule, without its id and the times of its life. */
  const judged = (rule: Rule) => ({ ...wholeOf(rule), id: null, createdAt: null, updatedAt: null });

  it('comes back as it was, once, and does not go away again', async () => {
    await withRules();
    const before = judged(structuredClone(spike()));
    await run(google, 'put-back');
    expect(zernio.calls).toEqual([]);
    await run();
    await run(google, 'put-back');
    const back = zernio.rules.find(({ name }) => name === before.name)!;
    expect(judged(back)).toEqual(before);
    expect((await findOwnRuleIds(db, google))![back.id]).toBe('cpc-blowout');
    expect(await removed()).toEqual([['cpc-blowout', 'back']]);
    const all = ids();
    await run(google, 'put-back');
    await run();
    expect(ids()).toEqual(all);
  });

  it('comes back once when Zernio gives no answer to the create', async () => {
    await withRules();
    await run();
    zernio.lost = true;
    await expect(run(google, 'put-back')).rejects.toThrow('did not confirm');
    zernio.lost = false;
    zernio.rules.at(-1)!.createdAt = new Date().toISOString();
    await run(google, 'put-back');
    const { name } = madisonRules(google).find((one) => checkOf(one) === 'cpc-blowout')!.body;
    const same = zernio.rules.filter((rule) => rule.name === name);
    expect(same).toHaveLength(1);
    expect((await findOwnRuleIds(db, google))![same[0]!.id]).toBe('cpc-blowout');
  });

  it('is known again when an older version asked for it, got no answer and left no note; one that differs, or can be of another workspace, stays', async () => {
    const isLeft = async () => {
      await withRules();
      await run();
      zernio.lost = true;
      await expect(run(google, 'put-back')).rejects.toThrow('did not confirm');
      zernio.lost = false;
      const values = { asked: `asked:${google.customerId}:cpc-blowout` };
      await pg.execute(sql`update madison_state set pending_findings = pending_findings - ${values.asked}::text`);
      return zernio.rules.at(-1)!;
    };
    const known = async () => (await findOwnRuleIds(db, google)) ?? {};
    const rule = await isLeft();
    vi.stubEnv('MADISON_MODE', 'cloud');
    const { cooldownMinutes } = rule;
    rule.cooldownMinutes = 5;
    await run(google, 'put-back');
    expect(await known()).not.toHaveProperty(rule.id);
    rule.cooldownMinutes = cooldownMinutes;
    isElsewhere.mockResolvedValueOnce(true);
    await run(google, 'put-back');
    expect(await known()).not.toHaveProperty(rule.id);
    await run(google, 'put-back');
    expect(await known()).toHaveProperty(rule.id, 'cpc-blowout');
    expect(zernio.rules.filter(({ name }) => name === rule.name)).toHaveLength(1);
  });

  it('comes back too when its delete had no clear answer, and only when it is gone', async () => {
    await withRules();
    const { name } = spike();
    zernio.refuse = noAnswer();
    await expect(run()).rejects.toThrow('no answer');
    await run(google, 'put-back');
    expect(writes()).toEqual(['DELETE /api/v1/ads/rules/cpc-blowout']);
    zernio.rules = zernio.rules.filter(({ id }) => id !== 'cpc-blowout');
    await run(google, 'put-back');
    expect(zernio.rules.filter((rule) => rule.name === name)).toHaveLength(1);
    expect(await removed()).toEqual([['cpc-blowout', 'back']]);
  });

  it('is made when the list still has the rule that was just deleted', async () => {
    await withRules();
    const old = structuredClone(spike());
    await run();
    const { get } = api;
    api.get = async (path: string) => {
      const answer = await get(path);
      return path.endsWith('/rules') ? { rules: [...zernio.rules, old] } : answer;
    };
    try {
      await run(google, 'put-back');
    } finally {
      api.get = get;
    }
    expect(zernio.rules.filter(({ name }) => name === old.name).map(({ id }) => id)).toEqual(['new-1']);
  });

  it('leaves the place to a rule that a person made with its name meanwhile', async () => {
    await withRules();
    const name = spike().name;
    await run();
    zernio.rules.push({ ...zernio.rules[0]!, id: 'a-person', name });
    await run(google, 'put-back');
    expect(zernio.rules.filter((rule) => rule.name === name).map(({ id }) => id)).toEqual(['a-person']);
    expect(await removed()).toEqual([['cpc-blowout', 'deleted']]);
  });

  it('leaves the place to a rule of Madison with its name that a person turned off', async () => {
    await withRules();
    const off = { ...structuredClone(spike()), id: 'turned-off', enabled: false };
    await run();
    zernio.rules.push(off);
    const own = (await findOwnRuleIds(db, google))!;
    await db.update(madisonOwnRules).set({ ruleChecks: { ...own, 'turned-off': 'cpc-blowout' } });
    await run(google, 'put-back');
    expect(zernio.rules.filter(({ name }) => name === off.name).map(({ id }) => id)).toEqual(['turned-off']);
    expect(await removed()).toEqual([['cpc-blowout', 'deleted']]);
  });
});

describe('the trial of the late rules', () => {
  /** An ad account with the rules that Madison makes now. */
  const withoutSpike = async () => {
    await withRules({ createdAt: EARLY, since: '2026-12-20T08:59:00Z' });
    zernio.rules = zernio.rules.filter(({ id }) => id !== 'cpc-blowout');
    await db.update(madisonOwnRules).set({ ruleChecks: Object.fromEntries(ids().map((id) => [id, id])) });
  };
  const trial = () => run(google, 'trial');
  const steps = () => log.info.mock.calls.map(([line]) => String(line).split(': ').at(-1));

  it('makes one rule, takes it, puts it back and takes it again in one run, and never runs twice', async () => {
    await withoutSpike();
    const others = ids();
    await trial();
    const [made, gone] = ['POST /api/v1/ads/rules', 'DELETE /api/v1/ads/rules'];
    expect(writes()).toEqual([made, `${gone}/new-1`, made, `${gone}/new-2`]);
    expect(steps()).toEqual(['look ok', 'make ok', 'count ok', 'take ok', 'put back ok', 'take again ok', 'look for what is left ok']);
    expect(log.warn).not.toHaveBeenCalled();
    expect(ids()).toEqual(others);
    zernio.calls = [];
    await trial();
    // Nothing of the trial comes back later.
    await run(google, 'put-back');
    expect(zernio.calls).toEqual([]);
  });

  it('stops at the step that fails, says what is left, and tries nothing again', async () => {
    await withoutSpike();
    zernio.refuse = new ZernioApiError('Zernio 500', 'http', { status: 500 });
    await trial();
    expect(steps()).toEqual(['look ok', 'make ok', 'count ok']);
    expect(log.warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('take failed'),
      expect.objectContaining({ leftAtZernio: 'new-1', error: expect.stringContaining('500') }),
    );
    zernio.refuse = null;
    zernio.calls = [];
    await trial();
    expect(zernio.calls).toEqual([]);
    // `take` takes what is left.
    await run();
    expect(ids()).not.toContain('new-1');
  });

  it('leaves a second rule that it could not delete to `take`, and nothing for `put-back`', async () => {
    await withoutSpike();
    zernio.onRead = () => {
      if (writes().length === 3) zernio.refuse = new ZernioApiError('Zernio 429', 'rate-limited', { status: 429 });
    };
    await trial();
    expect(log.warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('take again failed'),
      expect.objectContaining({ leftAtZernio: 'new-2' }),
    );
    Object.assign(zernio, { refuse: null, onRead: null });
    expect(await removed()).toEqual([]);
    await run();
    expect(ids()).not.toContain('new-2');
  });

  it('says in the next hour that it was cut off, and what is left', async () => {
    await withoutSpike();
    zernio.onRead = () => {
      throw new Error('stopped');
    };
    await trial();
    // As after a process that stopped: the end was never stored.
    await pg.execute(sql`update madison_state set pending_findings = pending_findings - ${`settled:trial-end-${google.customerId}`}::text`);
    log.warn.mockClear();
    zernio.onRead = null;
    await trial();
    await trial();
    expect(log.warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('a step failed'),
      expect.objectContaining({ leftAtZernio: 'new-1', error: 'Madison stopped in the middle of the trial' }),
    );
  });

  it('keeps the record of a rule that `take` deleted before, also when the trial stops at its first look', async () => {
    await withRules();
    await run();
    await trial();
    // As after a process that stopped: the end was never stored.
    await pg.execute(sql`update madison_state set pending_findings = pending_findings - ${`settled:trial-end-${google.customerId}`}::text`);
    await trial();
    expect(await removed()).toEqual([['cpc-blowout', 'deleted']]);
    await run(google, 'put-back');
    expect(await removed()).toEqual([['cpc-blowout', 'back']]);
  });

  it('names a rule that Zernio made without an answer', async () => {
    await withoutSpike();
    zernio.lost = true;
    await trial();
    expect(log.warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('make failed'),
      expect.objectContaining({ leftAtZernio: 'new-1' }),
    );
    expect(writes()).toHaveLength(1);
  });

  it('refuses an ad account with an older rule, with a rule of a person that has the name, and with no rules of Madison', async () => {
    await withRules({ createdAt: EARLY, since: '2026-12-20T08:59:00Z' });
    const older = { ...spike(), id: 'of-a-person' };
    await trial();
    await pg.execute(sql`delete from madison_state`);
    await pg.execute(sql`delete from madison_own_rules`);
    await trial();
    await pg.execute(sql`delete from madison_state`);
    await pg.execute(sql`delete from madison_rules_setup`);
    await withoutSpike();
    zernio.rules.push(older);
    await trial();
    // The rules of a Madison in another workspace, without this one.
    await pg.execute(sql`delete from madison_state`);
    await pg.execute(sql`delete from madison_rules_setup`);
    await pg.execute(sql`delete from madison_own_rules`);
    await withoutSpike();
    zernio.rules.push({ ...zernio.rules[0]!, id: 'of-another-madison' });
    await trial();
    expect(log.warn.mock.calls.map(([line, { leftAtZernio }]) => [String(line).split(': ').at(-1), leftAtZernio])).toEqual(
      Array.from({ length: 4 }, () => ['look failed', 'none']),
    );
    expect([writes(), ids().includes('of-another-madison')]).toEqual([[], true]);
  });

  it('waits for the next hour while a save of the settings runs', async () => {
    await withoutSpike();
    const until = await claimCheckSave(db, { workspaceId: google.workspaceId, now: new Date(), holdMs: 60_000 });
    await trial();
    expect(zernio.calls).toEqual([]);
    await endCheckSave(db, { workspaceId: google.workspaceId, until: until!, written: null });
    await trial();
    expect(steps()).toHaveLength(8);
  });
});
