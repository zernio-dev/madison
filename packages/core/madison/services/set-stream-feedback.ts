import { getDb } from '@madison/core/db';
import { toFeedItem } from '../feed/map-rows';
import { setFeedItemFeedback } from '../repositories/feed-items.repository';
import { findLatestSnapshot } from '../repositories/snapshots.repository';
import type { FeedItem, ReviewFeedback } from '../types';
import { workspaceCustomerIds } from '../workspaces';

/** Null when the item is of no account Madison watches. */
export async function setStreamFeedback({
  workspaceId,
  itemId,
  feedback,
  note,
  actor,
  now = new Date(),
}: {
  workspaceId: string;
  itemId: string;
  feedback: ReviewFeedback;
  note: string | null;
  actor: string;
  now?: Date;
}): Promise<FeedItem | null> {
  const db = getDb();
  const row = await setFeedItemFeedback(db, {
    workspaceId,
    itemId,
    customerId: workspaceCustomerIds(workspaceId),
    feedback,
    note,
    actor,
    now,
  });
  if (!row) return null;
  const snapshot = await findLatestSnapshot(db, { workspaceId, customerId: row.customerId });
  return toFeedItem({ row, campaignNames: new Map(snapshot?.payload.campaigns.map((campaign) => [campaign.id, campaign.name])) });
}
