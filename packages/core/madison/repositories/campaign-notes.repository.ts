import { and, asc, eq, inArray } from 'drizzle-orm';
import { madisonCampaignNotes } from '../../db/schema/madison-campaign-notes';
import type { CampaignNoteRow, MadisonDb } from '../types';

const t = madisonCampaignNotes;
const BY_CAMPAIGN = [t.workspaceId, t.customerId, t.campaignId];

/** Every noted campaign, or only `campaignIds` when given. */
export async function listNotes(
  db: MadisonDb,
  { workspaceId, customerId, campaignIds }: { workspaceId: string; customerId: string; campaignIds?: string[] },
): Promise<CampaignNoteRow[]> {
  if (campaignIds && campaignIds.length === 0) return [];
  return db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.customerId, customerId), ...(campaignIds ? [inArray(t.campaignId, campaignIds)] : [])))
    .orderBy(asc(t.campaignId));
}

/** Replaces Madison's note on the campaign and leaves the staff note alone. */
export async function upsertMadisonNote(
  db: MadisonDb,
  {
    workspaceId,
    customerId,
    campaignId,
    campaignName,
    note,
    now,
  }: {
    workspaceId: string;
    customerId: string;
    campaignId: string;
    campaignName: string | null;
    note: string;
    now: Date;
  },
): Promise<void> {
  await db
    .insert(t)
    .values({ workspaceId, customerId, campaignId, campaignName, madisonNote: note, madisonNoteAt: now })
    .onConflictDoUpdate({ target: BY_CAMPAIGN, set: { campaignName, madisonNote: note, madisonNoteAt: now, updatedAt: now } });
}

/** Sets the staff note on the campaign (null clears it) and leaves Madison's note alone. */
export async function setStaffNote(
  db: MadisonDb,
  {
    workspaceId,
    customerId,
    campaignId,
    campaignName,
    note,
    actor,
    now,
  }: {
    workspaceId: string;
    customerId: string;
    campaignId: string;
    campaignName: string | null;
    note: string | null;
    actor: string;
    now: Date;
  },
): Promise<CampaignNoteRow> {
  const [row] = await db
    .insert(t)
    .values({ workspaceId, customerId, campaignId, campaignName, staffNote: note, staffNoteBy: actor, staffNoteAt: now })
    .onConflictDoUpdate({
      target: BY_CAMPAIGN,
      set: { campaignName, staffNote: note, staffNoteBy: actor, staffNoteAt: now, updatedAt: now },
    })
    .returning();
  return row;
}
