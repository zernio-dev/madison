import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  chosen: undefined as Array<{ customerId: string }> | undefined,
  accounts: [] as object[],
  findLastGoodSweeps: vi.fn(),
  listNewestDayScorecards: vi.fn(),
}));
vi.mock('../../db', () => ({ getDb: () => 'db' }));
vi.mock('../active-workspace', () => ({ activeCompanyConfig: () => ({ accounts: h.chosen }) }));
vi.mock('../config', () => ({ madisonAccounts: () => h.accounts }));
vi.mock('../repositories/sweeps.repository', () => ({ findLastGoodSweeps: h.findLastGoodSweeps }));
vi.mock('../repositories/scorecards.repository', () => ({ listNewestDayScorecards: h.listNewestDayScorecards }));

import { readAccountDetails } from '../setup/account-details';

const account = (platform: string, customerId: string, over: object = {}) => ({
  workspaceId: 'w',
  platform,
  customerId,
  enabled: true,
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
  ...over,
});
const scored = (customerId: string, spend: number) => ({
  customerId,
  date: '2026-12-19',
  windows: { recent: { spend, impressions: 1, clicks: 1, conversions: 0, from: '2026-12-14', to: '2026-12-20' } },
});

beforeEach(() => {
  h.chosen = [{ customerId: '1' }, { customerId: 'act_2' }];
  h.accounts = [account('google', '1'), account('meta', 'act_2', { enabled: false, currency: 'USD', timeZone: 'America/New_York' })];
  h.findLastGoodSweeps.mockReset().mockResolvedValue(new Map([['1', new Date('2026-12-21T09:07:00Z')]]));
  h.listNewestDayScorecards.mockReset().mockResolvedValue([scored('1', 10.5), scored('1', 4.25)]);
});

describe('readAccountDetails', () => {
  it('gives the settings, the last good check and the spend of each ad account on its own', async () => {
    expect(await readAccountDetails()).toEqual([
      {
        platform: 'google',
        customerId: '1',
        monitored: true,
        currency: 'EUR',
        timeZone: 'Europe/Madrid',
        lastCheckAt: '2026-12-21T09:07:00.000Z',
        spend: { amount: 14.75, from: '2026-12-14', to: '2026-12-20' },
      },
      {
        platform: 'meta',
        customerId: 'act_2',
        monitored: false,
        currency: 'USD',
        timeZone: 'America/New_York',
        lastCheckAt: null,
        spend: null,
      },
    ]);
    const scope = { workspaceId: 'w', customerId: ['1', 'act_2'] };
    expect(h.findLastGoodSweeps).toHaveBeenCalledWith('db', scope);
    expect(h.listNewestDayScorecards).toHaveBeenCalledWith('db', scope);
  });
  it('shows no placeholder account and asks the database nothing while none is chosen', async () => {
    h.chosen = undefined;
    expect(await readAccountDetails()).toEqual([]);
    expect(h.findLastGoodSweeps).not.toHaveBeenCalled();
  });
});
