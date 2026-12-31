// Zernio makes one of Madison's alerts, but its answer gets lost: what the next try does, and what the person reads. With the real sync and the
// real look for a name; only Zernio and the two tables are fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ZernioApi, ZernioApiError, type ZernioApiRequest } from '../../zernio-api/client';
import { madisonAccounts } from '../config';

interface Alert {
  id: string;
  name: string;
  enabled?: boolean;
}
interface Row {
  state: string;
  failures: number;
  nextTryAt: Date | null;
  lockedUntil: Date | null;
  made: number | null;
  problem: string | null;
}
const h = vi.hoisted(() => ({
  own: null as Record<string, string> | null,
  row: null as Row | null,
  /** On which login Madison looked last. */
  note: null as object | null,
  rules: [] as Alert[],
  automations: [] as Alert[],
  /** The create with this number gets no answer. `made`: Zernio made it all the same. */
  lost: null as { at: number; made: boolean } | null,
  creates: 0,
  /** What Madison asked Zernio for, by check. */
  asked: new Map<string, object>(),
}));
vi.mock('../../logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../../db', () => ({ getDb: () => ({}) }));
vi.mock('../workspace-exit/refuse-deleted', () => ({ refuseDeleted: vi.fn() }));
vi.mock('../services/update-own-alerts', () => ({ noteOwnAlerts: vi.fn() }));
vi.mock('../config', async (original) => ({ ...(await original<object>()), refreshAccounts: vi.fn() }));
vi.mock('../repositories/own-rules.repository', async (original) => ({
  ...(await original<object>()),
  findOwnRuleIds: async () => h.own,
  findOwnRules: async () => h.own && { ruleChecks: h.own, updatedAt: new Date() },
  insertOwnRuleIds: async (_db: unknown, { ruleIds }: { ruleIds: Record<string, string> }) => void (h.own ??= ruleIds),
  addOwnRuleId: async (_db: unknown, { ruleId, check }: { ruleId: string; check: string }) => void (h.own = { ...h.own, [ruleId]: check }),
}));
vi.mock('../repositories/sweeps.repository', () => ({ findStop: async () => null }));
vi.mock('../repositories/login-rules.repository', () => ({
  readLoginNote: async () => h.note,
  replaceLoginNote: async (_db: unknown, _account: unknown, { next }: { next: object }) => (h.note = next) !== null,
}));
vi.mock('../repositories/rules-setup.repository', () => ({
  MAKING_RULES: -1,
  findRulesSetup: async () => h.row,
  claimRulesSetup: async (_db: unknown, { trigger, now, holdMs }: { trigger: string; now: Date; holdMs: number }) => {
    if (trigger === 'retry' && h.row && !(h.row.nextTryAt && h.row.nextTryAt <= now)) return null;
    const until = new Date(now.getTime() + holdMs);
    h.row = { failures: 0, nextTryAt: null, made: 0, problem: null, ...h.row, state: 'making', lockedUntil: until };
    return { until, failures: h.row.failures };
  },
  holdRulesLonger: async () => true,
  markMakingRules: async () => {
    h.row!.made = -1;
    return true;
  },
  finishRulesSetup: async (_db: unknown, _lease: unknown, end: { made: number } | { problem: string; nextTryAt: Date | null }) => {
    h.row = {
      failures: 0,
      nextTryAt: null,
      problem: null,
      ...('problem' in end ? { made: h.row!.made } : {}),
      ...(end as { made: number }),
      state: 'problem' in end ? 'failed' : 'ready',
      lockedUntil: null,
    };
  },
}));
vi.mock('../repositories/check-save.repository', async (original) => ({
  ...(await original<object>()),
  isCheckSaveHeld: async () => false,
  readAskedRules: async () => new Map(h.asked),
  replaceAskedRule: async (_db: unknown, { check }: { check: string }, { next }: { next: object }) => h.asked.set(check, next) && next,
  endAskedRule: async (_db: unknown, { check }: { check: string }) => void h.asked.delete(check),
  noteMadeAlerts: async () => {},
  readRepairTries: async () => null,
  noteRepairTries: async () => {},
}));
vi.mock('../workspace-settings-write', async (original) => ({ ...(await original<object>()), readWorkspaceSettingsAgain: vi.fn() }));
vi.mock('../setup/setup-access', async (original) => ({
  ...(await original<object>()),
  chosenAccounts: () => [google],
  readOnlyReason: async () => null,
  seeConnection: async ({ config }: { config: object }) => config,
}));
vi.mock('../user-rules/zernio-rules-api', () => ({ ownRulesApis: () => ({ api: zernio, v2: zernio }) }));

const google = madisonAccounts().find(({ platform }) => platform === 'google')!;

function answer({ method, path, query, body }: ZernioApiRequest<unknown>): unknown {
  const kind = path.endsWith('/automations') ? 'automations' : 'rules';
  if (method === 'GET' && path.endsWith('/hourly-windows')) return { hourlyWindows: true };
  if (method === 'GET') return { [kind]: h[kind].slice(Number(query?.skip ?? 0)), nextCursor: null };
  if (method !== 'POST') throw new Error(`The fake Zernio has no ${method} ${path}`);
  const number = ++h.creates;
  const one = { filters: [], createdAt: new Date().toISOString(), ...(body as object), id: `new-${number}` } as unknown as Alert;
  if (number !== h.lost?.at || h.lost.made) h[kind].push(one);
  if (number === h.lost?.at) throw new ZernioApiError('no answer', 'timeout');
  return { [kind === 'rules' ? 'rule' : 'automation']: one };
}
const request = async <T>(call: ZernioApiRequest<T>): Promise<T> => call.schema.parse(answer(call as ZernioApiRequest<unknown>));
const zernio: ZernioApi = {
  request,
  get: (path, query, schema) => request({ method: 'GET', path, query, schema }),
  post: (path, body, schema) => request({ method: 'POST', path, body, schema }),
};

import { logger } from '../../logger';
import { retryMissingRules, startRulesAfterChoice } from '../setup/setup-rules';

const choose = async () => (await startRulesAfterChoice({ platform: 'google', customerId: google.customerId, picked: true }))?.done;
/** The hourly check, when the wait is over. */
const nextTry = () =>
  retryMissingRules({
    db: {} as never,
    log: { info: vi.fn(), warn: vi.fn() },
    clock: () => new Date(Date.now() + 10 * 60_000),
    isElsewhere: async () => false,
  });
const names = () => [...h.rules, ...h.automations].map(({ name }) => name).toSorted();
const start = () => {
  Object.assign(h, { own: null, row: null, note: null, rules: [], automations: [], lost: null, creates: 0, asked: new Map() });
};
/** The names of a whole set. */
let all: string[] = [];

beforeEach(async () => {
  vi.stubEnv('MADISON_MODE', 'cloud');
  start();
  await choose();
  all = names();
  expect(new Set(all).size).toBe(all.length);
  expect(all.length).toBeGreaterThan(3);
  start();
});
afterEach(() => vi.unstubAllEnvs());

describe.each([
  ['the first alert', 1],
  ['a later alert', 3],
])('the answer of %s gets lost in the cloud', (_name, at) => {
  it('asks the person for nothing, and the next try makes the rest when Zernio did not make it', async () => {
    h.lost = { at, made: false };
    await choose();
    expect(h.row).toMatchObject({ state: 'failed', nextTryAt: expect.any(Date) });
    expect(h.row!.problem).toMatch(/^Zernio did not confirm that it created ".+"\. Madison checks this by itself\.$/);
    h.lost = null;
    await nextTry();
    expect(h.row).toMatchObject({ state: 'ready' });
    expect(names()).toEqual(all);
  });

  it('makes no second one when it is there: the next try takes it and makes the rest', async () => {
    h.lost = { at, made: true };
    await choose();
    h.lost = null;
    const there = h.rules.at(-1)!;
    await nextTry();
    expect(h.row).toMatchObject({ state: 'ready', problem: null });
    expect(names()).toEqual(all);
    expect(Object.keys(h.own!)).toContain(there.id);
  });
});

describe('the answer gets lost in a self-hosted Madison', () => {
  beforeEach(() => vi.stubEnv('MADISON_MODE', ''));

  it('of the first alert: the next try looks for it, and makes the whole set when it is not there', async () => {
    h.lost = { at: 1, made: false };
    await choose();
    expect(h.row!.nextTryAt).toEqual(expect.any(Date));
    expect(h.row!.problem).toMatch(/^Zernio did not confirm that it created ".+"\. Madison checks this by itself\.$/);
    h.lost = null;
    await nextTry();
    expect(h.row).toMatchObject({ state: 'ready' });
    expect(names()).toEqual(all);
  });

  it('of the first alert, which is there: the next try makes no second one', async () => {
    h.lost = { at: 1, made: true };
    await choose();
    h.lost = null;
    await nextTry();
    expect(h.row).toMatchObject({ state: 'ready' });
    expect(names()).toEqual(all);
  });

  it('of a later alert: no next try comes, the page says to choose again, and nobody says to turn it off', async () => {
    h.lost = { at: 3, made: true };
    await choose();
    expect(h.row!.nextTryAt).toBeNull();
    expect(h.row!.problem).toMatch(/^Zernio did not confirm that it created ".+"\. Choose the ad account again to make the rest\.$/);
    expect(logger.warn).toHaveBeenLastCalledWith(expect.stringMatching(/sync-rules does the rest$/), expect.anything());
  });
});
