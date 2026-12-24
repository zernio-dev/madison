import { beforeEach, expect, it, vi } from 'vitest';
import { madisonAccounts } from '../config';
import { checkOf, madisonRules } from '../rules/definitions';
import type { CheckKey, MadisonDb } from '../types';

const h = vi.hoisted(() => ({ own: vi.fn(), row: vi.fn() }));
vi.mock('../repositories/own-rules.repository', () => ({ findOwnRuleIds: h.own }));
vi.mock('../repositories/rules-setup.repository', () => ({ findRulesSetup: h.row }));

import { notMadeChecks } from '../setup/not-made-checks';

const config = madisonAccounts().find(({ platform }) => platform === 'google')!;
/** The stored ids of all rules of these checks. */
const idsOf = (...checks: CheckKey[]) =>
  Object.fromEntries(
    madisonRules(config)
      .filter(({ checkKey }) => checks.includes(checkKey))
      .map((rule, index) => [`r-${index}`, checkOf(rule)]),
  );
const ask = () => notMadeChecks({} as MadisonDb, { config, checks: ['zero-delivery', 'spend-pace', 'status-flip'] });

beforeEach(() => {
  h.own.mockResolvedValue(idsOf('spend-pace'));
  h.row.mockResolvedValue({ state: 'ready' });
});

it('names a check whose rule Madison never made, although its set-up ended well', async () => {
  // The rule of the second one was made, so it is off or gone since. The third one is nothing that Madison makes.
  expect(await ask()).toEqual(['zero-delivery']);
  h.own.mockResolvedValue(null);
  expect(await ask()).toEqual(['zero-delivery', 'spend-pace']);
});

it('names none while the set-up goes on, waits, or failed: that has a line of its own', async () => {
  for (const row of [null, { state: 'making' }, { state: 'failed' }]) {
    h.row.mockResolvedValue(row);
    expect(await ask()).toEqual([]);
  }
});
