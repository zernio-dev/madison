import { shiftDate } from './schedule';
import type { CampaignEconomics, CampaignInventoryRow } from './types';

/**
 * What an ad account usually spends a day, from the spend that the daily check reads already: the total of the last 30 full days, over
 * 30, in the account's currency. An account that began to spend after that (the read goes back about 9 weeks) is measured from its first
 * day on. Workers-safe.
 */
const USUAL_SPEND_DAYS = 30;
/** With fewer days with spend there is no usual day yet, or no more (a paused or a seasonal account): the number of before stays. */
const MIN_DAYS_WITH_SPEND = 14;

const daysBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/** Two digits that count (43, 1,200): cents more or less are no other usual day. */
const rounded = (amount: number): number => Number(amount.toPrecision(2));

/**
 * Null when the numbers do not say it: too few days with spend, or a campaign or a page of rows that was not read, which would make the
 * total too small.
 */
export function usualSpendOf({
  economics,
  inventory,
  today,
}: {
  economics: CampaignEconomics;
  inventory: CampaignInventoryRow[];
  /** The account's date. */
  today: string;
}): number | null {
  if (economics.partial) return null;
  const read = new Set(economics.daily.map(({ campaignId }) => campaignId));
  if (inventory.some(({ platformCampaignId, spendInWindow }) => spendInWindow > 0 && !read.has(platformCampaignId))) return null;
  const from = shiftDate(today, -USUAL_SPEND_DAYS);
  const days = economics.daily.filter(({ date, spend }) => date >= from && date < today && spend > 0);
  if (new Set(days.map(({ date }) => date)).size < MIN_DAYS_WITH_SPEND) return null;
  const began = economics.daily.reduce((first, { date, spend }) => (spend > 0 && date < first ? date : first), today);
  const count = began <= from ? USUAL_SPEND_DAYS : daysBetween(began, today);
  return rounded(days.reduce((total, { spend }) => total + spend, 0) / count);
}
