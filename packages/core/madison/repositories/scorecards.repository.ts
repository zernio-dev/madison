import { and, asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { inCustomers, type CustomerScope } from './customer-scope';
import { madisonCampaignScorecards } from '../../db/schema/madison-campaign-scorecards';
import type { MadisonDb, ScorecardInsert, ScorecardRow } from '../types';

const t = madisonCampaignScorecards;

/** A daily sweep run twice for the same date rewrites its rows. Returns how many rows were written. */
export async function upsertScorecards(db: MadisonDb, rows: ScorecardInsert[]): Promise<number> {
  if (rows.length === 0) return 0;
  const written = await db
    .insert(t)
    .values(rows)
    .onConflictDoUpdate({
      target: [t.workspaceId, t.customerId, t.campaignId, t.date],
      set: {
        campaignName: sql`excluded.campaign_name`,
        channelType: sql`excluded.channel_type`,
        day: sql`excluded.day`,
        windows: sql`excluded.windows`,
        cpa: sql`excluded.cpa`,
        efficiency: sql`excluded.efficiency`,
        impressionShare: sql`excluded.impression_share`,
        adStrength: sql`excluded.ad_strength`,
        updatedAt: new Date(),
      },
    })
    .returning({ id: t.id });
  return written.length;
}

/** The newest scorecard of each campaign, whatever date it was scored on. */
export async function listLatestScorecards(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: CustomerScope },
): Promise<ScorecardRow[]> {
  const latestOfItsCampaign = sql`${t.id} = (
    select latest.id from ${t} as latest
    where latest.workspace_id = ${t.workspaceId} and latest.customer_id = ${t.customerId} and latest.campaign_id = ${t.campaignId}
    order by latest.date desc limit 1
  )`;
  return db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), latestOfItsCampaign))
    .orderBy(desc(sql`(${t.windows}->'w0'->>'spend')::float`), asc(t.campaignId));
}

/** The scorecards of the newest day that each ad account was scored on: the campaigns that its last daily report counts. */
export async function listNewestDayScorecards(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: CustomerScope },
): Promise<ScorecardRow[]> {
  const newestDayOfItsAccount = sql`${t.date} = (
    select max(latest.date) from ${t} as latest
    where latest.workspace_id = ${t.workspaceId} and latest.customer_id = ${t.customerId}
  )`;
  return db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), newestDayOfItsAccount));
}

export async function listScorecardSeries(
  db: MadisonDb,
  { workspaceId, customerId, campaignId, since }: { workspaceId: string; customerId: CustomerScope; campaignId: string; since: string },
): Promise<ScorecardRow[]> {
  return db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), eq(t.campaignId, campaignId), gte(t.date, since)))
    .orderBy(asc(t.date));
}

export async function listScorecardsForDate(
  db: MadisonDb,
  { workspaceId, customerId, date }: { workspaceId: string; customerId: CustomerScope; date: string },
): Promise<ScorecardRow[]> {
  return db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), eq(t.date, date)))
    .orderBy(asc(t.campaignId));
}

export async function listScorecardsForDates(
  db: MadisonDb,
  { workspaceId, customerId, dates }: { workspaceId: string; customerId: CustomerScope; dates: string[] },
): Promise<ScorecardRow[]> {
  if (dates.length === 0) return [];
  return db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), inArray(t.date, dates)));
}

/** Deletes the scorecards scored before `olderThan` (a date); returns how many. */
export async function pruneScorecards(
  db: MadisonDb,
  { workspaceId, customerId, olderThan }: { workspaceId: string; customerId: CustomerScope; olderThan: string },
): Promise<number> {
  const deleted = await db
    .delete(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), lt(t.date, olderThan)))
    .returning({ id: t.id });
  return deleted.length;
}
