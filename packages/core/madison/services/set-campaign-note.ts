import { getDb } from '@madison/core/db';
import type { MadisonPlatform } from '../config';
import { accountOfCampaign, toCampaignNotes } from '../feed/read-campaign';
import { setStaffNote } from '../repositories/campaign-notes.repository';
import { findLatestSnapshot } from '../repositories/snapshots.repository';
import type { CampaignNotes } from '../types';

/** Writes the staff note on a campaign; an empty note clears it. */
export async function setCampaignNote({
  workspaceId,
  campaignId,
  platform,
  note,
  actor,
  now = new Date(),
}: {
  workspaceId: string;
  campaignId: string;
  platform?: MadisonPlatform;
  note: string | null;
  actor: string;
  now?: Date;
}): Promise<CampaignNotes> {
  const db = getDb();
  const { customerId } = await accountOfCampaign(db, { workspaceId, campaignId, platform });
  const snapshot = await findLatestSnapshot(db, { workspaceId, customerId });
  const campaignName = snapshot?.payload.campaigns.find((campaign) => campaign.id === campaignId)?.name ?? null;
  const row = await setStaffNote(db, { workspaceId, customerId, campaignId, campaignName, note: note || null, actor, now });
  return toCampaignNotes(row);
}
