import { getDb } from '@madison/core/db';
import { madisonAccounts, madisonAccountsOf, type MadisonPlatform } from '../config';
import { listNotes } from '../repositories/campaign-notes.repository';
import { listFeedItems } from '../repositories/feed-items.repository';
import { listLiveProblems } from '../repositories/findings.repository';
import { listLatestReviews } from '../repositories/reviews.repository';
import { listScorecardSeries } from '../repositories/scorecards.repository';
import { findLatestSnapshot } from '../repositories/snapshots.repository';
import { accountClock, shiftDate } from '../schedule';
import type { CampaignDetail, CampaignNotes, CampaignNoteRow, FindingRow, MadisonDb, Problem } from '../types';
import { toFeedItem, toProblem } from './map-rows';

const NAME_LOOKBACK_DAYS = 90;
const FEED_ITEMS_SHOWN = 20;

const iso = (date: Date | null) => (date ? date.toISOString() : null);

export function toCampaignNotes(note: CampaignNoteRow | null): CampaignNotes {
  return {
    staffNote: note?.staffNote ?? null,
    staffNoteBy: note?.staffNoteBy ?? null,
    staffNoteAt: iso(note?.staffNoteAt ?? null),
    madisonNote: note?.madisonNote ?? null,
    madisonNoteAt: iso(note?.madisonNoteAt ?? null),
  };
}

async function describeProblems(db: MadisonDb, { workspaceId, rows }: { workspaceId: string; rows: FindingRow[] }): Promise<Problem[]> {
  const findingIds = rows.map((row) => row.id);
  const reviews = await listLatestReviews(db, { workspaceId, findingIds });
  return rows.map((row) => toProblem({ row, review: reviews.get(row.id) ?? null }));
}

/** The account the campaign is on: the one `platform` names, else the one whose latest snapshot holds it, else Google. */
export async function accountOfCampaign(
  db: MadisonDb,
  { workspaceId, campaignId, platform }: { workspaceId: string; campaignId: string; platform?: MadisonPlatform },
) {
  const accounts = madisonAccountsOf(platform);
  if (accounts.length === 1) return accounts[0];
  const snapshots = await Promise.all(accounts.map((account) => findLatestSnapshot(db, { workspaceId, customerId: account.customerId })));
  return (
    accounts.find((_, index) => snapshots[index]?.payload.campaigns.some((campaign) => campaign.id === campaignId)) ?? madisonAccounts()[0]
  );
}

/** Null when nothing was ever recorded about the campaign: no scorecard, no open problem, no note. */
export async function readCampaign({
  workspaceId,
  campaignId,
  platform,
  now = new Date(),
}: {
  workspaceId: string;
  campaignId: string;
  platform?: MadisonPlatform;
  now?: Date;
}): Promise<CampaignDetail | null> {
  const db = getDb();
  const account = await accountOfCampaign(db, { workspaceId, campaignId, platform });
  const customerId = account.customerId;
  const today = accountClock({ now, timeZone: account.timeZone }).date;
  const [series, live, notes, feedRows] = await Promise.all([
    listScorecardSeries(db, { workspaceId, customerId, campaignId, since: shiftDate(today, -NAME_LOOKBACK_DAYS) }),
    listLiveProblems(db, { workspaceId, customerId }),
    listNotes(db, { workspaceId, customerId, campaignIds: [campaignId] }),
    listFeedItems(db, { workspaceId, customerId, since: null, campaignId, limit: FEED_ITEMS_SHOWN, offset: 0 }),
  ]);
  const findings = live.filter((finding) => finding.scope.campaignId === campaignId);
  const note = notes[0] ?? null;
  const latest = series[series.length - 1] ?? null;
  if (!latest && findings.length === 0 && !note) return null;
  const signals = await describeProblems(db, { workspaceId, rows: findings });
  const campaignName = latest?.campaignName ?? note?.campaignName ?? findings[0]?.scope.campaignName ?? null;
  const campaignNames = new Map(campaignName ? [[campaignId, campaignName]] : []);
  return {
    campaignId,
    campaignName,
    notes: toCampaignNotes(note),
    signals,
    feedItems: feedRows.map((row) => toFeedItem({ row, campaignNames })),
  };
}
