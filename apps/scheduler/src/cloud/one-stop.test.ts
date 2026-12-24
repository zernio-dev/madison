import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// A campaign that stops while its alert "slower than usual" is open, right after the daily check gave the ad account another usual spend:
// the rule keeps its old limits then. With the real statements on the real migrations and a Zernio that keeps the rules.

const h = vi.hoisted(() => ({ api: null as unknown, db: null as unknown, settings: {} as Record<string, unknown> }));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => h.db }));
vi.mock('@madison/core/madison/user-rules/zernio-rules-api', async (original) => ({
  ...(await original<object>()),
  ownRulesApis: () => ({ api: h.api, v2: { get: async () => ({ platform: 'googleads' }) } }),
  whyReadOnly: async () => null,
}));
vi.mock('@madison/core/madison/active-workspace', async (original) => {
  const { parseCompanyConfig } = await import('@madison/core/madison/company-schema');
  return {
    ...(await original<object>()),
    activeWorkspaceId: () => 'acme',
    activeCompanyConfig: () => parseCompanyConfig({ raw: h.settings, source: 'test' }),
  };
});
vi.mock('@madison/core/madison/workspace-active', () => ({ requireActiveWorkspace: async () => {} }));
vi.mock('@madison/core/madison/workspace-settings-write', async (original) => {
  const { parseCompanyConfig } = await import('@madison/core/madison/company-schema');
  type Change = (settings: Record<string, unknown>) => Record<string, unknown>;
  return {
    ...(await original<object>()),
    previewWorkspaceSettings: async (change: Change) => parseCompanyConfig({ raw: change(structuredClone(h.settings)), source: 'test' }),
    changeWorkspaceSettings: async (_what: string, change: Change) => void (h.settings = change(structuredClone(h.settings))),
  };
});

import { madisonOwnRules } from '@madison/core/db/schema/madison-own-rules';
import { parseCompanyConfig } from '@madison/core/madison/company-schema';
import { readAccounts } from '@madison/core/madison/config';
import { readCheckSave } from '@madison/core/madison/repositories/check-save.repository';
import { checkOf, madisonRules } from '@madison/core/madison/rules/definitions';
import { readRuleFindings } from '@madison/core/madison/rules/read-rule-findings';
import { accountClock } from '@madison/core/madison/schedule';
import { noteOwnAlerts } from '@madison/core/madison/services/update-own-alerts';
import { followSpend } from '@madison/core/madison/setup/follow-spend';
import type { MadisonDb } from '@madison/core/madison/types';
import { fetchRuleChecks } from '../sources/fetch-rule-checks';
import type { SourceContext } from '../sources/types';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const customerId = '1111111111';
const MADE = '2026-12-01T00:00:00.000Z';
const SLOWER = 'spend-pace (under)';
const STOPPED = 'zero-delivery';

type Condition = { metric: string; op?: string; value: number; compareTo?: string };
interface Rule {
  id: string;
  name: string;
  conditions: { all: Condition[] };
  [field: string]: unknown;
}
const zernio = { rules: [] as Rule[], open: [] as string[] };
interface Schema {
  parse(value: unknown): unknown;
}
const NOW = new Date();
const alertOf = (ruleId: string) => ({
  id: `alert-${ruleId}`,
  ruleId,
  objectId: 'c1',
  severity: 'warning',
  openedAt: NOW.toISOString(),
  lastEvaluatedAt: NOW.toISOString(),
});
const reading = (metric: string, actual: number, over: object = {}) => ({ metric, window: 'today_so_far', actual, met: true, ...over });
const matched = {
  id: 'c1',
  name: 'Brand',
  conditions: [
    reading('spend', 0.1, { compareTo: 'usual' }),
    reading('spend', 50, { of: 'usual' }),
    reading('impressions', 0, { window: 'last_3h' }),
    reading('impressions', 900, { window: 'last_3h', of: 'usual' }),
  ],
};
const api = {
  get: async (path: string, query: Record<string, string | undefined>, schema: Schema) => schema.parse(api.answer(path, query)),
  answer(path: string, query: Record<string, string | undefined>) {
    const [, id, part] = /\/ads\/rules\/([^/]+)(?:\/([^/]+))?$/.exec(path) ?? [];
    if (path.endsWith('/hourly-windows')) return { hourlyWindows: true };
    if (path.endsWith('/rules')) return { rules: zernio.rules.slice(Number(query.skip), Number(query.skip) + Number(query.limit)) };
    if (id === 'alerts') return { alerts: zernio.open.map(alertOf), nextCursor: null };
    if (part === 'alerts') return { alerts: query.state === 'open' && zernio.open.includes(id!) ? [alertOf(id!)] : [] };
    if (part === 'runs') {
      const evaluation = { today: '2026-12-24', hourlyThrough: NOW.toISOString(), matched: zernio.open.includes(id!) ? [matched] : [] };
      return { runs: [{ ranAt: NOW.toISOString(), outcome: 'triggered', evaluation }] };
    }
    return { rule: zernio.rules.find((rule) => rule.id === id) };
  },
  async request({ path, body }: { path: string; body: object }) {
    Object.assign(
      zernio.rules.find(({ id }) => path.endsWith(`/${id}`))!,
      structuredClone(body),
    );
  },
};

const configNow = () => readAccounts(parseCompanyConfig({ raw: h.settings, source: 'test' }), 'acme')[0]!;
const slower = () => zernio.rules.find(({ id }) => id === SLOWER)!;
/** The smallest usual spend that the slower pace asks for. */
const minimum = (rule: Pick<Rule, 'conditions'>) =>
  rule.conditions.all.find(({ metric, op, compareTo }) => metric === 'spend' && op === '>=' && !compareTo)!;
/** The minimum that the settings of now ask for. */
const wantedMinimum = () => {
  const { body } = madisonRules(configNow()).find((rule) => checkOf(rule) === SLOWER)!;
  return minimum(body as unknown as Rule).value;
};

/** The hourly check: which checks tell of the campaign. */
async function hourlyCheck() {
  const config = configNow();
  const clock = accountClock({ now: NOW, timeZone: config.timeZone });
  const context = {
    kind: 'hourly',
    client: api,
    config,
    now: NOW,
    clock,
    readOwnRuleIds: async () => Object.fromEntries(zernio.rules.map(({ id }) => [id, id])),
    readWrittenMarks: async () => (await readCheckSave(db, 'acme')).written,
  } as unknown as SourceContext;
  const states = await fetchRuleChecks.fetch(context, {});
  const { findings } = readRuleFindings({
    kind: 'hourly',
    inputs: { 'rule-checks': states },
    context: { now: NOW, clock, config, recentStaffChangedCampaignIds: [] },
  });
  return findings.map(({ checkKey }) => checkKey).sort();
}
const dailyCheck = (measured: number) => followSpend({ db, customerId, measured, now: new Date() });

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);
beforeEach(async () => {
  for (const table of ['madison_own_rules', 'madison_rules_setup', 'madison_state']) await pg.execute(sql.raw(`delete from ${table}`));
  vi.stubEnv('MADISON_MODE', 'cloud');
  const account = { platform: 'google', customerId, socialAccountId: 'a'.repeat(24), profileId: 'b'.repeat(24) };
  h.settings = { workspace: { id: 'acme' }, accounts: [{ ...account, currency: 'EUR', timeZone: 'Europe/Madrid' }] };
  Object.assign(h, { api, db });
  // Madison made the alerts from the settings of then, and noted what it wrote. Zernio gives every field, also the ones that nobody set.
  zernio.open = [];
  zernio.rules = madisonRules(configNow()).map((rule) => ({
    campaignIds: null,
    groups: null,
    ...(structuredClone(rule.body) as object),
    id: checkOf(rule),
    schedule: { everyMinutes: null, times: null, startsAt: null, endsAt: null, quietHours: null, ...rule.body.schedule },
    createdAt: MADE,
    lastRunAt: null,
    nextRunAt: null,
  })) as unknown as Rule[];
  const ruleChecks = Object.fromEntries(zernio.rules.map(({ id }) => [id, id]));
  await db.insert(madisonOwnRules).values({ workspaceId: 'acme', customerId, ruleChecks });
  await noteOwnAlerts(db, configNow());
});
afterEach(() => vi.unstubAllEnvs());

describe('a campaign that stops while its slower pace is told', () => {
  it('is one problem also when the daily check stored another usual spend a moment before', async () => {
    zernio.open = [SLOWER];
    expect(await hourlyCheck()).toEqual(['spend-pace']);
    const old = minimum(slower()).value;
    await dailyCheck(900);
    // The settings have the new limit, and the rule with the open alert keeps the old one.
    expect(wantedMinimum()).not.toBe(old);
    expect(minimum(slower()).value).toBe(old);
    zernio.open = [SLOWER, STOPPED];
    expect(await hourlyCheck()).toEqual(['zero-delivery']);
    // The impressions are back, and the pace is still slow.
    zernio.open = [SLOWER];
    expect(await hourlyCheck()).toEqual(['spend-pace']);
  });

  it('gets the new limit at the next daily check after the slower alert closed, and stays one problem', async () => {
    zernio.open = [SLOWER];
    await dailyCheck(900);
    zernio.open = [];
    await dailyCheck(900);
    expect(minimum(slower()).value).toBe(wantedMinimum());
    zernio.open = [SLOWER, STOPPED];
    expect(await hourlyCheck()).toEqual(['zero-delivery']);
  });

  it.each(['before', 'after'])('is two when a person changed the amount of the slower alert %s the daily check', async (when) => {
    const change = () => void (minimum(slower()).value = 77);
    if (when === 'before') change();
    zernio.open = [SLOWER];
    await dailyCheck(900);
    if (when === 'after') change();
    zernio.open = [SLOWER, STOPPED];
    expect(await hourlyCheck()).toEqual(['spend-pace', 'zero-delivery']);
    expect(minimum(slower()).value).toBe(77);
  });

  it('is two when nothing says that Madison wrote the older limits', async () => {
    minimum(slower()).value += 1;
    await pg.execute(sql.raw('delete from madison_state'));
    zernio.open = [SLOWER, STOPPED];
    expect(await hourlyCheck()).toEqual(['spend-pace', 'zero-delivery']);
  });
});
