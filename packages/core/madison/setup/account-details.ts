import { getDb } from '../../db';
import { activeCompanyConfig } from '../active-workspace';
import { madisonAccounts } from '../config';
import { sumKpis } from '../report-figures';
import { listNewestDayScorecards } from '../repositories/scorecards.repository';
import { findLastGoodSweeps } from '../repositories/sweeps.repository';
import type { AccountDetails } from './account-details-contract';

/** The ad accounts of this install's or workspace's own settings, from the settings and Madison's database. It asks Zernio nothing. */
export async function readAccountDetails(): Promise<AccountDetails[]> {
  // Never the placeholders that config.ts has while no ad account is chosen.
  const named = new Set(activeCompanyConfig().accounts?.map(({ customerId }) => customerId));
  const accounts = madisonAccounts().filter(({ customerId }) => named.has(customerId));
  if (accounts.length === 0) return [];
  const db = getDb();
  const scope = { workspaceId: accounts[0].workspaceId, customerId: accounts.map(({ customerId }) => customerId) };
  const [checks, scorecards] = await Promise.all([findLastGoodSweeps(db, scope), listNewestDayScorecards(db, scope)]);
  return accounts.map(({ platform, customerId, enabled, currency, timeZone }) => {
    const kpis = sumKpis({ rows: scorecards.filter((row) => row.customerId === customerId) });
    return {
      platform,
      customerId,
      monitored: enabled,
      currency,
      timeZone,
      lastCheckAt: checks.get(customerId)?.toISOString() ?? null,
      spend: kpis && { amount: kpis.spend, from: kpis.from, to: kpis.to },
    };
  });
}
