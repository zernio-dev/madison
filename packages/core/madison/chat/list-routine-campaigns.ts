import { getDb } from '@madison/core/db';
import { listLatestScorecards } from '../repositories/scorecards.repository';
import { madisonWorkspace } from '../workspaces';
import type { ChatRoutineCampaigns } from './contract';

/** The workspace's accounts and campaigns a routine can be scoped to: the latest scorecard of each campaign, per account, biggest spender first. */
export async function listRoutineCampaigns({ workspaceId }: { workspaceId: string }): Promise<ChatRoutineCampaigns> {
  const db = getDb();
  const { accounts } = madisonWorkspace(workspaceId);
  const perAccount = await Promise.all(
    accounts.map(async (account) =>
      (await listLatestScorecards(db, { workspaceId, customerId: account.customerId })).map((row) => ({
        customerId: account.customerId,
        platform: account.platform,
        campaignId: row.campaignId,
        name: row.campaignName,
      })),
    ),
  );
  return { accounts: accounts.map(({ customerId, platform }) => ({ customerId, platform })), items: perAccount.flat() };
}
