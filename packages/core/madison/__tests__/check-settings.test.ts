import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isWorkspaceDeleted, WorkspaceDeletedError } from '../../db/workspace-deleted';
import type { MadisonConfig } from '../config';
import type { Raw } from '../workspace-settings-write';

// What an owner of a hosted workspace sets for the checks: the settings that are stored, and Madison's alerts at Zernio before them.

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  writes: 0,
  patches: [] as string[],
  refuseFrom: Infinity,
  readOnly: null as string | null,
  suspended: false,
  making: false,
  stored: [] as { id: string }[],
  ownIds: {} as Record<string, string>,
  hidden: false,
  refused: '',
  deletedFrom: Infinity,
  holdEndsAt: Infinity,
  claimedUntil: '2999-01-01T00:00:00.000Z',
  row: { until: null as string | null, behind: false, written: {} as Record<string, string[]> },
}));
vi.mock('../../logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../../db', () => ({ getDb: () => ({}) }));
vi.mock('../active-workspace', async (importOriginal) => {
  const { parseCompanyConfig } = await import('../company-schema');
  return {
    ...(await importOriginal<typeof import('../active-workspace')>()),
    activeWorkspaceId: () => 'acme',
    activeCompanyConfig: () => parseCompanyConfig({ raw: h.settings, source: 'test' }),
  };
});
vi.mock('../workspace-settings-write', async (importOriginal) => {
  const { parseCompanyConfig } = await import('../company-schema');
  const parse = (raw: unknown) => parseCompanyConfig({ raw, source: 'test' });
  return {
    ...(await importOriginal<typeof import('../workspace-settings-write')>()),
    previewWorkspaceSettings: async (change: (settings: Raw) => Raw) => parse(change(structuredClone(h.settings))),
    changeWorkspaceSettings: async (_what: string, change: (settings: Raw) => Raw, first?: (tx: object) => Promise<void>) => {
      await first?.({});
      const next = change(structuredClone(h.settings));
      const parsed = parse(next);
      h.settings = next;
      h.writes += 1;
      return parsed;
    },
  };
});
vi.mock('../workspace-active', () => ({
  requireActiveWorkspace: async () => {
    if (h.suspended) throw new Error('suspended');
  },
}));
vi.mock('../repositories/rules-setup.repository', () => ({
  findRulesSetup: async () => (h.making ? { state: 'making', lockedUntil: new Date(Date.now() + 60_000) } : null),
}));
vi.mock('../repositories/check-save.repository', () => ({
  readCheckSave: async () => ({ behind: h.row.behind, written: h.row.written, spend: {} }),
  claimCheckSave: async () => (h.row.until ? null : (h.row.until = h.claimedUntil)),
  holdCheckSave: async (_db: unknown, { until }: { until: string }) => {
    if (h.patches.length >= h.deletedFrom) throw new Error('Failed query', { cause: new WorkspaceDeletedError() });
    if (h.row.until !== until || h.patches.length >= h.holdEndsAt) return null;
    return new Date(until) > new Date() ? until : (h.row.until = '2999-01-01T00:00:00.000Z');
  },
  noteAlertWrites: async (_db: unknown, { written }: { written: Record<string, string[]> }) => {
    h.row.behind = true;
    h.row.written = { ...h.row.written, ...written };
    return true;
  },
  noteMadeAlerts: async (_db: unknown, _id: string, written: Record<string, string[]>) => {
    h.row.written = { ...written, ...h.row.written };
  },
  markAlertsBehind: async () => void (h.row.behind = true),
  endCheckSave: async (_db: unknown, { until, written }: { until: string; written: Record<string, string[]> | null }) => {
    if (h.row.until !== until) return;
    h.row.until = null;
    if (written) Object.assign(h.row, { behind: false, written: { ...h.row.written, ...written } });
  },
}));
vi.mock('../setup/setup-rules', () => ({ ownIdsOf: async () => h.ownIds }));
vi.mock('../setup/setup-access', async () => {
  const { readAccounts } = await import('../config');
  const { parseCompanyConfig } = await import('../company-schema');
  return {
    chosenAccounts: () => readAccounts(parseCompanyConfig({ raw: h.settings, source: 'test' }), 'acme'),
    problemOf: () => 'Zernio says no.',
    readOnlyReason: async () => h.readOnly,
    seeConnection: async () => {
      if (h.hidden) throw new Error('404');
    },
    textOf: String,
  };
});
vi.mock('../repositories/own-rules.repository', () => ({ findOwnRuleIds: async () => h.ownIds }));
vi.mock('../services/sync-rules', async (original) => ({
  ...(await original<object>()),
  readStoredRules: async () => h.stored,
  splitRefused: async ({ steps }: { steps: { ruleId: string }[] }) => ({
    kept: steps.filter(({ ruleId }) => ruleId !== h.refused),
    refused: steps.filter(({ ruleId }) => ruleId === h.refused),
  }),
}));
vi.mock('../user-rules/zernio-rules-api', () => ({
  ownRulesApis: () => ({
    api: {
      request: async ({ path, body }: { path: string; body: { schedule: object } }) => {
        if (h.patches.length >= h.refuseFrom) throw new Error('Zernio 500');
        h.patches.push(path);
        const id = path.split('/').at(-1);
        const schedule = { times: null, everyMinutes: null, ...body.schedule };
        h.stored = h.stored.map((rule) => (rule.id === id ? { ...rule, ...body, schedule } : rule));
      },
    },
  }),
}));

/** The save as the page sends it: with the version of the alerts that the question had. */
const core = async () => {
  const real = await import('../setup/check-settings');
  const saveCheckSettings = async (change: object) => {
    const version = await real.previewCheckSettings(change).then(
      (preview) => preview.version,
      () => 'none',
    );
    return real.saveCheckSettings({ ...change, seen: version });
  };
  return { ...real, saveCheckSettings, save: real.saveCheckSettings };
};

const GOOGLE = {
  platform: 'google',
  customerId: '1111111111',
  socialAccountId: 'a'.repeat(24),
  profileId: 'b'.repeat(24),
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
};
const START = {
  workspace: { id: 'acme', name: 'Acme' },
  accounts: [{ ...GOOGLE, checks: { 'off-brand': { words: ['jobs'], minClicks: 7 } } }],
};

/** Zernio holds the alerts as Madison made them from the settings of now. */
async function zernioHolds() {
  const { chosenAccounts } = await import('../setup/setup-access');
  const { checkOf, madisonRules } = await import('../rules/definitions');
  const rules = madisonRules(chosenAccounts()[0] as MadisonConfig);
  h.stored = rules.map(({ body }, index) => ({
    ...body,
    id: `r${index}`,
    schedule: { times: null, everyMinutes: null, ...body.schedule },
    createdAt: '2026-12-01T00:00:00.000Z',
  }));
  h.ownIds = Object.fromEntries(rules.map((rule, index) => [`r${index}`, checkOf(rule)]));
  return rules.filter(({ body }) => 'times' in body.schedule).length;
}

const timesOf = (rule: unknown): string[] =>
  ((rule as { schedule: { times: { at: string }[] | null } }).schedule.times ?? []).map(({ at }) => at);

beforeEach(() => {
  Object.assign(h, {
    settings: structuredClone(START),
    writes: 0,
    patches: [],
    refuseFrom: Infinity,
    readOnly: null,
    suspended: false,
    making: false,
    stored: [],
    ownIds: {},
    hidden: false,
    refused: '',
    deletedFrom: Infinity,
    holdEndsAt: Infinity,
    claimedUntil: '2999-01-01T00:00:00.000Z',
    row: { until: null, behind: false, written: {} },
  });
});
afterEach(() => vi.restoreAllMocks());

describe('the times of the checks', () => {
  it('reads the defaults, and says what it cannot show', async () => {
    const { readCheckSettings } = await core();
    expect((await readCheckSettings()).times).toEqual({ timeZone: 'UTC', daily: { hour: 6 }, weekly: { day: 1, hour: 6 } });
    h.settings = { ...START, schedules: { daily: '*/30 6 * * *', weekly: 'off' } };
    expect((await readCheckSettings()).times).toMatchObject({ daily: 'own', weekly: 'off' });
    h.settings = { ...START, schedules: { weekly: '40 8 * * 7' } };
    expect((await readCheckSettings()).times.weekly).toEqual({ day: 0, hour: 8 });
  });

  it('stores the new times, keeps every other setting, and moves the daily alerts before the check', async () => {
    const { previewCheckSettings, saveCheckSettings } = await core();
    const daily = await zernioHolds();
    const change = { times: { timeZone: 'Europe/Madrid', dailyHour: 9, weekly: { day: 5, hour: 9 } } };
    expect((await previewCheckSettings(change)).change).toHaveLength(daily);
    expect(h.writes).toBe(0);
    expect(h.patches).toEqual([]);

    const answer = await saveCheckSettings(change);
    expect(answer).toMatchObject({ saved: true, changed: daily, old: [], kept: [], problem: null });
    expect(answer.settings.times).toEqual({ timeZone: 'Europe/Madrid', daily: { hour: 9 }, weekly: { day: 5, hour: 9 } });
    expect(h.patches).toHaveLength(daily);
    expect(h.settings).toEqual({
      workspace: START.workspace,
      schedules: { timeZone: 'Europe/Madrid', daily: '20 9 * * *', weekly: '40 9 * * 5' },
      accounts: [{ ...START.accounts[0], rulesRunAt: '08:00' }],
    });
  });

  it('does not ask Zernio for a new weekly time', async () => {
    const { saveCheckSettings } = await core();
    await zernioHolds();
    h.readOnly = 'The key may only read.';
    expect(await saveCheckSettings({ times: { weekly: { day: 3, hour: 7 } } })).toMatchObject({ saved: true, changed: 0 });
    expect(h.patches).toEqual([]);
  });

  it('runs the alerts before the check in summer and in winter, also when the two zones change their clocks on other days', async () => {
    const { rulesTimeFor } = await core();
    const at = (timeZone: string, daily: string | null, zone: string) =>
      rulesTimeFor({ schedules: { timeZone: zone, daily }, timeZone, now: new Date('2026-12-22T00:00:00Z') });
    // 06:20 UTC is 07:20 in Madrid in winter and 08:20 in summer: the alerts run at 06:00, before both.
    expect(at('Europe/Madrid', '20 6 * * *', 'UTC')).toBe('06:00');
    expect(at('Europe/Madrid', '20 9 * * *', 'Europe/Madrid')).toBe('08:00');
    // 00:20 in winter and 01:20 in summer: the evening before.
    expect(at('Europe/Madrid', '20 23 * * *', 'UTC')).toBe('23:00');
    // 23:20 in winter and 00:20 in summer: the earlier one is the one before midnight.
    expect(at('Europe/Madrid', '20 22 * * *', 'UTC')).toBe('22:00');
    expect(at('UTC', null, 'UTC')).toBeNull();
    // New York changes its clock weeks before London: for these weeks 09:20 there is 13:20 in London, and not 14:20.
    expect(at('Europe/London', '20 9 * * *', 'America/New_York')).toBe('12:00');
    expect(at('Europe/Berlin', '20 9 * * *', 'America/Los_Angeles')).toBe('16:00');
  });

  it('gives a new ad account its time, and leaves the ones that have one', async () => {
    const { withRulesTimes } = await core();
    const schedules = { daily: '20 9 * * *' };
    const next = withRulesTimes({ schedules, accounts: [{ ...GOOGLE, rulesRunAt: '02:00' }, GOOGLE] }, { onlyNew: true });
    expect((next.accounts as Raw[]).map(({ rulesRunAt }) => rulesRunAt)).toEqual(['02:00', '09:00']);
    expect(withRulesTimes({ accounts: [GOOGLE] }, { onlyNew: true }).accounts).toEqual([GOOGLE]);
  });
});

describe('a save that does not go through', () => {
  const change = { times: { dailyHour: 9 } };

  it('stops half way: the setting stays, the answer names what is left, and the same save does the rest', async () => {
    const { saveCheckSettings } = await core();
    const daily = await zernioHolds();
    h.refuseFrom = 2;
    const answer = await saveCheckSettings(change);
    expect(answer).toMatchObject({ saved: false, changed: 2 });
    expect(answer.old).toHaveLength(daily - 2);
    expect(answer.settings.times.daily).toEqual({ hour: 6 });
    expect(h.writes).toBe(0);
    expect(h.settings).toEqual(START);

    h.refuseFrom = Infinity;
    expect((await saveCheckSettings(change)).saved).toBe(true);
    expect(h.writes).toBe(1);
    expect(h.row).toMatchObject({ until: null, behind: false });
  });

  it('stores nothing when its hold ends after the last alert: the answer says so, and the same save stores the setting', async () => {
    const { saveCheckSettings } = await core();
    const daily = await zernioHolds();
    h.holdEndsAt = daily;
    const answer = await saveCheckSettings(change);
    expect(answer).toMatchObject({
      saved: false,
      changed: daily,
      old: [],
      settings: { alertsBehind: true, times: { daily: { hour: 6 } } },
    });
    expect(answer.problem).toBe('The alerts are changed, but the settings are not saved: Zernio took too long.');
    expect(h.settings).toEqual(START);
    h.holdEndsAt = Infinity;
    expect(await saveCheckSettings(change)).toMatchObject({ saved: true, changed: 0 });
    expect(h.row).toMatchObject({ until: null, behind: false });
  });

  it('changes no alert when its hold ended before the first one, and lets the next save start at once', async () => {
    const { saveCheckSettings } = await core();
    const daily = await zernioHolds();
    h.claimedUntil = '2000-01-01T00:00:00.000Z';
    expect(await saveCheckSettings(change)).toMatchObject({ saved: false, changed: 0 });
    expect(h.patches).toHaveLength(0);
    expect(h.row.until).toBeNull();
    h.claimedUntil = '2999-01-01T00:00:00.000Z';
    expect(await saveCheckSettings(change)).toMatchObject({ saved: true, changed: daily });
  });

  it('then takes another value for every alert, and never says that a person changed them', async () => {
    const { previewCheckSettings, saveCheckSettings } = await core();
    const daily = await zernioHolds();
    h.refuseFrom = 2;
    expect((await saveCheckSettings(change)).settings.alertsBehind).toBe(true);
    h.refuseFrom = Infinity;
    const other = { times: { dailyHour: 5 } };
    expect(await previewCheckSettings(other)).toMatchObject({ kept: [] });
    expect(await saveCheckSettings(other)).toMatchObject({ saved: true, changed: daily, kept: [] });
    expect(new Set(h.stored.flatMap((rule) => timesOf(rule)))).toEqual(new Set(['05:00']));
  });

  it('or brings the alerts back to the stored settings, with no new setting', async () => {
    const { readCheckSettings, saveCheckSettings } = await core();
    await zernioHolds();
    h.refuseFrom = 2;
    await saveCheckSettings(change);
    expect((await readCheckSettings()).alertsBehind).toBe(true);
    h.refuseFrom = Infinity;
    expect(await saveCheckSettings({ alerts: true })).toMatchObject({
      saved: true,
      changed: 2,
      kept: [],
      settings: { alertsBehind: false },
    });
    expect(new Set(h.stored.flatMap((rule) => timesOf(rule)))).toEqual(new Set(['06:00']));
    expect(h.settings).toEqual(START);
    expect(h.writes).toBe(0);
  });

  it('stops at once when the workspace is being deleted, and stores nothing', async () => {
    const { saveCheckSettings } = await core();
    await zernioHolds();
    h.deletedFrom = 1;
    await expect(saveCheckSettings(change)).rejects.toSatisfy(isWorkspaceDeleted);
    expect(h.patches).toHaveLength(1);
    expect(h.writes).toBe(0);
  });

  it('refuses a second save while one runs, and stops one that lost its hold', async () => {
    const { saveCheckSettings } = await core();
    await zernioHolds();
    h.row.until = 'another';
    await expect(saveCheckSettings(change)).rejects.toMatchObject({ status: 409 });
    expect(h.patches).toEqual([]);
    expect(h.row.until).toBe('another');
  });

  it('does not take a connection that Zernio does not show for "nothing to change"', async () => {
    const { saveCheckSettings } = await core();
    await zernioHolds();
    h.stored = [];
    h.hidden = true;
    await expect(saveCheckSettings(change)).rejects.toThrow('Nothing is saved.');
    expect(h.writes).toBe(0);
    expect(h.row.until).toBeNull();
  });

  it('writes nothing when the alerts are other ones than the person confirmed', async () => {
    const { previewCheckSettings, save } = await core();
    const daily = await zernioHolds();
    const { version } = await previewCheckSettings(change);
    // Somebody changes one alert before the yes.
    const first = h.stored.find((rule) => timesOf(rule).length > 0)!;
    h.stored = h.stored.map((rule) => (rule === first ? { ...rule, cooldownMinutes: 90 } : rule));
    await expect(save({ ...change, seen: version })).rejects.toMatchObject({ status: 409 });
    await expect(save(change)).rejects.toMatchObject({ status: 409 });
    expect(h.patches).toEqual([]);
    expect(h.writes).toBe(0);
    expect(h.row.until).toBeNull();
    const now = await previewCheckSettings(change);
    expect(now.kept).toHaveLength(1);
    expect(await save({ ...change, seen: now.version })).toMatchObject({ saved: true, changed: daily - 1 });
  });

  it('leaves out an alert that Zernio does not take on this ad account now, and names it', async () => {
    const { previewCheckSettings, saveCheckSettings } = await core();
    const daily = await zernioHolds();
    h.refused = h.stored.find((rule) => timesOf(rule).length > 0)!.id;
    expect((await previewCheckSettings(change)).refused).toHaveLength(1);
    expect(await saveCheckSettings(change)).toMatchObject({ saved: true, changed: daily - 1 });
  });

  it('leaves an alert that a person put back to its value of before the last save', async () => {
    const { previewCheckSettings, saveCheckSettings } = await core();
    await zernioHolds();
    const old = h.stored.find((rule) => timesOf(rule).length > 0)!;
    await saveCheckSettings(change);
    h.stored = h.stored.map((rule) => (rule.id === old.id ? old : rule));
    expect(await previewCheckSettings({ times: { dailyHour: 5 } })).toMatchObject({ kept: [(old as unknown as { name: string }).name] });
  });

  it('leaves it also when that save stopped half way, and another one ended it', async () => {
    const { previewCheckSettings, saveCheckSettings } = await core();
    await zernioHolds();
    const before = h.stored;
    h.refuseFrom = 1;
    expect(await saveCheckSettings(change)).toMatchObject({ saved: false, changed: 1 });
    h.refuseFrom = Infinity;
    expect((await saveCheckSettings(change)).saved).toBe(true);
    // The one alert that the first save changed: the second one had nothing to do there.
    const id = h.patches[0]!.split('/').at(-1);
    const old = before.find((rule) => rule.id === id)!;
    h.stored = h.stored.map((rule) => (rule.id === id ? old : rule));
    expect(await previewCheckSettings({ times: { dailyHour: 5 } })).toMatchObject({ kept: [(old as unknown as { name: string }).name] });
  });

  it('leaves an alert that a person changed during one save and put back after it', async () => {
    const { previewCheckSettings, saveCheckSettings } = await core();
    const { noteOwnAlerts } = await import('../services/update-own-alerts');
    const { chosenAccounts } = await import('../setup/setup-access');
    await zernioHolds();
    await noteOwnAlerts({} as never, chosenAccounts()[0]!);
    const old = h.stored.find((rule) => timesOf(rule).length > 0)!;
    const swap = (next: { id: string }) => (h.stored = h.stored.map((rule) => (rule.id === old.id ? next : rule)));
    swap({ ...old, cooldownMinutes: 90 } as never);
    expect((await saveCheckSettings(change)).kept).toHaveLength(1);
    swap(old);
    expect((await previewCheckSettings({ times: { dailyHour: 5 } })).kept).toHaveLength(1);
  });

  it('updates an alert that Zernio refused before, when Zernio takes it again', async () => {
    const { saveCheckSettings } = await core();
    const daily = await zernioHolds();
    h.refused = h.stored.find((rule) => timesOf(rule).length > 0)!.id;
    expect(await saveCheckSettings(change)).toMatchObject({ saved: true, changed: daily - 1 });
    h.refused = '';
    expect(await saveCheckSettings({ times: { dailyHour: 5 } })).toMatchObject({ saved: true, changed: daily, kept: [] });
  });

  it('knows the alerts that it only made, when their ad account is chosen again after the times changed', async () => {
    const { lookForAlertsBehind, saveCheckSettings } = await core();
    const { noteOwnAlerts } = await import('../services/update-own-alerts');
    const { chosenAccounts } = await import('../setup/setup-access');
    const daily = await zernioHolds();
    await noteOwnAlerts({} as never, chosenAccounts()[0]!);
    // Another ad account came, the daily check moved, and this one is chosen again with the time of now.
    h.settings = { ...START, schedules: { daily: '20 5 * * *' }, accounts: [{ ...GOOGLE, rulesRunAt: '05:00' }] };
    await lookForAlertsBehind(GOOGLE.customerId);
    expect(h.row.behind).toBe(true);
    expect(await saveCheckSettings({ alerts: true })).toMatchObject({ saved: true, changed: daily, kept: [] });
  });

  it('says that the alerts are behind when an ad account from before is chosen again with other settings', async () => {
    const { lookForAlertsBehind, saveCheckSettings } = await core();
    await zernioHolds();
    await lookForAlertsBehind(GOOGLE.customerId);
    expect(h.row.behind).toBe(false);
    await saveCheckSettings({ times: { dailyHour: 3 } });
    // Another account, and then this one again: the defaults, on the alerts for 400 a day.
    h.settings = structuredClone(START);
    await lookForAlertsBehind(GOOGLE.customerId);
    expect(h.row.behind).toBe(true);
    const answer = await saveCheckSettings({ alerts: true });
    expect(answer).toMatchObject({ saved: true, kept: [] });
    expect(answer.changed).toBeGreaterThan(0);
  });

  it('changes nothing for a key that may only read, a suspended workspace, or while Madison makes its alerts', async () => {
    const { saveCheckSettings } = await core();
    await zernioHolds();
    h.readOnly = 'The key may only read.';
    await expect(saveCheckSettings(change)).rejects.toThrow('The key may only read.');
    h.readOnly = null;
    h.suspended = true;
    await expect(saveCheckSettings(change)).rejects.toThrow('suspended');
    h.suspended = false;
    h.making = true;
    await expect(saveCheckSettings(change)).rejects.toMatchObject({ status: 409 });
    expect(h.writes).toBe(0);
    expect(h.patches).toEqual([]);
  });

  it('refuses a value that is not one', async () => {
    const { saveCheckSettings } = await core();
    for (const wrong of [
      {},
      { times: { dailyHour: 24 } },
      { times: { timeZone: 'Mars/Base' } },
      { times: { weekly: { day: 7, hour: 1 } } },
      // The usual spend is Madison's own work, and the words are in the brain.
      { account: { customerId: GOOGLE.customerId, dailySpend: 40 } },
      { alerts: false },
    ])
      await expect(saveCheckSettings(wrong)).rejects.toMatchObject({ status: 400 });
    expect(h.writes).toBe(0);
  });
});
