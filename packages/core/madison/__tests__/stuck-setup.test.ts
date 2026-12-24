import { expect, it, vi } from 'vitest';
import type { MadisonConfig, MadisonDb } from '../types';

const h = vi.hoisted(() => ({ row: vi.fn() }));
vi.mock('../repositories/rules-setup.repository', () => ({ findRulesSetup: h.row }));

import { stuckSetup } from '../setup/stuck-setup';

const NOW = new Date('2026-12-21T06:08:00Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

it.each([
  ['no row', null, null],
  ['the rules are made', { state: 'ready', nextTryAt: null, lockedUntil: null }, null],
  ['a try works now', { state: 'making', nextTryAt: null, lockedUntil: at(1), updatedAt: at(-14) }, null],
  ['a try held it and never ended', { state: 'making', nextTryAt: null, lockedUntil: at(-1), updatedAt: at(-16) }, 'stopped'],
  // An order on the queue: its hold was over from the start.
  ['an order waits for its turn', { state: 'making', nextTryAt: null, lockedUntil: at(-90), updatedAt: at(-89) }, null],
  ['an order never got its turn', { state: 'making', nextTryAt: null, lockedUntil: at(-91), updatedAt: at(-90) }, 'stopped'],
  ['a try failed, and the next one comes', { state: 'failed', nextTryAt: at(30), lockedUntil: null }, null],
  ['a try failed for good', { state: 'failed', nextTryAt: null, lockedUntil: null }, 'waits'],
  ['a try failed, and the next one does not start', { state: 'failed', nextTryAt: at(-1), lockedUntil: null }, 'waits'],
])('%s', async (_, row, how) => {
  h.row.mockResolvedValue(row && { ...row, failures: 3 });
  expect(await stuckSetup({} as MadisonDb, { config: {} as MadisonConfig, now: NOW })).toEqual(how && { how, failures: 3 });
});
