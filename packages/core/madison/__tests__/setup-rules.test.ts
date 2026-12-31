import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZernioApiError } from '../../zernio-api/client';
import { madisonAccounts, type MadisonConfig } from '../config';
import { UnconfirmedRuleError } from '../services/create-own-rule';

interface Row {
  state: 'making' | 'ready' | 'failed';
  failures: number;
  nextTryAt: Date | null;
  lockedUntil: Date | null;
  made: number | null;
  problem: string | null;
}
const h = vi.hoisted(() => ({
  accounts: [] as MadisonConfig[],
  refresh: vi.fn(),
  insert: vi.fn(),
  findRulesToAdopt: vi.fn(),
  hasNamed: vi.fn(),
  findOwnRuleIds: vi.fn(),
  sync: vi.fn(),
  readOnly: vi.fn(),
  seeConnection: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  claim: vi.fn(),
  finish: vi.fn(),
  find: vi.fn(),
  mark: vi.fn(),
  letGo: vi.fn(),
  saveHeld: vi.fn(),
  readAgain: vi.fn(),
  findStop: vi.fn(),
  rows: new Map<string, Row>(),
}));
vi.mock('../../logger', () => ({ logger: { info: h.info, warn: h.warn, error: h.error } }));
vi.mock('../../db', () => ({ getDb: () => ({ fake: 'db' }) }));
vi.mock('../config', async (original) => ({ ...(await original<typeof import('../config')>()), refreshAccounts: h.refresh }));
vi.mock('../repositories/own-rules.repository', async (original) => ({
  ...(await original<object>()),
  findOwnRuleIds: h.findOwnRuleIds,
  // No try was cut here: apps/scheduler/src/cloud/lost-alerts.test.ts.
  findOwnRules: async () => null,
  insertOwnRuleIds: h.insert,
}));
vi.mock('../repositories/rules-setup.repository', () => ({
  claimRulesSetup: h.claim,
  finishRulesSetup: h.finish,
  findRulesSetup: h.find,
  markMakingRules: h.mark,
  holdRulesLonger: async () => true,
  letRulesSetupGo: h.letGo,
  MAKING_RULES: -1,
}));
vi.mock('../repositories/check-save.repository', async (original) => ({
  ...(await original<object>()),
  isCheckSaveHeld: h.saveHeld,
  readRepairTries: async () => null,
  noteRepairTries: async () => {},
}));
vi.mock('../workspace-settings-write', async (original) => ({ ...(await original<object>()), readWorkspaceSettingsAgain: h.readAgain }));
// The look at a login has its own tests, with a database (apps/scheduler/src/cloud/login-rules.test.ts). Here nobody chose another one.
vi.mock('../repositories/sweeps.repository', () => ({ findStop: h.findStop }));
vi.mock('../repositories/login-rules.repository', () => ({ readLoginNote: async () => null, replaceLoginNote: async () => true }));
vi.mock('../setup/login-rules', () => ({
  isOpen: () => false,
  isOfAnother: () => false,
  lookEnded: () => ({}),
  startLook: () => ({}),
  lookAtLogin: vi.fn(),
  makeOnLogin: vi.fn(),
}));
vi.mock('../services/read-own-rules', () => ({ findRulesToAdopt: h.findRulesToAdopt, ruleWithMadisonName: h.hasNamed }));
vi.mock('../services/sync-rules', () => ({ syncAccountRules: h.sync }));
vi.mock('../user-rules/zernio-rules-api', () => ({ ownRulesApis: () => ({ api: { fake: 'api' }, v2: { fake: 'v2' } }) }));
vi.mock('../setup/setup-access', () => ({
  chosenAccounts: () => h.accounts,
  readOnlyReason: h.readOnly,
  seeConnection: h.seeConnection,
  textOf: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  problemOf: (_error: unknown, otherwise = 'Known words of a failure.') => otherwise,
}));

import type { RulesLease } from '../repositories/rules-setup.repository';
import { type RulesOrder, setCloudRulesQueue } from '../setup/rules-queue';
import {
  adoptRulesAfterChoice,
  nextTryAfter,
  readRulesStatus,
  retryMissingRules,
  retryWaits,
  startRulesAfterChoice,
} from '../setup/setup-rules';

const google = madisonAccounts().find(({ platform }) => platform === 'google')!;
const meta = madisonAccounts().find(({ platform }) => platform === 'meta')!;
const ids = { 'r-1': 'check' };
const missingTable = () => Object.assign(new Error('relation "madison_rules_setup" does not exist'), { code: '42P01' });

/** The table, with the same rules as the SQL of the repository: one run holds a row; a retry takes only a failed row whose wait is over. */
function fakeTable() {
  h.rows.clear();
  h.claim.mockImplementation(
    async (
      _db: unknown,
      {
        workspaceId,
        customerId,
        trigger,
        now,
        holdMs,
        takesOlderTries,
      }: { workspaceId: string; customerId: string; trigger: string; now: Date; holdMs: number; takesOlderTries?: boolean },
    ) => {
      const row = h.rows.get(customerId);
      const free = !row?.lockedUntil || row.lockedUntil < now;
      const due =
        !row ||
        row.state === 'making' ||
        (row.state === 'failed' && row.nextTryAt !== null && row.nextTryAt <= now) ||
        (takesOlderTries === true && row.state === 'failed' && row.made === null);
      if (row && (!free || (trigger === 'retry' && !due))) return null;
      const until = new Date(now.getTime() + holdMs);
      const failures = trigger === 'choice' ? 0 : (row?.failures ?? 0);
      const made = !row ? 0 : row.made === null || row.made === -1 ? row.made : 0;
      h.rows.set(customerId, { nextTryAt: null, problem: null, ...row, made, state: 'making', lockedUntil: until, failures });
      return { workspaceId, customerId, until, failures };
    },
  );
  h.finish.mockImplementation(async (_db: unknown, lease: RulesLease, outcome: { made: number } | { problem: string; nextTryAt: Date }) => {
    const row = h.rows.get(lease.customerId);
    if (row?.lockedUntil?.getTime() !== lease.until.getTime()) return;
    const failed = 'problem' in outcome;
    h.rows.set(lease.customerId, {
      state: failed ? 'failed' : 'ready',
      failures: failed ? lease.failures + 1 : 0,
      nextTryAt: failed ? outcome.nextTryAt : null,
      lockedUntil: null,
      made: failed ? (row.made ?? -1) : outcome.made,
      problem: failed ? outcome.problem : null,
    });
  });
  h.find.mockImplementation(async (_db: unknown, { customerId }: { customerId: string }) => h.rows.get(customerId) ?? null);
  h.mark.mockImplementation(async (_db: unknown, lease: RulesLease) => {
    const row = h.rows.get(lease.customerId);
    if (row?.lockedUntil?.getTime() !== lease.until.getTime()) return false;
    row.made = -1;
    return true;
  });
  h.letGo.mockImplementation(async (_db: unknown, lease: RulesLease, until: Date) => {
    h.rows.get(lease.customerId)!.lockedUntil = until;
  });
  h.saveHeld.mockResolvedValue(false);
}

beforeEach(() => {
  vi.resetAllMocks();
  fakeTable();
  h.accounts = [google, meta];
  h.findStop.mockResolvedValue(null);
  h.findOwnRuleIds.mockResolvedValue(ids);
  h.readOnly.mockResolvedValue(null);
  h.sync.mockResolvedValue(undefined);
  h.hasNamed.mockResolvedValue(null);
  h.seeConnection.mockImplementation(async ({ config }: { config: MadisonConfig }) => config);
  vi.stubEnv('ZERNIO_API_KEY', 'sk_fake_key');
});

afterEach(() => vi.unstubAllEnvs());

const BUSY = 'Zernio was busy, so Madison could not finish the alerts.';
const AGAIN = 'Madison tries again by itself.';

describe('adoptRulesAfterChoice', () => {
  beforeEach(() => h.findOwnRuleIds.mockResolvedValue(null));

  it("has the account read again, and stores the rules with Madison's names as its own, for the account of the choice", async () => {
    h.findRulesToAdopt.mockResolvedValue(ids);
    await adoptRulesAfterChoice({ platform: 'meta', customerId: meta.customerId });
    expect(h.refresh).toHaveBeenCalledOnce();
    expect(h.findRulesToAdopt).toHaveBeenCalledWith(expect.objectContaining({ config: meta, client: { fake: 'api' } }));
    expect(h.insert).toHaveBeenCalledWith({ fake: 'db' }, { workspaceId: meta.workspaceId, customerId: meta.customerId, ruleIds: ids });
  });
  it('stores nothing when the list has no rule of Madison: an empty list may be a key that cannot see them, and an empty row would make the next update create every rule twice', async () => {
    h.findRulesToAdopt.mockResolvedValue({});
    await adoptRulesAfterChoice({ platform: 'google', customerId: google.customerId });
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.warn).not.toHaveBeenCalled();
  });
  it('leaves a row that is there as it is, and asks Zernio nothing', async () => {
    h.findOwnRuleIds.mockResolvedValue(ids);
    await adoptRulesAfterChoice({ platform: 'google', customerId: google.customerId });
    expect(h.findRulesToAdopt).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
  });
  it('never throws: a failed read is one line in the log', async () => {
    h.findRulesToAdopt.mockRejectedValue(new Error('Zernio did not answer'));
    await expect(adoptRulesAfterChoice({ platform: 'google', customerId: google.customerId })).resolves.toBeUndefined();
    expect(h.warn).toHaveBeenCalledOnce();
    expect(h.warn.mock.calls[0][0]).toContain('next hourly run');
    expect(h.insert).not.toHaveBeenCalled();
  });
  it('does not hold the choice back when Zernio is slow', async () => {
    vi.useFakeTimers();
    try {
      h.findRulesToAdopt.mockReturnValue(new Promise(() => undefined));
      const done = adoptRulesAfterChoice({ platform: 'google', customerId: google.customerId });
      await vi.advanceTimersByTimeAsync(20_000);
      await expect(done).resolves.toBeUndefined();
      expect(h.warn).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
  it('never throws when the account is not in the settings yet or the settings cannot be read', async () => {
    h.accounts = [];
    await expect(adoptRulesAfterChoice({ platform: 'google', customerId: '999' })).resolves.toBeUndefined();
    h.refresh.mockImplementation(() => {
      throw new Error('wrong madison.yaml');
    });
    await expect(adoptRulesAfterChoice({ platform: 'google', customerId: '999' })).resolves.toBeUndefined();
    expect(h.findRulesToAdopt).not.toHaveBeenCalled();
    expect(h.warn).toHaveBeenCalledTimes(2);
  });
});

/** The sync of the fake makes 3 rules, whose ids are stored as Madison's. */
const syncMakes = () =>
  h.sync.mockImplementation(async () => {
    h.findOwnRuleIds.mockResolvedValue({ 'r-1': 'a', 'r-2': 'b', 'r-3': 'c' });
  });
const lines = (spy: typeof h.info) => spy.mock.calls.map(([message]) => String(message));
const start = async (account: MadisonConfig, picked = false) => {
  const started = await startRulesAfterChoice({ platform: account.platform, customerId: account.customerId, picked });
  await started?.done;
  return started;
};

describe('startRulesAfterChoice', () => {
  beforeEach(() => {
    h.findOwnRuleIds.mockResolvedValue(null);
    h.findRulesToAdopt.mockResolvedValue({});
    syncMakes();
  });

  it('makes the rules once, with the same sync as `sync-rules --apply`, and stores that they are ready', async () => {
    await start(google);
    expect(h.seeConnection).toHaveBeenCalledWith({ config: google, v2: expect.objectContaining({ fake: 'v2' }) });
    expect(h.sync).toHaveBeenCalledOnce();
    expect(h.sync).toHaveBeenCalledWith(expect.objectContaining({ config: google, dryRun: false, db: { fake: 'db' } }));
    expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 3, lockedUntil: null, failures: 0 });
    expect(lines(h.info)).toContain(`Madison's rules for google account ${google.customerId}: made 3`);
  });
  it('holds the ad account before it answers, so the page shows "making" at once, and the try goes on after the answer', async () => {
    let finish!: () => void;
    h.sync.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    const started = await startRulesAfterChoice({ platform: 'google', customerId: google.customerId });
    expect(h.rows.get(google.customerId)?.state).toBe('making');
    await vi.waitFor(() => expect(h.sync).toHaveBeenCalledOnce());
    finish();
    await started?.done;
    expect(h.rows.get(google.customerId)?.state).toBe('ready');
  });
  it('is locked for each ad account: a second choice during a try starts nothing, and the other platform goes on', async () => {
    let finish!: () => void;
    h.sync.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    const first = await startRulesAfterChoice({ platform: 'google', customerId: google.customerId });
    expect(await startRulesAfterChoice({ platform: 'google', customerId: google.customerId })).toBeNull();
    await start(meta);
    finish();
    await first?.done;
    expect(h.sync).toHaveBeenCalledTimes(2);
    expect(h.sync.mock.calls.map(([context]) => (context as { config: MadisonConfig }).config.platform).sort()).toEqual(['google', 'meta']);
  });
  it('makes nothing, and says ready, when Madison knows its rules on the ad account: stored ids, or rules that the hourly run takes as its own', async () => {
    h.findOwnRuleIds.mockResolvedValue(ids);
    await start(google);
    expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 0 });
    h.findOwnRuleIds.mockResolvedValue(null);
    h.findRulesToAdopt.mockResolvedValue({ 'r-9': 'x' });
    await start(google);
    expect(h.sync).not.toHaveBeenCalled();
    expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 0 });
    expect(lines(h.info)).toContain(`Madison's rules for google account ${google.customerId}: made 0 (they were there already)`);
  });
  it.each([
    ['no row', null],
    ['an empty row, as a sync leaves it when its first create had no answer', {}],
  ])(
    'makes nothing, and never says ready, when a rule has one of its names that Madison does not know as its own (%s): a person must look',
    async (_name, row) => {
      h.findOwnRuleIds.mockResolvedValue(row);
      h.hasNamed.mockResolvedValue('Madison: Google zero-delivery');
      await start(google);
      expect(h.sync).not.toHaveBeenCalled();
      expect(h.rows.get(google.customerId)).toMatchObject({
        state: 'failed',
        nextTryAt: null,
        problem: expect.stringContaining(
          '"Madison: Google zero-delivery". If nobody in your team made it, another Madison may use it. Do not delete it: rename it there, then choose the ad account again.',
        ),
      });
      expect(lines(h.warn).at(-1)).toMatch(/: failed: .*; no next try: a person must look$/);
      // The scheduler does not take it again.
      h.claim.mockClear();
      await retryMissingRules({
        db: { fake: 'db' } as never,
        log: { info: vi.fn(), warn: vi.fn() },
        clock: () => new Date(Date.now() + 86_400_000),
      });
      expect(h.claim).toHaveBeenCalled();
      expect(await h.claim.mock.results[0].value).toBeNull();
      expect(h.sync).not.toHaveBeenCalled();
    },
  );
  it('never throws when how the try ended cannot be stored: the hold ends, and the scheduler tries again then', async () => {
    h.finish.mockRejectedValueOnce(new Error('connection lost'));
    await expect(start(google)).resolves.not.toBeNull();
    expect(lines(h.warn)).toContain(`Madison's rules for google account ${google.customerId}: how the try ended is not stored`);
  });
  it('makes nothing when the key cannot see the connection: an empty list may be a key that sees no rule', async () => {
    h.seeConnection.mockRejectedValueOnce(new ZernioApiError('404 not found', 'http', { status: 404 }));
    await start(google);
    expect(h.findRulesToAdopt).not.toHaveBeenCalled();
    expect(h.sync).not.toHaveBeenCalled();
    expect(h.rows.get(google.customerId)).toMatchObject({ state: 'failed', failures: 1, problem: expect.any(String) });
  });
  it('makes nothing with a key that may not change rules, and says why', async () => {
    h.readOnly.mockResolvedValue('This Zernio key can only read.');
    await start(google);
    expect(h.sync).not.toHaveBeenCalled();
    expect(h.rows.get(google.customerId)).toMatchObject({ state: 'failed', problem: 'This Zernio key can only read.' });
  });
  it("logs Zernio's own message and the next try, and tells the person in plain words without Zernio's detail", async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-16T10:00:00.000Z') });
    try {
      h.sync.mockRejectedValueOnce(new Error('POST /api/v1/ads/rules: 500 with a secret detail'));
      await start(google);
    } finally {
      vi.useRealTimers();
    }
    const row = h.rows.get(google.customerId)!;
    expect(row).toMatchObject({ state: 'failed', failures: 1, nextTryAt: new Date('2026-12-16T10:05:00.000Z') });
    expect(row.problem).toBe('Madison could not finish the alerts. Madison tries again by itself.');
    expect(lines(h.warn)).toContain(
      `Madison's rules for google account ${google.customerId}: failed: POST /api/v1/ads/rules: 500 with a secret detail; next try at 2026-12-16T10:05:00.000Z`,
    );
  });
  it('does not promise a new try when the failed try made some rules: a new try would make nothing, and sync-rules does the rest', async () => {
    h.sync.mockImplementation(async () => {
      h.findOwnRuleIds.mockResolvedValue({ 'r-1': 'a' });
      throw new Error('POST /api/v1/ads/rules: 500');
    });
    await start(google);
    expect(h.rows.get(google.customerId)).toMatchObject({
      state: 'failed',
      nextTryAt: null,
      problem: 'Madison could not finish the alerts. Choose the ad account again to make the rest.',
    });
    expect(lines(h.warn)).toContain(
      `Madison's rules for google account ${google.customerId}: failed: POST /api/v1/ads/rules: 500; no next try: some of them are made, and sync-rules does the rest`,
    );
    expect(await readRulesStatus()).toEqual([expect.objectContaining({ platform: 'google', state: 'failed', nextTryAt: null })]);
    // The scheduler sees a rule of Madison on the ad account, and leaves it.
    h.claim.mockClear();
    await retryMissingRules({ db: { fake: 'db' } as never, log: { info: vi.fn(), warn: vi.fn() } });
    expect(h.claim).not.toHaveBeenCalled();
  });
  it('leaves an ad account alone whose checks are stopped, and takes the next one', async () => {
    h.findOwnRuleIds.mockResolvedValue(null);
    h.findStop.mockImplementation(async (_db: unknown, { customerId }: MadisonConfig) =>
      customerId === google.customerId ? { since: '2026-10-06T08:00:00.000Z' } : null,
    );
    await retryMissingRules({ db: { fake: 'db' } as never, log: { info: vi.fn(), warn: vi.fn() } });
    expect(h.claim.mock.calls.map(([, { customerId }]) => customerId)).toEqual([meta.customerId]);
  });
  it('makes the rest of a first set that stopped when the person chooses the ad account again, with creates only, and not before', async () => {
    h.sync.mockImplementationOnce(async () => {
      h.findOwnRuleIds.mockResolvedValue({ 'r-1': 'a' });
      throw new Error('POST /api/v1/ads/rules: 500');
    });
    await start(google, true);
    h.sync.mockClear();
    // An owner gave Madison a right at Zernio, or the hourly run came: nobody chose, and sync-rules may be at work.
    h.sync.mockRejectedValue(new Error('nobody chose'));
    await retryMissingRules({ db: { fake: 'db' } as never, log: { info: vi.fn(), warn: vi.fn() } });
    expect(h.sync).not.toHaveBeenCalled();
    h.sync.mockReset();
    syncMakes();
    await start(google, true);
    expect(h.sync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ onlyNew: true, confirmRewrite: expect.any(Function) }));
    const { confirmRewrite } = (h.sync.mock.lastCall as unknown as [{ confirmRewrite: () => Promise<boolean> }])[0];
    expect(await confirmRewrite()).toBe(false);
    expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 3, problem: null });
  });
  it('makes the rest also when the process stopped in the middle', async () => {
    h.findOwnRuleIds.mockResolvedValue({ 'r-1': 'a' });
    h.rows.set(google.customerId, {
      state: 'making',
      failures: 0,
      nextTryAt: null,
      lockedUntil: new Date(Date.now() - 1000),
      made: -1,
      problem: null,
    });
    await start(google, true);
    expect(h.sync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ onlyNew: true }));
    expect(h.rows.get(google.customerId)?.state).toBe('ready');
  });
  it('makes nothing after a set that was made, or that sync-rules made: a person may have deleted a rule since', async () => {
    h.findOwnRuleIds.mockResolvedValue({ 'r-1': 'a' });
    await start(google, true);
    await start(google, true);
    expect(h.sync).not.toHaveBeenCalled();
    expect(h.rows.get(google.customerId)?.state).toBe('ready');
  });
  it('makes no rest without a choice, and promises none where no set was begun', async () => {
    h.findOwnRuleIds.mockResolvedValue({ 'r-1': 'a' });
    h.rows.set(google.customerId, { state: 'failed', failures: 1, nextTryAt: null, lockedUntil: null, made: -1, problem: 'x' });
    await start(google);
    expect(h.sync).not.toHaveBeenCalled();
    h.rows.delete(google.customerId);
    h.seeConnection.mockRejectedValueOnce(new Error('busy'));
    await start(google, true);
    expect(h.rows.get(google.customerId)?.problem).toContain('The self-hosting guide has the command that makes the rest');
  });
  it('names a rule that Zernio may have made with no id stored', async () => {
    h.sync.mockRejectedValueOnce(new UnconfirmedRuleError('Zernio did not confirm that it created "3 - Clicks"'));
    await start(google);
    expect(h.rows.get(google.customerId)?.problem).toContain('Zernio did not confirm that it created "3 - Clicks".');
  });
  it('says that Zernio is busy', async () => {
    h.sync.mockRejectedValueOnce(new ZernioApiError('429 slow down', 'rate-limited', { status: 429 }));
    await start(google);
    expect(h.rows.get(google.customerId)?.problem).toBe(`${BUSY} ${AGAIN}`);
  });
  it('says the same when Zernio is busy at the first read, and names another failure of that read', async () => {
    h.seeConnection.mockRejectedValueOnce(new ZernioApiError('429 slow down', 'rate-limited', { status: 429 }));
    await start(google);
    expect(h.rows.get(google.customerId)?.problem).toBe(`${BUSY} ${AGAIN}`);
    h.seeConnection.mockRejectedValueOnce(new ZernioApiError('500', 'http', { status: 500 }));
    await start(google);
    expect(h.rows.get(google.customerId)?.problem).toBe(`Madison could not read the rules of this ad account in Zernio. ${AGAIN}`);
  });
  it('promises no new try when Zernio was busy after some alerts: the choice makes the rest', async () => {
    h.sync.mockImplementationOnce(async () => {
      h.findOwnRuleIds.mockResolvedValue({ 'r-1': 'a' });
      throw new ZernioApiError('429 slow down', 'rate-limited', { status: 429 });
    });
    await start(google);
    expect(h.rows.get(google.customerId)).toMatchObject({
      nextTryAt: null,
      problem: `${BUSY} Choose the ad account again to make the rest.`,
    });
  });
  it.each([
    [401, 'Madison could not finish the alerts. Known words of a failure.'],
    [403, 'Madison could not finish the alerts. Zernio does not let Madison make alerts on this ad account.'],
  ])('says what is wrong when Zernio refuses with %s, and not that a new try helps', async (status, problem) => {
    h.sync.mockRejectedValueOnce(new ZernioApiError(String(status), 'http', { status }));
    await start(google);
    expect(h.rows.get(google.customerId)?.problem).toBe(problem);
  });
  it('never throws: an ad account that is not in the settings, or a database that does not answer, is one line in the log', async () => {
    h.accounts = [];
    expect(await startRulesAfterChoice({ platform: 'google', customerId: google.customerId })).toBeNull();
    h.accounts = [google];
    h.claim.mockRejectedValueOnce(new Error('connection refused'));
    expect(await startRulesAfterChoice({ platform: 'google', customerId: google.customerId })).toBeNull();
    expect(h.warn).toHaveBeenCalledTimes(2);
    expect(h.sync).not.toHaveBeenCalled();
  });
  it('a new choice starts the waits again', async () => {
    h.rows.set(google.customerId, {
      state: 'failed',
      failures: 3,
      nextTryAt: new Date(Date.now() + 3_600_000),
      lockedUntil: null,
      made: null,
      problem: 'x',
    });
    await start(google);
    expect(h.sync).toHaveBeenCalledOnce();
    expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', failures: 0 });
  });
});

describe('startRulesAfterChoice for an ad account that the person picked', () => {
  beforeEach(() => {
    h.findOwnRuleIds.mockResolvedValue(null);
    h.findRulesToAdopt.mockResolvedValue({});
    syncMakes();
  });
  const pick = () => startRulesAfterChoice({ platform: 'google', customerId: google.customerId, picked: true });

  it('answers before the read of the rules that are there ended, and makes the rules only after that read', async () => {
    let answer!: (ids: object) => void;
    h.findRulesToAdopt.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const started = await pick();
    expect(h.rows.get(google.customerId)?.state).toBe('making');
    await vi.waitFor(() => expect(h.findRulesToAdopt).toHaveBeenCalledOnce());
    expect(h.readOnly).not.toHaveBeenCalled();
    answer({});
    await started?.done;
    expect(h.sync).toHaveBeenCalledOnce();
    expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 3 });
  });
  it('makes the rules also after a read that failed', async () => {
    h.findRulesToAdopt.mockRejectedValueOnce(new Error('Zernio did not answer'));
    await (
      await pick()
    )?.done;
    expect(h.sync).toHaveBeenCalledOnce();
  });
  it('finishes a set left part made also when the read of its ids fails once', async () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    h.rows.set(google.customerId, { state: 'failed', failures: 1, nextTryAt: null, lockedUntil: null, made: -1, problem: 'x' });
    // The adoption reads them, then the question of a part-made set, then the try.
    h.findOwnRuleIds.mockResolvedValue(ids).mockResolvedValueOnce(ids).mockRejectedValueOnce(new Error('the connection was cut'));
    await (
      await pick()
    )?.done;
    expect(h.sync).toHaveBeenCalledOnce();
    expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 3 });
  });
  it('takes the rules that are there as its own also when another try holds the ad account', async () => {
    h.claim.mockResolvedValueOnce(null);
    h.findRulesToAdopt.mockResolvedValue(ids);
    await (
      await pick()
    )?.done;
    expect(h.insert).toHaveBeenCalledOnce();
    expect(h.sync).not.toHaveBeenCalled();
  });
});

describe('startRulesAfterChoice with a queue (the cloud)', () => {
  const orders: RulesOrder[] = [];
  beforeEach(() => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    orders.length = 0;
    h.findOwnRuleIds.mockResolvedValue(null);
    h.findRulesToAdopt.mockResolvedValue({});
    syncMakes();
    setCloudRulesQueue(async (order) => void orders.push(order));
  });
  afterEach(() => setCloudRulesQueue(null));
  const press = (over: object = {}) => startRulesAfterChoice({ platform: 'google', customerId: google.customerId, ...over });

  it('sends one order, asks Zernio nothing itself, and the row says "making" while nobody holds it', async () => {
    const started = await press({ picked: true, isNew: true });
    await started?.done;
    expect(started?.ordered).toBe(true);
    const { workspaceId, customerId } = google;
    expect(orders).toEqual([
      { v: 1, make: 'rules', workspaceId, customerId, at: expect.any(String), picked: true, usualOn: null, isNew: true, check: false },
    ]);
    expect([h.findRulesToAdopt, h.readOnly, h.sync].map((call) => call.mock.calls.length)).toEqual([0, 0, 0]);
    const row = h.rows.get(customerId)!;
    expect(row.state).toBe('making');
    expect(row.lockedUntil!.getTime()).toBeLessThan(Date.now());
  });
  it('sends the order also while another try holds the ad account, and leaves that try its row', async () => {
    const until = new Date(Date.now() + 60_000);
    h.rows.set(google.customerId, { state: 'making', failures: 0, nextTryAt: null, lockedUntil: until, made: -1, problem: null });
    expect((await press({ check: true }))?.ordered).toBe(true);
    expect(orders).toEqual([expect.objectContaining({ picked: false, check: true })]);
    expect(h.rows.get(google.customerId)?.lockedUntil).toEqual(until);
  });
  it('makes the rules in this process when the order does not reach the queue', async () => {
    setCloudRulesQueue(async () => {
      throw new Error('the queue does not answer');
    });
    const started = await press();
    expect(started?.ordered).toBeUndefined();
    await started?.done;
    expect(h.sync).toHaveBeenCalledOnce();
    expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 3 });
  });
  it('leaves the rules of a lost order to the next hourly check, which does not wait for the end of a hold', async () => {
    await press();
    await retryMissingRules({ db: { fake: 'db' } as never, log: { info: vi.fn(), warn: vi.fn() }, accounts: [google] });
    expect(h.sync).toHaveBeenCalledOnce();
    expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 3 });
  });
});

describe('retryMissingRules', () => {
  const log = { info: vi.fn(), warn: vi.fn() };
  const at = (minutes: number) => new Date(Date.parse('2026-12-16T10:00:00.000Z') + minutes * 60_000);
  /** A run of the scheduler at that time. The time of a failed try is the same. */
  const runAt = async (minutes: number) => {
    vi.setSystemTime(at(minutes));
    await retryMissingRules({ db: { fake: 'db' } as never, log });
  };

  beforeEach(() => {
    log.info.mockReset();
    log.warn.mockReset();
    h.findOwnRuleIds.mockResolvedValue(null);
    h.findRulesToAdopt.mockResolvedValue({});
    h.accounts = [google];
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => vi.useRealTimers());

  it('asks Zernio nothing for an ad account with stored rules of Madison', async () => {
    h.findOwnRuleIds.mockResolvedValue(ids);
    await runAt(0);
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.readOnly).not.toHaveBeenCalled();
  });
  it('tries only the ad accounts it is given, when it is given some (the cloud passes the one of its sweep)', async () => {
    syncMakes();
    h.accounts = [];
    await retryMissingRules({ db: { fake: 'db' } as never, log, accounts: [google] });
    expect(h.sync).toHaveBeenCalledOnce();
    expect(lines(log.info)).toContain(`Madison's rules for google account ${google.customerId}: made 3`);
    h.accounts = [google];
    await retryMissingRules({ db: { fake: 'db' } as never, log, accounts: [] });
    expect(h.sync).toHaveBeenCalledOnce();
  });
  describe('in the cloud, which has no sync-rules', () => {
    beforeEach(() => vi.stubEnv('MADISON_MODE', 'cloud'));
    const partMade = { 'r-1': 'a' };
    /** A row of a try of Madison's own; `made: -1`: it began to make rules. */
    const rowOf = (state: Row['state'], made: number | null, nextTryAt: Date | null = null): Row => ({
      state,
      failures: state === 'failed' ? 1 : 0,
      nextTryAt,
      lockedUntil: state === 'making' ? at(-1) : null,
      made,
      problem: state === 'failed' ? 'x' : null,
    });

    it('asks Zernio nothing while Madison still may only read there, and tries at once when that changed', async () => {
      const only = 'Madison may only read in Zernio.';
      h.readOnly.mockResolvedValue(only);
      h.rows.set(google.customerId, { ...rowOf('failed', 0, at(-60)), problem: only });
      await runAt(0);
      expect([h.claim, h.sync, h.seeConnection].map((call) => call.mock.calls.length)).toEqual([0, 0, 0]);
      // The time of the last wait is over, and says nothing to a person.
      vi.stubEnv('MADISON_MODE', '');
      expect((await readRulesStatus()).find(({ customerId }) => customerId === google.customerId)).toMatchObject({
        nextTryAt: null,
        problem: only,
      });
      vi.stubEnv('MADISON_MODE', 'cloud');
      h.readOnly.mockResolvedValue(null);
      syncMakes();
      await runAt(60);
      expect(h.sync).toHaveBeenCalledOnce();
      expect(h.rows.get(google.customerId)?.state).toBe('ready');
    });
    it('says that the alerts are there when Madison knows them all, also while it may only read, with no call to Zernio', async () => {
      const only = 'Madison may only read in Zernio.';
      h.readOnly.mockResolvedValue(only);
      h.findOwnRuleIds.mockResolvedValue(partMade);
      // Rules that Madison knew by name before the choice, which failed before it made one.
      h.rows.set(google.customerId, { ...rowOf('failed', 0, at(-60)), problem: only });
      await runAt(0);
      expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 0, problem: null });
      expect([h.sync, h.seeConnection].map((call) => call.mock.calls.length)).toEqual([0, 0]);
      // A set that is part made waits for the right.
      h.claim.mockClear();
      h.rows.set(google.customerId, { ...rowOf('failed', -1, at(-60)), problem: only });
      await runAt(60);
      expect(h.claim).not.toHaveBeenCalled();
      expect(h.rows.get(google.customerId)?.state).toBe('failed');
    });
    it('tries again after another failure, and takes no row for alerts that are there', async () => {
      h.readOnly.mockResolvedValue(null);
      syncMakes();
      h.rows.set(google.customerId, rowOf('ready', 3));
      await runAt(0);
      expect(h.claim).not.toHaveBeenCalled();
      h.rows.set(google.customerId, { ...rowOf('failed', 0, at(-1)), problem: 'Zernio did not answer in time.' });
      await runAt(0);
      expect(h.sync).toHaveBeenCalledOnce();
    });
    it('finishes a set that a stopped try left part made, with creates only: every rewrite of a known rule is declined', async () => {
      h.findOwnRuleIds.mockResolvedValue(partMade);
      h.rows.set(google.customerId, rowOf('making', -1));
      syncMakes();
      await runAt(0);
      expect(h.sync).toHaveBeenCalledOnce();
      const [{ confirmRewrite }] = h.sync.mock.calls[0];
      expect(await confirmRewrite(['google: update a rule'])).toBe(false);
      expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 3 });
      await runAt(60);
      expect(h.sync).toHaveBeenCalledOnce();
    });
    it("stops for good, with no copy made, when a rule with one of Madison's names is there that it does not know by id", async () => {
      h.findOwnRuleIds.mockResolvedValue(partMade);
      h.rows.set(google.customerId, rowOf('making', -1));
      h.hasNamed.mockResolvedValue('Madison: Google zero-delivery');
      await runAt(0);
      expect(h.hasNamed).toHaveBeenCalledWith(expect.objectContaining({ config: google, known: new Set(['r-1']) }));
      expect(h.sync).not.toHaveBeenCalled();
      expect(h.rows.get(google.customerId)).toMatchObject({ state: 'failed', nextTryAt: null, made: -1 });
      expect(h.rows.get(google.customerId)?.problem).toContain(
        '"Madison: Google zero-delivery". If nobody in your team made it, another Madison may use it. Do not delete it: rename it there, then choose the ad account again.',
      );
      await runAt(400);
      expect(h.sync).not.toHaveBeenCalled();
      // The person deleted the copy, and chooses the ad account again: the set is finished.
      vi.useRealTimers();
      h.hasNamed.mockResolvedValue(null);
      syncMakes();
      await start(google);
      expect(h.sync).toHaveBeenCalledOnce();
      expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 3 });
    });
    it('a choice makes no rule on an ad account whose rules it knows, when no try of its own began to make rules', async () => {
      vi.useRealTimers();
      h.findOwnRuleIds.mockResolvedValue(partMade);
      // Adopted with its rules (no row), made before with a rule deleted since (`ready`), or a try of this version that stopped or
      // failed before it made a rule (`made` 0, also on rules adopted since): the try finds the rules, and is done.
      for (const row of [null, rowOf('ready', 3), rowOf('making', 0), rowOf('failed', 0)]) {
        if (row) h.rows.set(google.customerId, row);
        else h.rows.delete(google.customerId);
        await start(google);
        expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 0 });
      }
      expect(h.sync).not.toHaveBeenCalled();
      expect(h.mark).not.toHaveBeenCalled();
    });
    it('the hourly try on rules adopted with no row of their own makes the row ready, with no call to Zernio, once', async () => {
      h.findOwnRuleIds.mockResolvedValue(partMade);
      await runAt(0);
      expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 0 });
      expect(h.readOnly).not.toHaveBeenCalled();
      expect(h.seeConnection).not.toHaveBeenCalled();
      expect(h.sync).not.toHaveBeenCalled();
      // The next hour it does not ask for the row again: it is ready.
      await runAt(60);
      expect(h.claim).toHaveBeenCalledOnce();
      expect(h.finish).toHaveBeenCalledOnce();
    });
    it('makes nothing when another run took the row before the first rule, and leaves that run its row', async () => {
      h.findOwnRuleIds.mockResolvedValue(null);
      const other = { ...rowOf('making', 0), lockedUntil: at(30) };
      h.readOnly.mockImplementation(async () => {
        h.rows.set(google.customerId, other);
        return null;
      });
      await runAt(0);
      expect(h.sync).not.toHaveBeenCalled();
      expect(h.rows.get(google.customerId)).toEqual(other);
      expect(lines(log.warn)).toEqual([
        `Madison's rules for google account ${google.customerId}: stopped: it holds the ad account no more`,
      ]);
    });
    it('finishes a set that an earlier version left part made (made is null), also a failed one with no next try, once', async () => {
      h.findOwnRuleIds.mockResolvedValue(partMade);
      for (const row of [rowOf('making', null), rowOf('failed', null), rowOf('failed', null, at(30))]) {
        h.rows.set(google.customerId, row);
        h.sync.mockReset();
        syncMakes();
        await runAt(0);
        expect(h.sync).toHaveBeenCalledOnce();
        expect(await h.sync.mock.calls[0][0].confirmRewrite(['google: update a rule'])).toBe(false);
        expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 3 });
        h.findOwnRuleIds.mockResolvedValue(partMade);
      }
      // Self-hosted takes no such row: sync-rules does the rest there.
      vi.stubEnv('MADISON_MODE', '');
      h.sync.mockReset();
      h.rows.set(google.customerId, rowOf('failed', null));
      await runAt(60);
      expect(h.sync).not.toHaveBeenCalled();
    });
    it('a failed try of an earlier version that fails again for good is not taken again every hour', async () => {
      h.findOwnRuleIds.mockResolvedValue(partMade);
      h.rows.set(google.customerId, rowOf('failed', null));
      h.hasNamed.mockResolvedValue('Madison: Google zero-delivery');
      await runAt(0);
      expect(h.rows.get(google.customerId)).toMatchObject({ state: 'failed', nextTryAt: null, made: -1 });
      await runAt(60);
      expect(h.hasNamed).toHaveBeenCalledOnce();
    });
    it('a try that fails before it makes a rule leaves nothing to finish, also when the rules are adopted by name before the retry', async () => {
      h.findOwnRuleIds.mockResolvedValue(null);
      h.seeConnection.mockRejectedValue(new Error('Zernio is busy'));
      await runAt(0);
      expect(h.rows.get(google.customerId)).toMatchObject({ state: 'failed', nextTryAt: at(5), made: 0 });
      // The sweep of the same hour adopted Madison's rules by name (a person had them): the retry makes none.
      h.seeConnection.mockImplementation(async ({ config }: { config: MadisonConfig }) => config);
      h.findOwnRuleIds.mockResolvedValue(partMade);
      await runAt(5);
      expect(h.sync).not.toHaveBeenCalled();
      expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 0 });
    });
    it('keeps a next try after a failed try that made some rules, says that Madison tries again, and then finishes', async () => {
      h.findOwnRuleIds.mockResolvedValue(null);
      h.sync.mockImplementation(async () => {
        h.findOwnRuleIds.mockResolvedValue(partMade);
        throw new Error('Zernio refused the second rule');
      });
      await runAt(0);
      expect(h.rows.get(google.customerId)).toMatchObject({
        state: 'failed',
        nextTryAt: at(5),
        made: -1,
        problem: 'Madison could not finish the alerts. Madison tries again by itself.',
      });
      syncMakes();
      await runAt(5);
      expect(h.sync).toHaveBeenCalledTimes(2);
      expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', made: 3 });
    });
  });
  it('makes the rules of an ad account that has none, and then leaves it', async () => {
    syncMakes();
    await runAt(0);
    expect(h.sync).toHaveBeenCalledOnce();
    expect(lines(log.info)).toContain(`Madison's rules for google account ${google.customerId}: made 3`);
    h.findOwnRuleIds.mockResolvedValue(null);
    await runAt(60);
    expect(h.sync).toHaveBeenCalledOnce();
  });
  it('tries again after 5 min, 30 min, 2 h and then every 6 h, never before, and logs each try', async () => {
    h.sync.mockRejectedValue(new Error('Zernio refused the rule'));
    const tries: number[] = [];
    let minute = 0;
    for (const wait of [5, 30, 120, 360, 360]) {
      await runAt(minute);
      tries.push(minute);
      await runAt(minute + wait - 1); // still waiting
      minute += wait;
    }
    expect(h.sync).toHaveBeenCalledTimes(5);
    expect(tries).toEqual([0, 5, 35, 155, 515]);
    expect(h.rows.get(google.customerId)).toMatchObject({ state: 'failed', failures: 5, nextTryAt: at(875) });
    expect(lines(log.warn)).toEqual(
      [5, 35, 155, 515, 875].map(
        (next) =>
          `Madison's rules for google account ${google.customerId}: failed: Zernio refused the rule; next try at ${at(next).toISOString()}`,
      ),
    );
    syncMakes();
    await runAt(875);
    expect(h.rows.get(google.customerId)).toMatchObject({ state: 'ready', failures: 0, made: 3 });
  });
  it('leaves an ad account alone while another run holds it, and takes it when that hold ends without an answer', async () => {
    h.rows.set(google.customerId, { state: 'making', failures: 0, nextTryAt: null, lockedUntil: at(15), made: null, problem: null });
    syncMakes();
    await runAt(14);
    expect(h.sync).not.toHaveBeenCalled();
    await runAt(16);
    expect(h.sync).toHaveBeenCalledOnce();
  });
  it('takes each ad account at the time of its own claim, not at the start of the run', async () => {
    h.accounts = [google, meta];
    h.sync.mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 10 * 60_000); // a try of 10 minutes
      throw new Error('Zernio refused the rule');
    });
    await runAt(0);
    expect(h.claim.mock.calls.map(([, claim]) => (claim as { now: Date }).now)).toEqual([at(0), at(10)]);
    expect(await h.claim.mock.results[1].value).toMatchObject({ until: at(14) });
  });
  it('does not try again an ad account whose rules were found ready', async () => {
    h.rows.set(google.customerId, { state: 'ready', failures: 0, nextTryAt: null, lockedUntil: null, made: 0, problem: null });
    await runAt(0);
    expect(h.readOnly).not.toHaveBeenCalled();
  });
  it('says once that the database is too old, and does not throw', async () => {
    h.findOwnRuleIds.mockRejectedValue(missingTable());
    await runAt(0);
    await runAt(1);
    expect(log.warn).toHaveBeenCalledOnce();
  });
});

describe('retryWaits and nextTryAfter', () => {
  it('take MADISON_RULES_RETRY_MINUTES, and the usual waits when it is not a list of minutes', () => {
    expect(retryWaits({})).toEqual([5, 30, 120, 360]);
    expect(retryWaits({ MADISON_RULES_RETRY_MINUTES: '0.1, 0.5' })).toEqual([0.1, 0.5]);
    expect(retryWaits({ MADISON_RULES_RETRY_MINUTES: '5,x' })).toEqual([5, 30, 120, 360]);
    expect(retryWaits({ MADISON_RULES_RETRY_MINUTES: '0' })).toEqual([5, 30, 120, 360]);
    const now = new Date('2026-12-16T10:00:00.000Z');
    expect(nextTryAfter(9, now, { MADISON_RULES_RETRY_MINUTES: '1,2' })).toEqual(new Date('2026-12-16T10:02:00.000Z'));
  });
});

describe('readRulesStatus', () => {
  it('gives the state of each chosen ad account that has a row, with the next try only when it failed', async () => {
    const next = new Date(Date.now() + 5 * 60_000);
    h.rows.set(google.customerId, {
      state: 'failed',
      failures: 1,
      nextTryAt: next,
      lockedUntil: null,
      made: null,
      problem: 'Zernio is busy',
    });
    expect(await readRulesStatus()).toEqual([
      { platform: 'google', customerId: google.customerId, state: 'failed', nextTryAt: next.toISOString(), problem: 'Zernio is busy' },
    ]);
  });
  it('is empty on a database without the table', async () => {
    h.find.mockRejectedValue(missingTable());
    expect(await readRulesStatus()).toEqual([]);
  });
});
