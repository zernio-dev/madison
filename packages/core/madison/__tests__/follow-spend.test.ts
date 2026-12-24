import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MadisonConfig } from '../config';
import type { SpendNote } from '../repositories/check-save.repository';
import type { StoredRule } from '../rules/plan-rule-sync';
import type { Raw } from '../workspace-settings-write';

// Madison's own number of the usual daily spend, and the money limits of its alerts at Zernio. Nobody confirms these changes.

type Rule = StoredRule & { nextRunAt?: string | null; lastRunAt?: string | null };
const h = vi.hoisted(() => ({
  cloud: true,
  settings: {} as Record<string, unknown>,
  writes: 0,
  readOnly: null as string | null,
  patches: [] as { id: string; body: Record<string, unknown> }[],
  onPatch: (_id: string, _count: number): void => {},
  rules: [] as unknown[],
  live: {} as Record<string, string>,
  ownIds: {} as Record<string, string>,
  refused: [] as string[],
  /** Right after the plan: what a person does at Zernio then. */
  afterPlan: (): void => {},
  failWrite: false,
  failNote: false,
  suspended: false,
  making: null as { state: string; lockedUntil: Date } | null,
  /** Once, when the row is taken: what another save did until then. */
  onClaim: (): void => {},
  stopHoldAt: 0,
  holds: 0,
  row: { until: null as string | null, behind: false, written: {} as Record<string, string[]>, spend: {} as Record<string, unknown> },
  lines: [] as [string, unknown][],
}));
vi.mock('../../logger', () => ({
  logger: { info: (line: string, context: unknown) => h.lines.push([line, context]), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../../db', () => ({ getDb: () => ({}) }));
vi.mock('../install-mode', async (original) => ({ ...(await original<object>()), cloudMode: () => h.cloud }));
vi.mock('../active-workspace', async (original) => {
  const { parseCompanyConfig } = await import('../company-schema');
  return {
    ...(await original<object>()),
    activeWorkspaceId: () => 'acme',
    activeCompanyConfig: () => parseCompanyConfig({ raw: h.settings, source: 'test' }),
  };
});
vi.mock('../workspace-settings-write', async (original) => {
  const { parseCompanyConfig } = await import('../company-schema');
  return {
    ...(await original<object>()),
    previewWorkspaceSettings: async (change: (settings: Raw) => Raw) =>
      parseCompanyConfig({ raw: change(structuredClone(h.settings)), source: 'test' }),
    changeWorkspaceSettings: async (_what: string, change: (settings: Raw) => Raw) => {
      if (h.failWrite) throw new Error('the database is away');
      h.settings = change(structuredClone(h.settings));
      h.writes += 1;
    },
  };
});
vi.mock('../workspace-active', () => ({
  requireActiveWorkspace: async () => {
    if (h.suspended) throw new Error('suspended');
  },
}));
vi.mock('../repositories/rules-setup.repository', () => ({ findRulesSetup: async () => h.making }));
vi.mock('../repositories/check-save.repository', () => ({
  // A copy, as a database gives it: what is stored later does not change it.
  readCheckSave: async () => structuredClone({ behind: h.row.behind, written: h.row.written, spend: h.row.spend }),
  claimCheckSave: async () => {
    if (h.row.until) return null;
    h.onClaim();
    return (h.row.until = 'now');
  },
  holdCheckSave: async (_db: unknown, { until }: { until: string }) => (h.row.until === until && ++h.holds !== h.stopHoldAt ? until : null),
  noteAlertWrites: async (_db: unknown, { written, behind = true }: { written: Record<string, string[]>; behind?: boolean }) => {
    if (behind) h.row.behind = true;
    h.row.written = { ...h.row.written, ...written };
    return true;
  },
  noteSpend: async (_db: unknown, _id: string, customerId: string, note: SpendNote) => {
    if (h.failNote) throw new Error('the database is away');
    h.row.spend[customerId] = note;
  },
  markAlertsBehind: async () => void (h.row.behind = true),
  noteSpendWaits: async (_db: unknown, _id: string, customerId: string) => {
    if (h.row.spend[customerId]) h.row.spend[customerId] = { ...(h.row.spend[customerId] as SpendNote), waits: true };
  },
  endCheckSave: async (_db: unknown, { written, keepsBehind }: { written: Record<string, string[]> | null; keepsBehind?: boolean }) => {
    h.row.until = null;
    if (written) Object.assign(h.row, { behind: h.row.behind && keepsBehind, written: { ...h.row.written, ...written } });
  },
}));
vi.mock('../setup/setup-rules', () => ({ ownIdsOf: async () => h.ownIds }));
vi.mock('../setup/setup-access', async () => {
  const { readAccounts } = await import('../config');
  const { parseCompanyConfig } = await import('../company-schema');
  return {
    chosenAccounts: () => readAccounts(parseCompanyConfig({ raw: h.settings, source: 'test' }), 'acme'),
    readOnlyReason: async () => h.readOnly,
    seeConnection: async () => {},
    textOf: String,
  };
});
vi.mock('../services/sync-rules', async () => {
  const { z } = await import('zod');
  return {
    readStoredRules: async () => structuredClone(h.rules),
    splitRefused: async ({ steps }: { steps: { ruleId: string }[] }) => {
      h.afterPlan();
      return {
        kept: steps.filter(({ ruleId }) => !h.refused.includes(ruleId)),
        refused: steps.filter(({ ruleId }) => h.refused.includes(ruleId)),
      };
    },
    storedRuleSchema: z.looseObject({ id: z.string() }),
  };
});
vi.mock('../user-rules/zernio-rules-api', () => {
  const idOf = (path: string) => path.split('/')[5]!;
  const api = {
    get: async (path: string, { state }: { state?: string }, schema: { parse(value: unknown): unknown }) => {
      const id = idOf(path);
      if (path.endsWith('/alerts')) return schema.parse({ alerts: h.live[id] === state ? [{ id: 'alert' }] : [] });
      return schema.parse({ rule: structuredClone((h.rules as Rule[]).find((rule) => rule.id === id)) });
    },
    request: async ({ path, body }: { path: string; body: Record<string, unknown> }) => {
      const id = idOf(path);
      h.patches.push({ id, body });
      h.onPatch(id, h.patches.length);
      h.rules = (h.rules as Rule[]).map((rule) => (rule.id === id ? { ...rule, ...body } : rule));
    },
  };
  return { ownRulesApis: () => ({ api, v2: api }) };
});

const ID = '1111111111';
const GOOGLE = {
  platform: 'google',
  customerId: ID,
  socialAccountId: 'a'.repeat(24),
  profileId: 'b'.repeat(24),
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
};
const settings = (account: object = {}) => ({ workspace: { id: 'acme' }, accounts: [{ ...GOOGLE, ...account }] });
const NOW = new Date('2026-12-22T06:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const note = (amount: number, days: number, waits = false): SpendNote => ({ amount, before: null, at: daysAgo(days), waits });
const spendNow = () => (h.settings.accounts as { dailySpend?: number }[])[0]!.dailySpend;

/** Zernio holds the alerts as Madison made them from the settings of now. */
async function zernioHolds() {
  const { chosenAccounts } = await import('../setup/setup-access');
  const { checkOf, madisonRules } = await import('../rules/definitions');
  const rules = madisonRules(chosenAccounts()[0] as MadisonConfig);
  h.rules = rules.map(({ body }, index) => ({
    ...body,
    id: `r${index}`,
    schedule: { times: null, everyMinutes: null, ...body.schedule },
    createdAt: '2026-12-01T00:00:00.000Z',
    nextRunAt: null,
  }));
  h.ownIds = Object.fromEntries(rules.map((rule, index) => [`r${index}`, checkOf(rule)]));
}

/** The daily check read this spend. */
async function follow(measured: number | null, now = NOW) {
  const { followSpend } = await import('../setup/follow-spend');
  return followSpend({ db: {} as never, customerId: ID, measured, now });
}

const change = (id: string, over: object) => {
  h.rules = (h.rules as Rule[]).map((rule) => (rule.id === id ? { ...rule, ...over } : rule));
};
const patched = () => [...new Set(h.patches.map(({ id }) => id))];
/** An alert with a money limit, found by a first run that is then taken back. */
async function moneyAlert(): Promise<string> {
  const rules = structuredClone(h.rules);
  await follow(250);
  const [{ id }] = h.patches;
  Object.assign(h, { rules, patches: [], writes: 0, holds: 0, settings: settings() });
  h.row = { until: null, behind: false, written: {}, spend: {} };
  return id;
}

beforeEach(async () => {
  Object.assign(h, {
    cloud: true,
    settings: settings(),
    writes: 0,
    readOnly: null,
    patches: [],
    onPatch: () => {},
    live: {},
    refused: [],
    afterPlan: () => {},
    failWrite: false,
    failNote: false,
    suspended: false,
    making: null,
    onClaim: () => {},
    stopHoldAt: 0,
    holds: 0,
    row: { until: null, behind: false, written: {}, spend: {} },
    lines: [],
  });
  await zernioHolds();
});

describe('the usual daily spend', () => {
  it('takes the first number at once, and moves only the money limits of the alerts', async () => {
    const before = structuredClone(h.rules) as Rule[];
    await follow(250);
    expect(spendNow()).toBe(250);
    expect(h.patches.length).toBeGreaterThan(0);
    for (const { id, body } of h.patches) {
      // Never its name, its time, or whether it is on.
      expect(Object.keys(body).sort()).toEqual(['conditions', 'lifecycle']);
      const old = before.find((rule) => rule.id === id)!;
      const numbers = (value: unknown) => JSON.stringify(value).replace(/("metric":"spend"[^{}]*"value":)[\d.]+/g, '$1#');
      expect(numbers(body.conditions)).toBe(numbers(old.conditions));
      expect(JSON.stringify(body)).not.toBe(JSON.stringify({ conditions: old.conditions, lifecycle: old.lifecycle }));
    }
    expect(h.row).toMatchObject({ until: null, behind: false, spend: { [ID]: { amount: 250, waits: false } } });
    expect(h.lines).toContainEqual(['[usual spend] in use', expect.objectContaining({ amount: 250, currency: 'EUR', waits: 0 })]);
  });

  it('moves again only when the spend is over 25% away, and after a week', async () => {
    h.settings = settings({ dailySpend: 100 });
    await zernioHolds();
    for (const [amount, days, expected] of [
      [125, 30, 100],
      [75, 30, 100],
      [200, 6, 100],
      [130, 8, 130],
    ] as const) {
      h.row.spend = { [ID]: note(100, days) };
      await follow(amount);
      expect([amount, days, spendNow()]).toEqual([amount, days, expected]);
    }
  });

  it('keeps the last number when the account does not say one: new, paused, seasonal', async () => {
    h.settings = settings({ dailySpend: 300 });
    h.row.spend = { [ID]: note(300, 60) };
    await follow(null);
    expect([spendNow(), h.patches, h.writes]).toEqual([300, [], 0]);
  });

  it('never moves a number that a person set, until an owner clears it; the clear changes no alert', async () => {
    h.settings = settings({ dailySpend: 400 });
    await zernioHolds();
    await follow(100);
    expect([spendNow(), h.patches]).toEqual([400, []]);
    const { clearSpend, usualSpendIn } = await import('../setup/follow-spend');
    const { chosenAccounts } = await import('../setup/setup-access');
    const shown = () => usualSpendIn(chosenAccounts()[0]!, h.row.spend as Record<string, SpendNote>);
    expect(shown()).toEqual({ customerId: ID, currency: 'EUR', amount: 400, from: 'person', waits: false });
    await clearSpend({ customerId: ID });
    expect([shown().from, spendNow(), h.patches]).toEqual(['account', 400, []]);
    await follow(100);
    expect(spendNow()).toBe(100);
    await expect(clearSpend({ customerId: '999' })).rejects.toMatchObject({ status: 404 });
    // A second click, on an old page: the number is Madison's, and what is left to do stays noted.
    h.row.spend[ID] = note(100, 1, true);
    await clearSpend({ customerId: ID });
    expect(h.row.spend[ID]).toEqual(note(100, 1, true));
  });

  it('does nothing in a self-hosted Madison, with a key that may only read, or while the alerts are behind', async () => {
    h.cloud = false;
    await follow(250);
    h.cloud = true;
    h.readOnly = 'The key may only read.';
    await follow(250);
    h.readOnly = null;
    h.row.behind = true;
    await follow(250);
    expect([h.patches, h.writes, spendNow()]).toEqual([[], 0, undefined]);
  });
});

describe('an open alert', () => {
  it('keeps its rule as it is, open or about to open, and a later daily check moves it', async () => {
    const id = await moneyAlert();
    for (const state of ['open', 'pending']) {
      h.live = { [id]: state };
      await follow(250);
      expect(h.patches.map((patch) => patch.id)).not.toContain(id);
      expect(h.row).toMatchObject({ behind: false, spend: { [ID]: { waits: true } } });
      expect(spendNow()).toBe(250);
    }
    h.live = {};
    h.patches = [];
    // The next day, with the same spend: only the one that waited.
    await follow(250, daysAgo(-1));
    expect(h.patches.map((patch) => patch.id)).toEqual([id]);
    expect(h.row.spend[ID]).toMatchObject({ amount: 250, waits: false, at: NOW });
  });

  it('that opens during the change is not closed: the old limits come back', async () => {
    const id = await moneyAlert();
    const old = (h.rules as Rule[]).find((rule) => rule.id === id)!;
    h.onPatch = (patched) => {
      if (patched === id) h.live = { [id]: 'open' };
    };
    await follow(250);
    expect(h.patches.filter((patch) => patch.id === id)).toHaveLength(2);
    expect((h.rules as Rule[]).find((rule) => rule.id === id)).toEqual(old);
    expect(h.row.spend[ID]).toMatchObject({ waits: true });
  });

  it('cannot come from a check just before or during the change: such a rule waits, and a try some minutes later is worth it', async () => {
    const id = await moneyAlert();
    const minutes = (count: number) => new Date(Date.now() + count * 60_000).toISOString();
    for (const times of [{ lastRunAt: minutes(-9) }, { nextRunAt: minutes(4) }]) {
      change(id, { lastRunAt: null, nextRunAt: null, ...times });
      expect(await follow(250)).toEqual({ again: true });
      expect(patched()).not.toContain(id);
      expect(h.row.spend[ID]).toMatchObject({ waits: true });
    }
    change(id, { lastRunAt: minutes(-11), nextRunAt: minutes(6) });
    h.patches = [];
    // The same message again: no sweep ran, so there is no new number.
    expect(await follow(null)).toEqual({ again: false });
    expect(patched()).toEqual([id]);
    expect(h.row.spend[ID]).toMatchObject({ waits: false });
  });

  it('keeps an alert that did not take the change, and stays Madison’s when Zernio does not say what it has', async () => {
    const id = await moneyAlert();
    h.onPatch = (patched) => {
      if (patched === id) throw new Error('Zernio 500');
    };
    await follow(250);
    // The change, and the old limits again: Zernio can have taken a change that it answered with an error.
    expect(h.patches.filter((patch) => patch.id === id)).toHaveLength(2);
    expect(h.row.written[id]).toHaveLength(2);
    expect(h.row.spend[ID]).toMatchObject({ waits: true });
    h.onPatch = () => {};
    h.patches = [];
    await follow(250, daysAgo(-1));
    expect(h.patches.map((patch) => patch.id)).toEqual([id]);
  });

  it('leaves an alert that a person changed or turned off', async () => {
    const id = await moneyAlert();
    h.rules = (h.rules as Rule[]).map((rule) => (rule.id === id ? { ...rule, enabled: false } : rule));
    await follow(250);
    expect(h.patches.map((patch) => patch.id)).not.toContain(id);
    expect(h.row.spend[ID]).toMatchObject({ waits: false });
  });
});

describe('an alert that is not only Madison’s', () => {
  it('stays when a person narrowed it to campaigns, groups or hours', async () => {
    const id = await moneyAlert();
    const { schedule } = (h.rules as Rule[]).find((rule) => rule.id === id)!;
    for (const over of [
      { campaignIds: ['c1'] },
      { groups: [{ name: 'Brand' }] },
      { schedule: { ...schedule, quietHours: { from: '22:00', to: '06:00' } } },
      { schedule: { ...schedule, startsAt: '2027-01-01T00:00:00.000Z' } },
      { schedule: { ...schedule, endsAt: '2027-01-01T00:00:00.000Z' } },
    ]) {
      h.settings = settings();
      await zernioHolds();
      Object.assign(h, { patches: [], row: { until: null, behind: false, written: {}, spend: {} } });
      change(id, over);
      await follow(250);
      expect(patched()).not.toContain(id);
      expect(h.row.spend[ID]).toMatchObject({ amount: 250, waits: false });
    }
  });

  it('keeps the limit that a person typed while Madison was at it', async () => {
    const id = await moneyAlert();
    const theirs = JSON.parse(
      JSON.stringify((h.rules as Rule[]).find((rule) => rule.id === id)!.conditions).replace(
        /("metric":"spend"[^{}]*"value":)[\d.]+/,
        '$1777',
      ),
    );
    h.afterPlan = () => change(id, { conditions: theirs });
    await follow(250);
    expect(patched()).not.toContain(id);
    expect((h.rules as Rule[]).find((rule) => rule.id === id)!.conditions).toEqual(theirs);
  });

  it('is tried again each day when Zernio does not take it now', async () => {
    const id = await moneyAlert();
    h.refused = [id];
    await follow(250);
    expect(patched()).not.toContain(id);
    expect(h.row.spend[ID]).toMatchObject({ waits: true });
    h.refused = [];
    h.patches = [];
    await follow(250, daysAgo(-1));
    expect(patched()).toEqual([id]);
  });
});

describe('a try that stops half way', () => {
  it('goes on at the next daily check, and asks no owner to bring the alerts together', async () => {
    await follow(250);
    const all = patched();
    expect(all.length).toBeGreaterThan(1);
    // Another save took the row after the first alert.
    Object.assign(h, { patches: [], holds: 0, stopHoldAt: 2, settings: settings() });
    await zernioHolds();
    h.row = { until: null, behind: false, written: {}, spend: {} };
    await expect(follow(250)).rejects.toThrow('another save');
    expect(patched()).toEqual(all.slice(0, 1));
    expect(h.row).toMatchObject({ until: null, behind: false, spend: { [ID]: { amount: 250, waits: true } } });
    h.patches = [];
    await follow(250, daysAgo(-1));
    expect(patched()).toEqual(all.slice(1));
    expect(h.row.spend[ID]).toMatchObject({ waits: false });
  });

  it('stays Madison’s when the settings did not take the number, and no alert moved', async () => {
    h.failWrite = true;
    await expect(follow(250)).rejects.toThrow('the database is away');
    expect([h.patches, spendNow(), h.row.behind]).toEqual([[], undefined, false]);
    h.failWrite = false;
    await follow(250, daysAgo(-1));
    expect(spendNow()).toBe(250);
    expect(h.patches.length).toBeGreaterThan(0);
  });

  it('stays Madison’s when the note was not stored, or the settings did not take a later number', async () => {
    const { usualSpendIn } = await import('../setup/follow-spend');
    const { chosenAccounts } = await import('../setup/setup-access');
    const from = () => usualSpendIn(chosenAccounts()[0]!, h.row.spend as Record<string, SpendNote>).from;
    h.failNote = true;
    await expect(follow(250)).rejects.toThrow('the database is away');
    // The note comes first: a number in the settings without one would be a person's for good.
    expect([spendNow(), from()]).toEqual([undefined, 'default']);
    h.failNote = false;
    await follow(250);
    h.failWrite = true;
    await expect(follow(400, daysAgo(-8))).rejects.toThrow('the database is away');
    expect([spendNow(), from()]).toEqual([250, 'account']);
    h.failWrite = false;
    await follow(400, daysAgo(-9));
    expect([spendNow(), from()]).toEqual([400, 'account']);
  });

  it('does not wait a week for a number that was noted and never stored', async () => {
    await follow(250);
    h.failWrite = true;
    await expect(follow(400, daysAgo(-8))).rejects.toThrow('the database is away');
    h.failWrite = false;
    // A read with no number in between.
    await follow(null, daysAgo(-9));
    expect(spendNow()).toBe(250);
    await follow(400, daysAgo(-10));
    expect(spendNow()).toBe(400);
  });

  it('leaves the mark of another ad account that is behind since a moment ago', async () => {
    h.onPatch = () => {
      h.row.behind = true;
    };
    await follow(250);
    expect([spendNow(), h.row.behind]).toEqual([250, true]);
  });

  it('is over once the number is stored: the number before, set again, is a person’s', async () => {
    h.settings = settings({ dailySpend: 100 });
    h.row.spend = { [ID]: note(100, 30) };
    await follow(250);
    h.settings = settings({ dailySpend: 100 });
    h.patches = [];
    await follow(250, daysAgo(-8));
    expect([spendNow(), h.patches]).toEqual([100, []]);
  });
});

describe('an ad account that is chosen again', () => {
  /** Another account came, and then this one again. */
  async function chosenAgain() {
    const { withNotedSpend } = await import('../setup/follow-spend');
    const { lookForAlertsBehind } = await import('../setup/check-settings');
    h.settings = (await withNotedSpend({} as never, ID))(settings());
    await lookForAlertsBehind(ID);
  }

  it('goes on as before while an alert waits, and asks no owner to help', async () => {
    const id = await moneyAlert();
    h.live = { [id]: 'open' };
    await follow(250);
    await chosenAgain();
    expect([spendNow(), h.row.behind]).toEqual([250, false]);
    Object.assign(h, { live: {}, patches: [] });
    await follow(250, daysAgo(-1));
    expect(patched()).toEqual([id]);
    expect(h.row.spend[ID]).toMatchObject({ waits: false });
  });

  it('asks no owner for an alert that a person narrowed: the usual spend does not move it', async () => {
    const id = await moneyAlert();
    const { schedule } = (h.rules as Rule[]).find((rule) => rule.id === id)!;
    change(id, { schedule: { ...schedule, quietHours: { from: '22:00', to: '06:00' } } });
    await follow(250);
    expect(h.row.spend[ID]).toMatchObject({ waits: false });
    await chosenAgain();
    // The daily check looks again, and leaves it as it is.
    expect([h.row.behind, h.row.spend[ID]]).toEqual([false, expect.objectContaining({ waits: true })]);
    h.patches = [];
    await follow(250, daysAgo(-1));
    expect([h.patches, h.row.spend[ID]]).toEqual([[], expect.objectContaining({ waits: false })]);
    await follow(400, daysAgo(-8));
    expect(spendNow()).toBe(400);
  });

  it('brings an alert along that a person gave back since, with the same spend', async () => {
    const id = await moneyAlert();
    const { schedule } = (h.rules as Rule[]).find((rule) => rule.id === id)!;
    change(id, { schedule: { ...schedule, quietHours: { from: '22:00', to: '06:00' } } });
    await follow(250);
    change(id, { schedule });
    h.patches = [];
    await chosenAgain();
    await follow(250, daysAgo(-1));
    expect(patched()).toEqual([id]);
  });

  it('keeps the newer number when a daily check stores one at the same time', async () => {
    const id = await moneyAlert();
    h.live = { [id]: 'open' };
    await follow(250);
    h.afterPlan = () => void (h.row.spend[ID] = note(400, 0));
    await chosenAgain();
    expect(h.row.spend[ID]).toEqual(note(400, 0, true));
  });

  it('asks an owner when its number is a person’s or the default', async () => {
    for (const [dailySpend, spend] of [
      [undefined, {}],
      [400, {}],
      [400, { [ID]: note(250, 1) }],
    ] as const) {
      h.settings = settings({ dailySpend: 1000 });
      await zernioHolds();
      const { markOf } = await import('../services/update-own-alerts');
      const written = Object.fromEntries((h.rules as Rule[]).map((rule) => [rule.id, [markOf(rule as never)]]));
      h.row = { until: null, behind: false, written, spend: { ...spend } };
      h.settings = settings({ dailySpend });
      const { lookForAlertsBehind } = await import('../setup/check-settings');
      await lookForAlertsBehind(ID);
      expect([dailySpend, h.row.behind]).toEqual([dailySpend, true]);
    }
  });

  it('asks an owner when something else than a money limit is behind', async () => {
    const id = await moneyAlert();
    h.live = { [id]: 'open' };
    await follow(250);
    const rule = (h.rules as Rule[]).find((one) => one.id === id)!;
    const { markOf } = await import('../services/update-own-alerts');
    // As an older version of Madison made it.
    change(id, { cooldownMinutes: 77 });
    h.row.written[id] = [markOf({ ...rule, cooldownMinutes: 77 } as never)];
    await chosenAgain();
    expect(h.row.behind).toBe(true);
  });
});

describe('two daily checks of one workspace that end together', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout'] }));
  afterEach(() => void vi.useRealTimers());

  it('the second one waits until the first one is through, and then moves its own alerts', async () => {
    h.row.until = 'the other check';
    const second = follow(250);
    await vi.advanceTimersByTimeAsync(30_000);
    expect([spendNow(), h.patches]).toEqual([undefined, []]);
    h.row.until = null;
    await vi.advanceTimersByTimeAsync(10_000);
    await second;
    expect(spendNow()).toBe(250);
    expect(patched().length).toBeGreaterThan(0);
  });

  it('it does not wait when its message has no time left', async () => {
    h.row.until = 'the other check';
    const { followSpend } = await import('../setup/follow-spend');
    await followSpend({ db: {} as never, customerId: ID, measured: 250, now: NOW, waitUntil: new Date(Date.now() + 5_000) });
    expect([spendNow(), h.patches]).toEqual([undefined, []]);
  });

  it('it gives up after two minutes, and changes nothing', async () => {
    h.row.until = 'the other check';
    const second = follow(250);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await second;
    expect([spendNow(), h.patches, h.row.spend, h.row.until]).toEqual([undefined, [], {}, 'the other check']);
  });
});

describe('a workspace that is not ready', () => {
  it('gets no change: suspended, its alerts still in the making, or changed by another save just now', async () => {
    h.suspended = true;
    await expect(follow(250)).rejects.toThrow('suspended');
    h.suspended = false;
    for (const state of ['making', 'ready']) {
      h.making = { state, lockedUntil: new Date(NOW.getTime() + 60_000) };
      await follow(250);
    }
    h.making = null;
    h.onClaim = () => {
      h.settings = settings({ dailySpend: 400 });
    };
    await follow(250);
    expect([spendNow(), h.patches, h.row.spend, h.row.until]).toEqual([400, [], {}, null]);
  });
});
