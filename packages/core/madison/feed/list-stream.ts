import { getDb } from '@madison/core/db';
import { listJobsBySweeps, listReviewJobs } from '../repositories/agent-jobs.repository';
import { reportDateOf, sumFigures, sumKpis } from '../report-figures';
import { reviewRunningSince, reviewStateOf } from '../jobs/review-state';
import { listFeedItems } from '../repositories/feed-items.repository';
import { listScorecardsForDates } from '../repositories/scorecards.repository';
import { findLatestSnapshot } from '../repositories/snapshots.repository';
import { listReportSweeps } from '../repositories/sweeps.repository';
import type { MadisonStreamQuery } from '../schemas';
import type {
  AgentJobRow,
  AlertAssessment,
  CustomerScope,
  AlertReview,
  AlertUsefulness,
  FeedItemRow,
  MadisonDb,
  ReportItem,
  ReportWriteUp,
  StreamEntry,
  StreamPage,
} from '../types';
import { assessAlerts } from './assess-alerts';
import { accountOfRow, customerIdsOf, reportsSince, toFeedFilter, toFeedItem } from './map-rows';

/** The window is days of a few items each; this only keeps "all time" from reading the whole history for one page. */
const READ_CAP = 300;
const REPORT_KIND = { daily: 'brief', weekly: 'weekly' } as const;

const REPORT_REVIEW_STALE_MS = 2 * 60 * 60 * 1000;

/**
 * Null for a report with no write-up and no review running: one never asked for, never back, or whose review failed stays out of the Feed whole
 * instead of showing its figures alone. A failed review shows on the Checks card.
 */
function writeUpOf({ written, reviews, now }: { written: boolean; reviews: AgentJobRow[]; now: Date }): ReportWriteUp | null {
  if (written) return 'written';
  return reviews.some((job) => job.status === 'requested' && now.getTime() - job.requestedAt.getTime() < REPORT_REVIEW_STALE_MS)
    ? 'waiting'
    : null;
}

function toReportItem({ row, campaignNames }: { row: FeedItemRow; campaignNames: Map<string, string> }): ReportItem {
  return { ...toFeedItem({ row, campaignNames }), writeup: row.writeup };
}

const isReportRow = (row: FeedItemRow) => row.kind === 'brief' || row.kind === 'weekly';

/** What Madison wrote about one campaign on a report: her read of it and its watchlist line, nothing about the rest of the account. Null when she said nothing about it. */
function narrowToCampaign({ item, campaignId }: { item: ReportItem; campaignId: string }): ReportItem | null {
  if (!item.writeup) return null;
  const campaigns = item.writeup.campaigns.filter((read) => read.campaignId === campaignId);
  const watchlist = item.writeup.watchlist.filter((watch) => watch.campaignId === campaignId);
  if (campaigns.length === 0 && watchlist.length === 0) return null;
  return { ...item, actions: [], writeup: { noticing: [], fyi: [], changes: [], campaigns, watchlist } };
}

/**
 * What Madison published, newest first, in one stream (narrowed by `kind`): alerts, and every daily or weekly report with the brief or review
 * written on the same run (a report no review was asked for, or whose review failed, is left out). Importance is the alerts' own,
 * so picking it drops every report. Picking a campaign narrows a report to it: that campaign's figures, Madison's read of it and its watchlist
 * line; a report she said nothing about it on drops out. Cleared items, and the reports they were written on, stay out; `showCleared` lists only them.
 */
export async function listStream({
  limit,
  skip,
  kind: kinds,
  importance,
  showCleared = false,
  now = new Date(),
  ...window
}: MadisonStreamQuery & { workspaceId: string; now?: Date }): Promise<StreamPage> {
  const db = getDb();
  const { workspaceId, customerId, since, campaignId } = toFeedFilter({ ...window, now });
  const mayHaveReports = !importance && (kinds === undefined || kinds.some((kind) => kind === 'brief' || kind === 'weekly'));
  // Also the start of the one read of the items, which holds the write-ups of the reports: an older item is left out below.
  const reportsFrom = mayHaveReports ? reportsSince({ ...window, since, now }) : since;
  const [read, sweeps, snapshots, accountReports] = await Promise.all([
    listFeedItems(db, {
      workspaceId,
      customerId,
      since: reportsFrom,
      campaignId,
      kinds,
      importance,
      showCleared: true,
      limit: READ_CAP,
      offset: 0,
    }),
    mayHaveReports ? listReportSweeps(db, { workspaceId, customerId, since: reportsFrom, limit: READ_CAP }) : [],
    Promise.all(customerIdsOf(customerId).map((id) => findLatestSnapshot(db, { workspaceId, customerId: id }))),
    // A report's write-up is about the whole account, so a campaign filter would never read it.
    mayHaveReports && campaignId
      ? listFeedItems(db, {
          workspaceId,
          customerId,
          since: reportsFrom,
          kinds: ['brief', 'weekly'],
          showCleared: true,
          limit: READ_CAP,
          offset: 0,
        })
      : null,
  ]);
  const rows = importance ? read.filter((row) => !isReportRow(row)) : read;
  const reportRows = accountReports ?? rows;
  const reportDates = sweeps.flatMap((sweep) => (sweep.report ? [reportDateOf(sweep.report)] : []));
  const [jobs, scorecards] = await Promise.all([
    listJobsBySweeps(db, { workspaceId, customerId, sweepIds: sweeps.map((sweep) => sweep.id) }),
    listScorecardsForDates(db, { workspaceId, customerId, dates: reportDates }),
  ]);
  const campaignNames = new Map(
    snapshots.flatMap((snapshot) => snapshot?.payload.campaigns.map((campaign) => [campaign.id, campaign.name] as const) ?? []),
  );
  const attached = new Set<string>();
  const entries: StreamEntry[] = [];
  for (const sweep of sweeps) {
    const { report } = sweep;
    if (!report || (kinds && !kinds.includes(REPORT_KIND[report.kind]))) continue;
    const sweepJobs = jobs.filter((job) => job.sweepId === sweep.id);
    const jobIds = new Set(sweepJobs.map((job) => job.id));
    const written = reportRows.find((row) => jobIds.has(row.sourceJobId) && isReportRow(row));
    const account = accountOfRow(sweep.customerId);
    if (written) attached.add(written.id);
    if (Boolean(written?.dismissedAt) !== showCleared) continue;
    const writeUp = writeUpOf({
      written: Boolean(written),
      reviews: sweepJobs.filter((job) => job.kind === 'daily-review' || job.kind === 'weekly-review'),
      now,
    });
    if (!writeUp) continue;
    const whole = written ? toReportItem({ row: written, campaignNames }) : null;
    const item = whole && campaignId ? narrowToCampaign({ item: whole, campaignId }) : whole;
    if (campaignId && !item) continue;
    const date = reportDateOf(report);
    const scored = scorecards.filter(
      (row) =>
        row.date === date &&
        (row.customerId ?? account.customerId) === account.customerId &&
        (!campaignId || row.campaignId === campaignId),
    );
    const builtAt = (sweep.finishedAt ?? sweep.startedAt).toISOString();
    entries.push({
      type: 'report',
      id: sweep.id,
      at: builtAt,
      kind: REPORT_KIND[report.kind],
      entry: {
        id: sweep.id,
        platform: account.platform,
        currency: account.currency,
        builtAt,
        report,
        figures: sumFigures({ rows: scored, to: date }),
        kpis: sumKpis({ rows: scored }),
        item,
        writeUp,
        campaign: campaignId ? { id: campaignId, name: campaignNames.get(campaignId) ?? null } : null,
      },
    });
  }
  const inWindow = (row: (typeof rows)[number]) => {
    const from = isReportRow(row) ? reportsFrom : since;
    return from === null || row.publishedAt >= from;
  };
  const shown = rows.filter((row) => !attached.has(row.id) && inWindow(row) && Boolean(row.dismissedAt) === showCleared);
  const assessments = new Map<string, AlertAssessment>();
  const pageOfAlerts = shown.filter((row) => row.kind === 'alert');
  if (pageOfAlerts.length > 0)
    for (const [id, assessment] of await assessAlerts(db, { workspaceId, customerId, alerts: pageOfAlerts }))
      assessments.set(id, assessment);
  const reviews = await reviewsOf({ db, workspaceId, customerId, alerts: pageOfAlerts, now });
  for (const row of shown) {
    const alertOnly = row.kind === 'alert' ? { assessment: assessments.get(row.id) ?? null, review: reviews.get(row.id) ?? null } : {};
    entries.push({
      type: 'item',
      id: row.id,
      at: row.publishedAt.toISOString(),
      kind: row.kind,
      item: { ...toFeedItem({ row, campaignNames }), ...alertOnly },
    });
  }
  entries.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  const alertsAlone = kinds?.length === 1 && kinds[0] === 'alert';
  return {
    items: entries.slice(skip, skip + limit),
    total: entries.length,
    ...(alertsAlone ? { usefulness: usefulnessOf(pageOfAlerts) } : {}),
  };
}

/** The review asked for on each alert, from one read of the review jobs newer than the oldest alert on the page. */
async function reviewsOf({
  db,
  workspaceId,
  customerId,
  alerts,
  now,
}: {
  db: MadisonDb;
  workspaceId: string;
  customerId: CustomerScope;
  alerts: FeedItemRow[];
  now: Date;
}): Promise<Map<string, AlertReview>> {
  const reviews = new Map<string, AlertReview>();
  if (alerts.length === 0) return reviews;
  const since = new Date(Math.min(reviewRunningSince(now).getTime(), ...alerts.map((alert) => alert.updatedAt.getTime())));
  const jobs = await listReviewJobs(db, { workspaceId, customerId, since });
  for (const alert of alerts) {
    const review = reviewStateOf({ subject: alert, jobs, now });
    if (review) reviews.set(alert.id, review);
  }
  return reviews;
}

function usefulnessOf(alerts: FeedItemRow[]): AlertUsefulness {
  const useful = alerts.filter((alert) => alert.feedback === 'agree').length;
  const notUseful = alerts.filter((alert) => alert.feedback === 'disagree').length;
  return { useful, notUseful, unrated: alerts.length - useful - notUseful };
}
