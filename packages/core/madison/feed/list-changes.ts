import { listAdSetNames } from '@madison/core/ads';
import { getDb } from '@madison/core/db';
import { madisonAccount } from '../config';
import { countEvents, listChangeValues, listEvents } from '../repositories/events.repository';
import { findLatestSnapshot } from '../repositories/snapshots.repository';
import type { MadisonChangesExportQuery, MadisonChangesQuery } from '../schemas';
import type { ChangeItem, ChangesPage, EventFilter, EventRow, MadisonDb } from '../types';
import { toFeedFilter } from './map-rows';
import { toChangeItem } from './to-change-item';

/** The names of one account, and the ad groups that were asked for: one with no name is not asked for again. */
type AccountNames = { campaignNames: Map<string, string>; adGroupNames: Map<string, string>; asked: Set<string> };
/** The names of each account whose changes were described so far. */
export type KnownNames = Map<string | undefined, AccountNames>;

/** The campaign and ad group (ad set) names of one account's changes, beside the `known` ones: its latest snapshot and its stored ad sets. */
async function namesOf(
  db: MadisonDb,
  {
    workspaceId,
    customerId,
    events,
    known,
  }: { workspaceId: string; customerId: string | undefined; events: EventRow[]; known: AccountNames | undefined },
): Promise<AccountNames> {
  const account = madisonAccount(customerId);
  const ids = new Set(events.flatMap(({ adGroupId }) => (adGroupId && !known?.asked.has(adGroupId) ? [adGroupId] : [])));
  if (known && ids.size === 0) return known;
  const [snapshot, adGroupNames] = await Promise.all([
    known ? null : findLatestSnapshot(db, { workspaceId, customerId: account.customerId }),
    listAdSetNames({ accountId: account.socialAccountId, platformAdAccountId: account.customerId, platformAdSetIds: [...ids] }),
  ]);
  return {
    campaignNames: known?.campaignNames ?? new Map(snapshot?.payload.campaigns.map((campaign) => [campaign.id, campaign.name])),
    adGroupNames: new Map([...(known?.adGroupNames ?? []), ...adGroupNames]),
    asked: new Set([...(known?.asked ?? []), ...ids]),
  };
}

/** Each change in words, named from its own account of the workspace. `names`: kept from one read of a long list to the next. */
export async function describeChanges(
  db: MadisonDb,
  { workspaceId, events, names = new Map() }: { workspaceId: string; events: EventRow[]; names?: KnownNames },
): Promise<ChangeItem[]> {
  const customerIds = [...new Set(events.map((event) => event.customerId as string | undefined))];
  await Promise.all(
    (customerIds.length ? customerIds : [undefined]).map(async (customerId) => {
      const own = events.filter((event) => event.customerId === customerId);
      names.set(customerId, await namesOf(db, { workspaceId, customerId, events: own, known: names.get(customerId) }));
    }),
  );
  return events.flatMap((event) => {
    const { campaignNames, adGroupNames } = names.get(event.customerId) ?? names.values().next().value!;
    return toChangeItem({ event, campaignNames, adGroupNames });
  });
}

/** `everything` is the changes behind the dates, campaign and ad group; `picked` narrows it to what the filters of the Changes tab ask for. */
export function changeFilters({
  actor,
  resourceType,
  operation,
  client,
  movesSpend,
  origin,
  now = new Date(),
  ...window
}: MadisonChangesExportQuery & { workspaceId: string; now?: Date }): { everything: EventFilter; picked: EventFilter } {
  const everything = { ...toFeedFilter({ ...window, now }), type: 'change' as const, hideAutomation: origin !== 'automation' };
  return {
    everything,
    picked: {
      ...everything,
      actor,
      origin,
      change: { resourceType, operation, client },
      ...(movesSpend ? { severity: 'warn' as const } : {}),
    },
  };
}

/** The options ignore what is picked among them, so choosing one person or one tool does not empty the other menus. */
export async function listChanges({
  limit,
  skip,
  ...query
}: MadisonChangesQuery & { workspaceId: string; now?: Date }): Promise<ChangesPage> {
  const db = getDb();
  const { everything, picked } = changeFilters(query);
  const [events, total, actors, resourceTypes, clients] = await Promise.all([
    listEvents(db, { ...picked, limit, offset: skip }),
    countEvents(db, picked),
    listChangeValues(db, { ...everything, facet: 'actor' }),
    listChangeValues(db, { ...everything, facet: 'resourceType' }),
    listChangeValues(db, { ...everything, facet: 'client' }),
  ]);
  return {
    items: await describeChanges(db, { workspaceId: query.workspaceId, events }),
    total,
    options: { actors, resourceTypes, clients },
  };
}
