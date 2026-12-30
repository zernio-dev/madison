import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type ZernioApi, ZernioApiError, type ZernioApiRequest } from '../../zernio-api/client';
import { madisonAccounts, madisonConfig, type MadisonConfig } from '../config';
import { checkOf, madisonRules, readsHourlyWindow, statusAutomationOf } from '../rules/definitions';
import type { StoredRule } from '../rules/plan-rule-sync';
import type { MadisonDb } from '../types';

const h = vi.hoisted(() => ({
  rows: new Map<string, Record<string, string>>(),
  asked: new Map<string, object>(),
  failAdd: false,
  noTable: false,
}));
// What Madison asked Zernio for, until the id is stored. With the real statements: apps/scheduler/src/cloud/lost-alerts.test.ts.
vi.mock('../repositories/check-save.repository', async (original) => ({
  ...(await original<object>()),
  readAskedRules: async () => new Map(h.asked),
  replaceAskedRule: async (_db: unknown, { check }: { check: string }, { next }: { next: object }) => h.asked.set(check, next) && next,
  endAskedRule: async (_db: unknown, { check }: { check: string }) => void h.asked.delete(check),
}));

// madison_own_rules, as the repository leaves it: an adoption never replaces a row, an added rule joins the ones there.
vi.mock('../repositories/own-rules.repository', async (original) => ({
  isMissingTable: (await original<typeof import('../repositories/own-rules.repository')>()).isMissingTable,
  findOwnRuleIds: async (_db: unknown, { customerId }: { customerId: string }) => {
    if (h.noTable)
      throw new Error('Failed query', {
        cause: Object.assign(new Error('relation "madison_own_rules" does not exist'), { code: '42P01' }),
      });
    return h.rows.get(customerId) ?? null;
  },
  insertOwnRuleIds: async (_db: unknown, { customerId, ruleIds }: { customerId: string; ruleIds: Record<string, string> }) => {
    if (!h.rows.has(customerId)) h.rows.set(customerId, ruleIds);
  },
  addOwnRuleId: async (_db: unknown, { customerId, ruleId, check }: { customerId: string; ruleId: string; check: string }) => {
    if (h.failAdd) throw new Error('connection lost');
    h.rows.set(customerId, { ...h.rows.get(customerId), [ruleId]: check });
  },
}));

import { ruleWithMadisonName, ownRuleIdsForSweep, readOwnRuleIds } from '../services/read-own-rules';
import { planAccountRules, syncAccountRules } from '../services/sync-rules';
import { assertOnlyTells, newRule, newStatusAutomation } from '../services/create-own-rule';

/** The rules that a sync makes where there is none. */
const madeNow = (config: MadisonConfig) => madisonRules(config).filter(({ checkKey }) => checkKey !== 'cpc-blowout');

interface Automation {
  id: string;
  name: string;
  status: string;
  trigger: unknown;
  steps?: unknown[];
}

/** Zernio's rules and automations of one ad account, behind the routes the sync and the sweeps call. */
function fakeZernio({
  rules = [],
  automations = [],
  hourlyWindows = true,
}: {
  rules?: StoredRule[];
  automations?: Automation[];
  hourlyWindows?: boolean;
}) {
  const refuseHourly = (body: unknown) => {
    const rule = body as ReturnType<typeof madisonRules>[number]['body'];
    if (!hourlyWindows && (rule.conditions || rule.lifecycle) && readsHourlyWindow(rule))
      throw new ZernioApiError('400 Hourly windows are not available on this ad account yet', 'http', { status: 400 });
  };
  const writes: Array<Pick<ZernioApiRequest<unknown>, 'method' | 'path' | 'body'>> = [];
  let sequence = 0;
  const answer = ({ method, path, query, body }: ZernioApiRequest<unknown>): unknown => {
    if (method !== 'GET') writes.push({ method, path, body });
    if (method === 'GET' && path === '/api/v1/ads/rules')
      return { rules: rules.slice(Number(query?.skip), Number(query?.skip) + Number(query?.limit)) };
    if (method === 'GET' && path === '/api/v1/ads/rules/hourly-windows') return { hourlyWindows };
    if (method === 'GET' && path === '/api/v1/automations') return { automations, nextCursor: null };
    if (method === 'POST' && path === '/api/v1/ads/rules') {
      refuseHourly(body);
      const rule = { ...storedOf(body as ReturnType<typeof madisonRules>[number]['body']), id: `new-${++sequence}` };
      rules.push(rule);
      return { rule };
    }
    if (method === 'POST' && path === '/api/v1/automations') {
      const automation = { ...(body as Omit<Automation, 'id'>), id: `new-${++sequence}` };
      automations.push(automation);
      return { automation };
    }
    const target = [...rules, ...automations].find(({ id }) => path.endsWith(`/${id}`));
    if (method !== 'PATCH' || !target) throw new Error(`The fake Zernio has no ${method} ${path}`);
    if (path.startsWith('/api/v1/ads/rules/')) refuseHourly(body);
    Object.assign(target, body);
    return {};
  };
  const request = async <T>(call: ZernioApiRequest<T>): Promise<T> => call.schema.parse(answer(call as ZernioApiRequest<unknown>));
  const api: ZernioApi = {
    request,
    get: (path, query, schema) => request({ method: 'GET', path, query, schema }),
    post: (path, body, schema) => request({ method: 'POST', path, body, schema }),
  };
  return { api, writes, rules, automations };
}

const readsHourlyWindowOf = (rule: StoredRule) => readsHourlyWindow(rule as Parameters<typeof readsHourlyWindow>[0]);

let made = 0;
/** A rule as Zernio lists it. */
function storedOf(body: ReturnType<typeof madisonRules>[number]['body'], overrides: Partial<StoredRule> = {}): StoredRule {
  made += 1;
  const { accountId: _accountId, adAccountId: _adAccountId, ...rule } = body;
  return {
    ...rule,
    filters: rule.filters ?? [],
    id: `r-${made}`,
    createdAt: new Date(Date.UTC(2026, 10, 1, 0, made)).toISOString(),
    ...overrides,
  };
}

const db = {} as MadisonDb;
const info = vi.fn();
const warn = vi.fn();
const adopt = ({ config, api }: { config: MadisonConfig; api: ZernioApi }) =>
  readOwnRuleIds({ db, config, client: api, logger: { info, warn } });
const sync = ({
  config,
  api,
  dryRun = false,
  ...rest
}: {
  config: MadisonConfig;
  api: ZernioApi;
  dryRun?: boolean;
  confirmRewrite?: (lines: string[]) => Promise<boolean>;
  onlyNew?: boolean;
}) => {
  const lines: string[] = [];
  return syncAccountRules({ config, db, api, dryRun, log: (line) => lines.push(line), ...rest }).then(() => lines);
};
/** An account that an earlier sync wrote: every rule and the status automation, as the sync before ids left them. */
const liveAccount = (config: MadisonConfig) => ({
  rules: madisonRules(config).map(({ body }) => storedOf(body)),
  automations: [{ id: `flip-${config.platform}`, ...statusAutomationOf(config) }] as Automation[],
});
const lookalikes = (config: MadisonConfig) => {
  const { body } = madisonRules(config)[0];
  return [
    storedOf(body, { id: 'mine-number', name: '99 - (Google) My own rule' }),
    storedOf(body, { id: 'mine-prefix', name: 'Madison: pause the bad ones', actions: [{ type: 'pause' }] }),
    // Exactly a name of Madison, older than Madison's own, but it changes ads.
    storedOf(body, { id: 'mine-exact', actions: [{ type: 'notify' }, { type: 'pause' }], createdAt: '2026-01-01T00:00:00.000Z' }),
  ];
};

beforeEach(() => {
  h.rows.clear();
  h.asked.clear();
  h.failAdd = false;
  h.noTable = false;
  vi.clearAllMocks();
});

describe("Madison's rules known by id", () => {
  it('adopts the live rules of both accounts by name, each with its check, and leaves look-alikes out', async () => {
    for (const config of madisonAccounts()) {
      const live = liveAccount(config);
      const ownIds = await adopt({ config, ...fakeZernio({ ...live, rules: [...lookalikes(config), ...live.rules] }) });
      const expected = Object.fromEntries(madisonRules(config).map((definition, index) => [live.rules[index].id, checkOf(definition)]));
      expect(ownIds).toEqual({ ...expected, [`flip-${config.platform}`]: 'status-flip' });
      expect(h.rows.get(config.customerId)).toEqual(ownIds);
    }
  });

  it('leaves the status automation of another ad account on the same connection out, also when a sweep looks by name', async () => {
    const config = madisonConfig();
    const live = liveAccount(config);
    const other = { ...live.automations[0], id: 'flip-other', ...statusAutomationOf({ ...config, customerId: 'another' }) };
    expect(Object.keys(await adopt({ config, ...fakeZernio({ automations: [other] }) }))).toEqual([]);
    h.rows.clear();
    h.asked.clear();
    expect(await adopt({ config, ...fakeZernio({ automations: [other, live.automations[0]] }) })).toEqual({ 'flip-google': 'status-flip' });
    h.noTable = true;
    const { api } = fakeZernio({ automations: [other, live.automations[0]] });
    expect(await ownRuleIdsForSweep({ db, config, client: api, logger: { info, warn } })('automations')).toEqual({
      'flip-google': 'status-flip',
    });
  });

  it("finds a rule with one of Madison's names that is not among the ids it is given, and only such a rule", async () => {
    const config = madisonConfig();
    const live = liveAccount(config);
    const { api } = fakeZernio(live);
    const all = new Set([...live.rules, ...live.automations].map(({ id }) => id));
    expect(await ruleWithMadisonName({ config, client: api })).toEqual(expect.any(String));
    expect(await ruleWithMadisonName({ config, client: api, known: all })).toBeNull();
    // A copy that a create made but Zernio never confirmed: Madison does not know its id.
    const copy = fakeZernio({ ...live, rules: [...live.rules, storedOf(madisonRules(config)[0].body, { id: 'unknown-copy' })] });
    expect(await ruleWithMadisonName({ config, client: copy.api, known: all })).toBe(madisonRules(config)[0].body.name);
    expect(await ruleWithMadisonName({ config, client: fakeZernio({}).api, known: new Set() })).toBeNull();
  });

  it("adopts once: a rule that takes a Madison name later stays a person's, also when the first run found none", async () => {
    const zernio = fakeZernio({});
    expect(await adopt({ config: madisonConfig(), api: zernio.api })).toEqual({});
    zernio.rules.push(storedOf(madisonRules(madisonConfig())[0].body));
    expect(await adopt({ config: madisonConfig(), api: zernio.api })).toEqual({});
    expect(info).not.toHaveBeenCalled();
    // Zernio also answers an empty list to a key that cannot see the account.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('No rule with one of Madison');
  });

  it('adopts none of the rules that share a Madison name, whichever is older or enabled, and names them in one line', async () => {
    const config = madisonConfig();
    const [first] = madisonRules(config);
    // Zernio does not say who made a rule: each of these twins can be a person's.
    const twins: Array<Partial<StoredRule>> = [
      { createdAt: '2026-01-01T00:00:00.000Z' },
      { createdAt: '2026-12-01T00:00:00.000Z' },
      { enabled: false },
    ];
    for (const twin of twins) {
      h.rows.clear();
      h.asked.clear();
      warn.mockClear();
      const live = liveAccount(config);
      const ownIds = await adopt({
        config,
        ...fakeZernio({ ...live, rules: [...live.rules, storedOf(first.body, { id: 'mine', ...twin })] }),
      });
      expect(Object.values(ownIds)).not.toContain(checkOf(first));
      // Every other rule is adopted as before.
      expect(Object.keys(ownIds).sort()).toEqual([...live.rules.slice(1).map(({ id }) => id), 'flip-google'].sort());
      expect(warn).toHaveBeenCalledTimes(1);
      for (const named of [`"${checkOf(first)}"`, 'mine', live.rules[0].id]) expect(warn.mock.calls[0][0]).toContain(named);
    }
  });

  it('names a rule that has a Madison name but does more than notify, and leaves it out', async () => {
    const [first] = madisonRules(madisonConfig());
    const live = liveAccount(madisonConfig());
    const rules = [storedOf(first.body, { id: 'mine', actions: [{ type: 'notify' }, { type: 'pause' }] }), ...live.rules.slice(1)];
    const automations = [{ ...live.automations[0], id: 'mine-too', steps: [{ type: 'notify.send' }] }];
    const ownIds = await adopt({ config: madisonConfig(), ...fakeZernio({ rules, automations }) });
    expect(Object.keys(ownIds).sort()).toEqual(
      live.rules
        .slice(1)
        .map(({ id }) => id)
        .sort(),
    );
    expect(warn.mock.calls.map(([line]) => line)).toEqual([
      expect.stringMatching(/Rule mine has .*"cpc-drift".* this one has pause/),
      expect.stringMatching(/Rule mine-too has .*"status-flip".* this one has steps of its own/),
    ]);
  });

  it('adopts none of two status automations with the same name', async () => {
    const live = liveAccount(madisonConfig());
    live.automations.push({ ...live.automations[0], id: 'mine' });
    expect(Object.values(await adopt({ config: madisonConfig(), ...fakeZernio(live) }))).not.toContain('status-flip');
    expect(warn.mock.calls[0][0]).toContain('flip-google, mine');
  });

  it('stores nothing when Zernio cannot be read, so the next run adopts', async () => {
    const api = {
      ...fakeZernio({}).api,
      get: async () => {
        throw new Error('GET /api/v1/automations: 502');
      },
    } as ZernioApi;
    await expect(adopt({ config: madisonConfig(), api })).rejects.toThrow('502');
    expect(h.rows.size).toBe(0);
  });
});

describe('a database without the madison_own_rules table', () => {
  /** The ids a sweep's two sources read: the rule checks and the campaign status check. */
  const forSweep = async ({ config, api }: { config: MadisonConfig; api: ZernioApi }) => {
    const read = ownRuleIdsForSweep({ db, config, client: api, logger: { info, warn } });
    const [rules, automations] = await Promise.all([read('rules'), read('automations')]);
    return { ...rules, ...automations };
  };

  it('a sweep finds the same live rules by name, says so in one line and stores nothing', async () => {
    for (const config of madisonAccounts()) {
      const live = liveAccount(config);
      const { api } = fakeZernio({ ...live, rules: [...lookalikes(config), ...live.rules] });
      h.noTable = true;
      warn.mockClear();
      const ownIds = await forSweep({ config, api });
      expect(h.rows.has(config.customerId)).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('madison_own_rules is missing');
      h.noTable = false;
      // The same rules as after the migration, when the next sweep adopts them.
      expect(await forSweep({ config, api })).toEqual(ownIds);
      expect(h.rows.get(config.customerId)).toEqual(ownIds);
    }
  });

  it('a sweep still reads a rule for a check that two rules match, as before the table: the enabled one, then the oldest', async () => {
    h.noTable = true;
    const { body } = madisonRules(madisonConfig())[0];
    const rules = [
      storedOf(body, { id: 'off', enabled: false, createdAt: '2026-01-01T00:00:00.000Z' }),
      storedOf(body, { id: 'newer', createdAt: '2026-11-03T00:00:00.000Z' }),
      storedOf(body, { id: 'older', createdAt: '2026-11-02T00:00:00.000Z' }),
    ];
    expect(await forSweep({ config: madisonConfig(), ...fakeZernio({ rules }) })).toEqual({
      older: checkOf(madisonRules(madisonConfig())[0]),
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a failed read stops only the check that needs it, with its own error, and the table is named once', async () => {
    h.noTable = true;
    for (const [broken, works, fails] of [
      ['/api/v1/automations', 'rules', 'automations'],
      ['/api/v1/ads/rules', 'automations', 'rules'],
    ] as const) {
      warn.mockClear();
      const { api } = fakeZernio(liveAccount(madisonConfig()));
      const get: ZernioApi['get'] = async (path, query, schema) => {
        if (path === broken) throw new Error(`GET ${path}: 502`);
        return api.get(path, query, schema);
      };
      const read = ownRuleIdsForSweep({ db, config: madisonConfig(), client: { get }, logger: { info, warn } });
      expect(Object.keys(await read(works))).not.toEqual([]);
      await expect(read(fails)).rejects.toThrow(`GET ${broken}: 502`);
      expect(warn).toHaveBeenCalledTimes(1);
    }
  });

  it('a dry run shows what the adoption will do', async () => {
    h.noTable = true;
    const zernio = fakeZernio(liveAccount(madisonConfig()));
    const [missing, ...taken] = await sync({ config: madisonConfig(), api: zernio.api, dryRun: true });
    expect(missing).toContain('madison_own_rules is missing');
    // Every rule it would take, by id, and no step: the live rules equal their definitions.
    expect(taken).toEqual(
      [...zernio.rules, ...zernio.automations].map(({ id }) => expect.stringContaining(`would take ${id} as Madison's rule for `)),
    );
    expect(zernio.writes).toEqual([]);
  });

  it('a sync stops before it writes anything: it could not store the id of a rule it creates', async () => {
    h.noTable = true;
    const zernio = fakeZernio({});
    await expect(sync({ config: madisonConfig(), api: zernio.api })).rejects.toThrow('run the database migration 0006_own-rules first');
    expect(zernio.writes).toEqual([]);
  });
});

describe('planAccountRules', () => {
  it('plans nothing on an account that is as Madison wants it, and writes nothing', async () => {
    const live = liveAccount(madisonConfig());
    const zernio = fakeZernio({ ...live, rules: [...live.rules, ...lookalikes(madisonConfig())] });
    const ownIds = await adopt({ config: madisonConfig(), api: zernio.api });
    expect(await planAccountRules({ config: madisonConfig(), api: zernio.api, ownIds })).toMatchObject({
      steps: [],
      status: null,
      wanted: madisonRules(madisonConfig()).length + 1,
    });
    expect(zernio.writes).toEqual([]);
  });

  it("names what differs, leaves a person's rule out, and is the plan that the sync then follows", async () => {
    const live = liveAccount(madisonConfig());
    live.rules[0].cooldownMinutes += 1;
    live.rules.pop();
    live.automations[0].status = 'paused';
    const zernio = fakeZernio({ ...live, rules: [...live.rules, ...lookalikes(madisonConfig())] });
    const ownIds = await adopt({ config: madisonConfig(), api: zernio.api });
    const plan = await planAccountRules({ config: madisonConfig(), api: zernio.api, ownIds });
    expect(plan.steps.map(({ kind }) => kind)).toEqual(['update', 'create']);
    expect(plan.status).toEqual({ name: statusAutomationOf(madisonConfig()).name, change: 're-enable' });
    expect(zernio.writes).toEqual([]);
    await sync({ config: madisonConfig(), api: zernio.api });
    expect(zernio.writes.map(({ method }) => method)).toEqual(['PATCH', 'POST', 'PATCH']);
    expect(
      await planAccountRules({ config: madisonConfig(), api: zernio.api, ownIds: h.rows.get(madisonConfig().customerId)! }),
    ).toMatchObject({ steps: [], status: null });
  });

  it('leaves out a rule that Zernio refuses on an ad account without hourly numbers, and does not count it as wanted', async () => {
    const zernio = fakeZernio({ rules: [], hourlyWindows: false });
    const plan = await planAccountRules({ config: madisonConfig(), api: zernio.api, ownIds: {} });
    const hourly = madisonRules(madisonConfig()).filter(({ body }) => readsHourlyWindow(body)).length;
    expect(hourly).toBeGreaterThan(0);
    expect(plan.steps).toHaveLength(madisonRules(madisonConfig()).length - hourly);
    expect(plan.wanted).toBe(madisonRules(madisonConfig()).length - hourly + 1);
    expect(plan.status).toMatchObject({ change: 'create' });
    // The rules that the page draws are the ones the account takes, and the plan keeps what it was made from.
    expect(plan.definitions).toHaveLength(madisonRules(madisonConfig()).length - hourly);
    expect(plan.definitions.some(({ body }) => readsHourlyWindow(body))).toBe(false);
    expect(plan.stored).toEqual([]);
  });
});

describe('syncAccountRules', () => {
  it.each([
    ['google', 17],
    ['meta', 9],
  ] as const)(
    "may make all of the built-in account's own %s rules (%i, the status automation included), and a dry run on the account that has them plans nothing",
    async (platform, count) => {
      const config = madisonAccounts().find((account) => account.platform === platform)!;
      const own = [
        ...madisonRules(config).map((definition) => newRule({ check: checkOf(definition), body: definition.body })),
        newStatusAutomation(config),
      ];
      expect(own.map(({ kind }) => kind)).toEqual([...Array(count - 1).fill('rule'), 'automation']);
      for (const rule of own) expect(() => assertOnlyTells(rule)).not.toThrow();

      const live = liveAccount(config);
      const zernio = fakeZernio({ ...live, rules: [...live.rules, ...lookalikes(config)] });
      await adopt({ config, api: zernio.api });
      expect(Object.keys(h.rows.get(config.customerId)!)).toHaveLength(count);
      expect(await sync({ config, api: zernio.api, dryRun: true })).toEqual([]);
      expect(zernio.writes).toEqual([]);
    },
  );

  it('in a hosted Madison, writes nothing more to Zernio once the owner deletes the workspace', async () => {
    const config = madisonAccounts()[0]!;
    let looks = 0;
    // The delete comes after the second rule.
    const statusOf = async () => [{ status: ++looks > 2 ? 'deleting' : 'active' }];
    const hosted = { select: () => ({ from: () => ({ where: () => ({ limit: statusOf }) }) }) } as never;
    const zernio = fakeZernio({});
    vi.stubEnv('MADISON_MODE', 'cloud');
    try {
      await expect(syncAccountRules({ config, db: hosted, api: zernio.api, dryRun: false, log: () => {} })).rejects.toMatchObject({
        name: 'WorkspaceDeletedError',
      });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(zernio.writes).toHaveLength(2);
  });

  it("changes nothing on accounts that an earlier sync wrote, with a person's look-alike rules beside Madison's", async () => {
    for (const config of madisonAccounts()) {
      const live = liveAccount(config);
      const zernio = fakeZernio({ ...live, rules: [...live.rules, ...lookalikes(config)] });
      expect(await sync({ config, api: zernio.api })).toEqual([
        expect.stringContaining('Rule mine-exact has Madison'),
        `${config.customerId}: Madison's rules adopted by name, from now on known by id`,
      ]);
      expect(zernio.writes).toEqual([]);
    }
  });

  it('sets up an empty account, stores every id, and then has nothing left to do', async () => {
    const zernio = fakeZernio({ rules: lookalikes(madisonConfig()) });
    await sync({ config: madisonConfig(), api: zernio.api });
    expect(zernio.writes.map(({ method }) => method)).toEqual(Array(madeNow(madisonConfig()).length + 1).fill('POST'));
    expect(Object.values(h.rows.get(madisonConfig().customerId)!).sort()).toEqual(
      [...madeNow(madisonConfig()).map(checkOf), 'status-flip'].sort(),
    );
    zernio.writes.length = 0;
    expect(await sync({ config: madisonConfig(), api: zernio.api })).toEqual([]);
    expect(zernio.writes).toEqual([]);
  });

  it("disables only Madison's rule of a check the account stopped running, and turns its paused status automation back on", async () => {
    const live = liveAccount(madisonConfig());
    live.automations[0].status = 'paused';
    const zernio = fakeZernio({ ...live, rules: [...live.rules, ...lookalikes(madisonConfig())] });
    await adopt({ config: madisonConfig(), api: zernio.api });
    const config = {
      ...madisonConfig(),
      ruleChecks: madisonConfig().ruleChecks.filter((key) => key !== 'conversion-health'),
    };
    const dropped = madisonRules(madisonConfig()).flatMap(({ checkKey }, index) =>
      (config.ruleChecks as readonly string[]).includes(checkKey) ? [] : [live.rules[index].id],
    );
    expect(dropped.length).toBeGreaterThan(0);
    await sync({ config, api: zernio.api });
    expect(zernio.writes).toEqual([
      ...dropped.map((id) => ({ method: 'PATCH', path: `/api/v1/ads/rules/${id}`, body: { enabled: false } })),
      { method: 'PATCH', path: '/api/v1/automations/flip-google', body: expect.objectContaining({ status: 'active' }) },
    ]);
  });

  describe('with a question before it writes over a rule of Madison', () => {
    // A person paused one rule and changed the threshold of another: the sync would turn the first on and write the second over.
    const edited = async () => {
      const live = liveAccount(madisonConfig());
      live.rules[0].enabled = false;
      live.rules[1].cooldownMinutes = 999;
      const zernio = fakeZernio(live);
      await adopt({ config: madisonConfig(), api: zernio.api });
      return { zernio, ids: [live.rules[0].id, live.rules[1].id] };
    };

    it('lists those rules, and leaves them as they are when the answer is no', async () => {
      const { zernio, ids } = await edited();
      const ask = vi.fn(async () => false);
      const lines = await sync({ config: madisonConfig(), api: zernio.api, confirmRewrite: ask });
      expect(ask).toHaveBeenCalledOnce();
      const [asked] = ask.mock.calls[0] as unknown as [string[]];
      expect(asked).toHaveLength(2);
      for (const id of ids) expect(asked.join('\n')).toContain(id);
      expect(zernio.writes).toEqual([]);
      expect(lines.filter((line) => line.includes('not confirmed'))).toHaveLength(2);
    });

    it('writes over them when the answer is yes, and asks nothing when no rule differs', async () => {
      const { zernio } = await edited();
      await sync({ config: madisonConfig(), api: zernio.api, confirmRewrite: async () => true });
      expect(zernio.writes).toHaveLength(2);
      const ask = vi.fn(async () => false);
      zernio.writes.length = 0;
      await sync({ config: madisonConfig(), api: zernio.api, confirmRewrite: ask });
      expect(ask).not.toHaveBeenCalled();
      expect(zernio.writes).toEqual([]);
    });

    it('leaves a rule it was not allowed to disable undone, also in the second look after a create', async () => {
      const live = liveAccount(madisonConfig());
      live.rules.splice(1, 1);
      const zernio = fakeZernio(live);
      // One rule has no live copy (a create), and the account stopped running the check of another one (a disable).
      const stopped = madisonRules(madisonConfig())[2];
      const config = { ...madisonConfig(), ruleChecks: madisonConfig().ruleChecks.filter((key) => key !== stopped.checkKey) };
      const ask = vi.fn(async () => false);
      await sync({ config, api: zernio.api, confirmRewrite: ask });
      expect(ask).toHaveBeenCalledOnce();
      const [asked] = ask.mock.calls[0] as unknown as [string[]];
      expect(asked.join('\n')).toContain('disable');
      expect(zernio.writes.map(({ method }) => method)).toContain('POST');
      expect(zernio.writes.filter(({ method }) => method === 'PATCH')).toEqual([]);
    });

    it('with `onlyNew` makes what Madison never made, and nothing that a person deleted or paused', async () => {
      const live = liveAccount(madisonConfig());
      const [deleted, never] = live.rules.filter(({ name }) => !name.includes('Cost per click spiked')).splice(0, 2);
      const zernio = fakeZernio(live);
      await adopt({ config: madisonConfig(), api: zernio.api });
      live.rules.splice(live.rules.indexOf(deleted!), 1);
      live.rules.splice(live.rules.indexOf(never!), 1);
      live.automations[0]!.status = 'paused';
      const ids = { ...h.rows.get(madisonConfig().customerId) };
      delete ids[never!.id];
      h.rows.set(madisonConfig().customerId, ids);
      await sync({ config: madisonConfig(), api: zernio.api, confirmRewrite: async () => false, onlyNew: true });
      expect(zernio.writes).toEqual([{ method: 'POST', path: '/api/v1/ads/rules', body: expect.objectContaining({ name: never!.name }) }]);
    });

    it('never asks on a dry run', async () => {
      const { zernio } = await edited();
      const ask = vi.fn(async () => false);
      await sync({ config: madisonConfig(), api: zernio.api, dryRun: true, confirmRewrite: ask });
      expect(ask).not.toHaveBeenCalled();
    });
  });

  it("leaves a person's rule with exactly a Madison name untouched: it creates Madison's own and stores its id", async () => {
    const config = madisonConfig();
    const [first] = madisonRules(config);
    const live = liveAccount(config);
    const mine = storedOf(first.body, { id: 'mine', createdAt: '2026-01-01T00:00:00.000Z', cooldownMinutes: 7 });
    const before = structuredClone([mine, live.rules[0]]);
    const zernio = fakeZernio({ ...live, rules: [mine, ...live.rules] });
    await sync({ config, api: zernio.api });
    expect(zernio.writes).toEqual([{ method: 'POST', path: '/api/v1/ads/rules', body: first.body }]);
    expect(zernio.rules.slice(0, 2)).toEqual(before);
    expect(h.rows.get(config.customerId)).toMatchObject({ 'new-1': checkOf(first) });
    expect(h.rows.get(config.customerId)).not.toHaveProperty('mine');
    // The next sync knows its rule by id, and still leaves the two others alone.
    zernio.writes.length = 0;
    expect(await sync({ config, api: zernio.api })).toEqual([]);
    expect(zernio.writes).toEqual([]);
  });

  it('says which one when Zernio does not confirm a create, and passes a clear refusal on', async () => {
    const failing = (error: Error) =>
      ({
        ...fakeZernio({}).api,
        post: async () => {
          throw error;
        },
      }) as ZernioApi;
    await expect(sync({ config: madisonConfig(), api: failing(new ZernioApiError('no answer', 'timeout')) })).rejects.toThrow(
      /^Zernio did not confirm that it created ".+"$/,
    );
    // Another ad account, with no call before.
    h.asked.clear();
    await expect(
      sync({ config: madisonConfig(), api: failing(new ZernioApiError('POST: 400 bad rule', 'http', { status: 400 })) }),
    ).rejects.toThrow('400 bad rule');
  });

  it('writes nothing on a dry run, not even the adoption', async () => {
    const zernio = fakeZernio({});
    expect(await sync({ config: madisonConfig(), api: zernio.api, dryRun: true })).toEqual([
      expect.stringContaining('No rule with one of Madison'),
      ...madeNow(madisonConfig()).map(({ body }) => `${madisonConfig().customerId}: would create ${body.name}`),
      expect.stringContaining('would create 10 - (Google)'),
    ]);
    expect(zernio.writes).toEqual([]);
    expect(h.rows.size).toBe(0);
  });

  it('leaves out only the rules Zernio refuses on an account without hourly numbers, on every account, and names them', async () => {
    for (const config of madisonAccounts()) {
      const refused = madeNow(config).filter(({ body }) => readsHourlyWindow(body));
      const taken = madisonRules(config).filter(({ body }) => !readsHourlyWindow(body));
      expect([...new Set(refused.map(({ checkKey }) => checkKey))].sort()).toEqual(['spend-pace', 'zero-delivery']);
      const leftOut = refused.map(({ body }) => expect.stringContaining(`left out, not possible here: create ${body.name}.`));
      const zernio = fakeZernio({ hourlyWindows: false });
      const planned = await sync({ config, api: zernio.api, dryRun: true });
      expect(planned).toEqual(expect.arrayContaining(leftOut));
      expect(planned.filter((line) => line.includes('would create'))).toHaveLength(taken.length + 1);
      expect(zernio.writes).toEqual([]);
      expect(await sync({ config, api: zernio.api })).toEqual(expect.arrayContaining(leftOut));
      expect(zernio.rules.map(({ name }) => name)).toEqual(taken.map(({ body }) => body.name));
      expect(zernio.automations.map(({ name }) => name)).toEqual([statusAutomationOf(config).name]);
      // Again: only the same lines, and no write.
      zernio.writes.length = 0;
      expect(await sync({ config, api: zernio.api })).toEqual(leftOut);
      expect(zernio.writes).toEqual([]);
    }
  });

  it('makes the other rules when another ad account takes the last place of Zernio in the middle', async () => {
    const config = madisonConfig();
    const hourly = madeNow(config).filter(({ body }) => readsHourlyWindow(body));
    const zernio = fakeZernio({});
    let hasPlace = true;
    const full = {
      ...zernio.api,
      get: async (path: string, ...rest: [Record<string, string>, never]) =>
        path.endsWith('/hourly-windows') ? { hourlyWindows: hasPlace } : zernio.api.get(path, ...rest),
      post: async (path: string, body: (typeof hourly)[number]['body'], schema: never) => {
        if (path.endsWith('/rules') && readsHourlyWindow(body)) {
          // The first one of them comes in time.
          if (!hasPlace || body.name !== hourly[0]!.body.name) {
            hasPlace = false;
            throw new ZernioApiError('400 every place is taken', 'http', { status: 400 });
          }
        }
        return zernio.api.post(path, body, schema);
      },
    } as unknown as ZernioApi;
    const lines = await sync({ config, api: full });
    expect(lines.filter((line) => line.includes('left out, not possible here'))).toHaveLength(hourly.length - 1);
    const left = new Set(hourly.slice(1).map(({ body }) => body.name));
    expect(zernio.rules.map(({ name }) => name)).toEqual(madeNow(config).flatMap(({ body }) => (left.has(body.name) ? [] : [body.name])));
    expect(zernio.automations).toHaveLength(1);
  });

  it('does not turn off an hourly rule it may not change, and still renames it', async () => {
    const live = liveAccount(madisonConfig());
    const zernio = fakeZernio({ ...live, hourlyWindows: false });
    await adopt({ config: madisonConfig(), api: zernio.api });
    const [changed, renamed] = live.rules.filter(readsHourlyWindowOf);
    changed.cooldownMinutes = 7;
    renamed.name = 'An older name';
    const lines = await sync({ config: madisonConfig(), api: zernio.api });
    expect(lines).toEqual([
      expect.stringContaining(`left out, not possible here: update ${changed.name}`),
      expect.stringContaining('rename An older name'),
    ]);
    expect(zernio.writes).toEqual([{ method: 'PATCH', path: `/api/v1/ads/rules/${renamed.id}`, body: { name: expect.any(String) } }]);
    expect(changed).toMatchObject({ enabled: true, cooldownMinutes: 7 });
  });

  it('decides per rule: a rule of the same check without an hourly window is still one Zernio takes', () => {
    const [{ body }] = madisonRules(madisonConfig()).filter(({ checkKey }) => checkKey === 'spend-pace');
    const daily = { all: [{ metric: 'spend', window: 'today', op: '>=' as const, value: 1 }] };
    const hourly = { all: [{ metric: 'spend', window: 'today_so_far', op: '>=' as const, value: 1 }] };
    expect(readsHourlyWindow({ conditions: daily, lifecycle: {} })).toBe(false);
    expect(readsHourlyWindow({ conditions: { any: [daily, hourly] }, lifecycle: {} })).toBe(true);
    expect(readsHourlyWindow({ conditions: daily, lifecycle: { hold: hourly } })).toBe(true);
    expect(readsHourlyWindow(body)).toBe(true);
  });

  it('stops before it writes anything when it cannot read whether the account has hourly numbers', async () => {
    const zernio = fakeZernio({});
    const get = ((path: string, ...rest: unknown[]) =>
      path.endsWith('/hourly-windows')
        ? Promise.reject(new ZernioApiError('503', 'http', { status: 503 }))
        : (zernio.api.get as (...args: unknown[]) => unknown)(path, ...rest)) as ZernioApi['get'];
    await expect(sync({ config: madisonConfig(), api: { ...zernio.api, get } })).rejects.toThrow('503');
    expect(zernio.writes).toEqual([]);
  });

  it('asks about hourly windows only when it would write a rule that needs them', async () => {
    const live = fakeZernio(liveAccount(madisonConfig()));
    const get = vi.fn(live.api.get);
    await sync({ config: madisonConfig(), api: { ...live.api, get } as ZernioApi });
    expect(get.mock.calls.map(([path]) => path)).not.toContain('/api/v1/ads/rules/hourly-windows');
  });

  it('names the rule it created when its id could not be stored', async () => {
    h.failAdd = true;
    await expect(sync({ config: madisonConfig(), api: fakeZernio({}).api })).rejects.toThrow(
      /^Madison made ".+" in Zernio, but could not note it$/,
    );
  });
});
