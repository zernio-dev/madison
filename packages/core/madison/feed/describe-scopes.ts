import type { ScopeRow } from '../types';

export interface FeedScopes {
  campaigns: Array<{ id: string; name: string }>;
  adGroups: Array<{ id: string; name: string; campaignId: string | null }>;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** Events and some findings carry the id alone, so the watched campaigns and the synced ad sets fill in the names. */
export function describeScopes({
  rows,
  campaignNames,
  adSetNames,
}: {
  rows: ScopeRow[];
  campaignNames: Map<string, string>;
  adSetNames: Map<string, string>;
}): FeedScopes {
  const campaigns = new Map<string, string | null>();
  const adGroups = new Map<string, { name: string | null; campaignId: string | null }>();
  for (const row of rows) {
    if (row.campaignId)
      campaigns.set(row.campaignId, campaigns.get(row.campaignId) ?? row.campaignName ?? campaignNames.get(row.campaignId) ?? null);
    if (!row.adGroupId) continue;
    const known = adGroups.get(row.adGroupId);
    adGroups.set(row.adGroupId, {
      name: known?.name ?? row.adGroupName ?? adSetNames.get(row.adGroupId) ?? null,
      campaignId: row.campaignId ?? known?.campaignId ?? null,
    });
  }
  return {
    campaigns: Array.from(campaigns, ([id, name]) => ({ id, name: name ?? `Campaign ${id}` })).sort(byName),
    adGroups: Array.from(adGroups, ([id, { name, campaignId }]) => ({ id, name: name ?? `Ad group ${id}`, campaignId })).sort(byName),
  };
}
