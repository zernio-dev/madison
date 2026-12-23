import { describe, expect, it } from 'vitest';

import { shiftDate } from '../schedule';
import { usualSpendOf } from '../usual-spend';

const TODAY = '2026-12-22';
const day = (ago: number, spend: number, campaignId = 'c1') => ({
  campaignId,
  campaignName: null,
  date: shiftDate(TODAY, -ago),
  spend,
  impressions: 1,
  clicks: 1,
  conversions: 0,
});
const days = (from: number, to: number, spend: number, campaignId?: string) =>
  Array.from({ length: to - from + 1 }, (_, index) => day(from + index, spend, campaignId));
const row = (platformCampaignId: string, spendInWindow = 1) => ({
  platformCampaignId,
  name: null,
  status: 'active',
  channelType: null,
  spendInWindow,
});
const spendOf = (daily: ReturnType<typeof day>[], inventory = [row('c1')]) =>
  usualSpendOf({ economics: { daily }, inventory, today: TODAY });

describe('usualSpendOf', () => {
  it('is the total of the last 30 full days, over 30, in two digits', () => {
    expect(spendOf([...days(1, 30, 40), ...days(1, 30, 3.4, 'c2')], [row('c1'), row('c2')])).toBe(43);
    expect(spendOf([day(0, 9000), ...days(1, 30, 1234), ...days(31, 60, 9000)])).toBe(1200);
    // Half of the days, as with an account that pauses often.
    expect(spendOf(days(1, 60, 100).filter((_, index) => index % 2 === 0))).toBe(50);
  });

  it('counts from the first day with spend when the account began less than 30 days ago', () => {
    expect(spendOf(days(1, 14, 100))).toBe(100);
    // Its last two days had no spend.
    expect(spendOf(days(3, 20, 100))).toBe(90);
    expect(spendOf(days(1, 30, 100))).toBe(100);
  });

  it('is not known for a new, a paused or a seasonal account', () => {
    expect(spendOf([], [])).toBeNull();
    expect(spendOf(days(1, 13, 100))).toBeNull();
    expect(spendOf([...days(1, 30, 0), ...days(31, 60, 100)])).toBeNull();
    // 13 days with spend, whatever the number of campaigns.
    expect(spendOf([...days(1, 13, 100), ...days(1, 13, 100, 'c2')], [row('c1'), row('c2')])).toBeNull();
  });

  it('is not known when the network had more rows than one read takes', () => {
    const economics = { daily: days(1, 30, 40), partial: true };
    expect(usualSpendOf({ economics, inventory: [row('c1')], today: TODAY })).toBeNull();
  });

  it('is not known when a campaign that spent was not read', () => {
    expect(spendOf(days(1, 30, 40), [row('c1'), row('c2', 500)])).toBeNull();
    expect(spendOf(days(1, 30, 40), [row('c1'), row('c2', 0)])).toBe(40);
  });
});
