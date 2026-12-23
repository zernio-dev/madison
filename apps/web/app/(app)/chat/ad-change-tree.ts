import type { AdChangeLevel, AdChangeParent, PlacedAdChange } from '@madison/core/ads/zernio-reads';
import type { MadisonStagedAdChange } from '@madison/core/madison';

/** `alsoIn`: the names of other chats that also staged a change for the same campaign (cloud only). */
export type StagedAdChange = PlacedAdChange<MadisonStagedAdChange> & { alsoIn?: string[] };

export type LevelFilter = 'all' | AdChangeLevel;

/** An object in the tree with the changes to the object itself, and the writes at no level that act inside it (its keywords, its assets). */
interface ObjectNode {
  key: string;
  parent: AdChangeParent | null;
  changes: StagedAdChange[];
}

interface AdGroupNode extends ObjectNode {
  ads: ObjectNode[];
}

interface CampaignNode extends ObjectNode {
  adGroups: AdGroupNode[];
}

export interface AccountNode {
  key: string;
  platform: string;
  adAccountId: string;
  name: string | null;
  campaigns: CampaignNode[];
  /** Staged writes that name no campaign, ad group or ad, shown apart. */
  other: StagedAdChange[];
}

const LEVEL_RANK: Record<AdChangeLevel, number> = { campaign: 0, ad_group: 1, ad: 2, other: 3 };

const levelOf = (change: StagedAdChange): AdChangeLevel => change.level ?? 'other';

/**
 * A new object has no id yet, so it is told apart by its name; one with neither shares the "unknown" node. A campaign or
 * ad group a new ad makes with itself (status `new`) is that ad's own: a second ad with the same name makes a second one.
 */
function nodeKey({ parent, change }: { parent: AdChangeParent | null; change: StagedAdChange }): string {
  if (parent?.id) return `id:${parent.id}`;
  if (parent?.status === 'new') return `with:${change.id}`;
  return parent?.name ? `new:${parent.name}` : 'unknown';
}

export function countByLevel(changes: StagedAdChange[]): Record<AdChangeLevel, number> {
  const counts: Record<AdChangeLevel, number> = { campaign: 0, ad_group: 0, ad: 0, other: 0 };
  for (const change of changes) counts[levelOf(change)] += 1;
  return counts;
}

function childOf<Node extends ObjectNode>({
  nodes,
  parentKey,
  parent,
  change,
  create,
}: {
  nodes: Node[];
  parentKey: string;
  parent: AdChangeParent | null;
  change: StagedAdChange;
  create: (base: ObjectNode) => Node;
}): Node {
  const key = `${parentKey}|${nodeKey({ parent, change })}`;
  const existing = nodes.find((node) => node.key === key);
  if (existing) return existing;
  const node = create({ key, parent, changes: [] });
  nodes.push(node);
  return node;
}

function accountOf({ accounts, change }: { accounts: Map<string, AccountNode>; change: StagedAdChange }): AccountNode {
  const key = `${change.platform}|${change.adAccountId}`;
  const existing = accounts.get(key);
  if (existing) return existing;
  const node: AccountNode = {
    key,
    platform: change.platform,
    adAccountId: change.adAccountId,
    name: change.adAccountName ?? null,
    campaigns: [],
    other: [],
  };
  accounts.set(key, node);
  return node;
}

/**
 * Where the tree shows a change: at its level, or, for a write at no level, under the deepest object its request names.
 * One whose campaign is not known stays apart: it shows its ids itself, which says more than an unnamed campaign.
 */
function depthOf(change: StagedAdChange): AdChangeLevel {
  const level = levelOf(change);
  if (level !== 'other') return level;
  if (!change.campaign) return 'other';
  if (!change.adGroup) return 'campaign';
  return change.ad ? 'ad' : 'ad_group';
}

function place({ account, change }: { account: AccountNode; change: StagedAdChange }) {
  const level = depthOf(change);
  if (level === 'other') {
    account.other.push(change);
    return;
  }
  const campaign = childOf({
    nodes: account.campaigns,
    parentKey: account.key,
    parent: change.campaign,
    change,
    create: (base) => ({ ...base, adGroups: [] }),
  });
  if (level === 'campaign') {
    campaign.changes.push(change);
    return;
  }
  const adGroup = childOf({
    nodes: campaign.adGroups,
    parentKey: campaign.key,
    parent: change.adGroup,
    change,
    create: (base) => ({ ...base, ads: [] }),
  });
  if (level === 'ad_group') {
    adGroup.changes.push(change);
    return;
  }
  childOf({ nodes: adGroup.ads, parentKey: adGroup.key, parent: change.ad, change, create: (base) => base }).changes.push(change);
}

/** The changes by ad account, then campaign, ad group and ad, in the order they were listed; `filter` keeps one level only, under its parents. */
export function buildAdChangeTree({ changes, filter }: { changes: StagedAdChange[]; filter: LevelFilter }): AccountNode[] {
  const accounts = new Map<string, AccountNode>();
  for (const change of changes) {
    if (filter !== 'all' && levelOf(change) !== filter) continue;
    place({ account: accountOf({ accounts, change }), change });
  }
  return [...accounts.values()];
}

/** A delete staged as its request, at a level: it goes after every other change, its children's deletes first. */
const DELETE_RANK: Record<Exclude<AdChangeLevel, 'other'>, number> = { ad: 4, ad_group: 5, campaign: 6 };

function rankOf(change: StagedAdChange): number {
  const level = levelOf(change);
  return level !== 'other' && change.request?.method.toUpperCase() === 'DELETE' ? DELETE_RANK[level] : LEVEL_RANK[level];
}

/**
 * The order a batch decides in: campaigns before their ad groups before their ads, so a parent a change needs exists
 * first; then the writes at no level; then the deletes staged as their request (Zernio's delete routes), of ads, ad
 * groups and campaigns in that order, so no other change of the batch waits on an object it already deleted. Oldest
 * first within a rank.
 */
export function batchOrder(changes: StagedAdChange[]): StagedAdChange[] {
  return [...changes].sort((a, b) => rankOf(a) - rankOf(b) || a.createdAt.localeCompare(b.createdAt));
}

export interface PlatformNode {
  platform: string;
  accounts: AccountNode[];
  /** The changes in all its ad accounts. */
  total: number;
}

const changesIn = (account: AccountNode) =>
  account.other.length +
  account.campaigns.reduce(
    (sum, campaign) =>
      sum +
      campaign.changes.length +
      campaign.adGroups.reduce(
        (inner, group) => inner + group.changes.length + group.ads.reduce((ads, ad) => ads + ad.changes.length, 0),
        0,
      ),
    0,
  );

/** The ad accounts by network, each network once, in the order the networks first come. */
export function groupByPlatform(accounts: AccountNode[]): PlatformNode[] {
  const platforms = new Map<string, PlatformNode>();
  for (const account of accounts) {
    const node = platforms.get(account.platform) ?? { platform: account.platform, accounts: [], total: 0 };
    node.accounts.push(account);
    node.total += changesIn(account);
    platforms.set(account.platform, node);
  }
  return [...platforms.values()];
}
