import type { z } from 'zod';
import { listAdObjects } from '../../zernio-api/ad-objects';
import type { scopeQuerySchema } from './contract';
import { accountOf, type Caller } from './manage-rules';
import { ownRulesApis } from './zernio-rules-api';

/** The ad objects of one ad account, by name, so that the form can pick them. Read only. */

/** More than a person can choose from by name: the list says it was cut, and the person narrows by search in Zernio's builder. */
const MAX_OBJECTS = 2000;

export interface ScopeObject {
  id: string;
  /** Zernio may hold an object without a name: then the id stands for it. */
  name: string;
  /** For an ad set or an ad: the name of its campaign, so two objects with one name can be told apart. */
  campaign: string | null;
}
export interface ScopeObjects {
  objects: ScopeObject[];
  /** True when the ad account has more objects than are listed. */
  cut: boolean;
}

export async function listScopeObjects({
  caller,
  customerId,
  level,
}: { caller: Caller } & z.infer<typeof scopeQuerySchema>): Promise<ScopeObjects> {
  const account = accountOf({ workspaceId: caller.workspaceId, customerId });
  const objects = await listAdObjects(ownRulesApis().api, { level, adAccountId: account.customerId, accountId: account.socialAccountId });
  const campaigns = level === 'campaign' ? new Map<string, string>() : new Map((await campaignNames(account)).entries());
  const rows = objects
    .map(({ id, name, campaignId, campaignName }) => ({
      id,
      name: name?.trim() || id,
      campaign: level === 'campaign' ? null : (campaignName ?? (campaignId ? campaigns.get(campaignId) : null) ?? null),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { objects: rows.slice(0, MAX_OBJECTS), cut: rows.length > MAX_OBJECTS };
}

async function campaignNames(account: { customerId: string; socialAccountId: string }): Promise<Map<string, string>> {
  const campaigns = await listAdObjects(ownRulesApis().api, {
    level: 'campaign',
    adAccountId: account.customerId,
    accountId: account.socialAccountId,
  });
  return new Map(campaigns.map(({ id, name }) => [id, name?.trim() || id]));
}
