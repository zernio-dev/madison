import { getDb } from '@madison/core/db';
import { compareProblems, isTriageProblem } from '../decide-triage';
import { JOB_LOOKUPS } from '../jobs/lookups';
import { sumFigures, toReportCampaignRow } from '../report-figures';
import { listNotes } from '../repositories/campaign-notes.repository';
import { countFeedItemFeedback, findLatestFeedItem } from '../repositories/feed-items.repository';
import { listLiveProblems } from '../repositories/findings.repository';
import { listScorecardsForDate } from '../repositories/scorecards.repository';
import { shiftDate } from '../schedule';
import type { MadisonWatchlistEntry } from '../../db/schema/madison-feed-items';
import type { ReviewedChangeOrigin, FindingRow, FeedbackStats, ReportCampaignRow, ReportFigures } from '../types';
import { findAccountJob } from './job-account';
import {
  daysAgo,
  jobAccount,
  jobNotes,
  readChanges,
  readJobFindings,
  type Change,
  type JobAccount,
  type JobFinding,
  type JobNote,
  type OpenAlert,
} from './read-hourly-triage-input';

const PROBLEMS_SHOWN = 10;
const CHANGES_PER_ORIGIN = 10;
const CHANGES_READ_PER_ORIGIN = 100;
const CAMPAIGNS_SHOWN = 40;
const DAILY_CHANGES_DAYS = 2;
const WEEKLY_CHANGES_DAYS = 7;
const IMPORTANT_RESOURCES = new Set(['CAMPAIGN_BUDGET', 'CONVERSION_ACTION']);

interface SignalCount {
  checkKey: FindingRow['checkKey'];
  severity: FindingRow['severity'];
  count: number;
}

export interface ReportSnapshotInput {
  kind: 'daily' | 'weekly';
  /** The last day of the week the figures cover. */
  date: string;
  account: JobAccount;
  figures: ReportFigures | null;
  /** The campaigns that delivered in that week, biggest spender first. */
  campaigns: ReportCampaignRow[];
  /** The most urgent live problems; the rest are in `signalCounts` and one query away. */
  findings: JobFinding[];
  signalCounts: SignalCount[];
  /** Only what moves spend, the budgets, the conversion goals and campaigns created or removed. */
  changes: Record<ReviewedChangeOrigin, Change[]>;
  previous: { date: string; headline: string; watchlist: MadisonWatchlistEntry[] } | null;
  notes: JobNote[];
  openAlerts: OpenAlert[];
  feedbackStats: FeedbackStats;
  lookups: typeof JOB_LOOKUPS;
}

const isImportantChange = (change: Change) =>
  change.movesSpend ||
  (change.resourceType !== null && IMPORTANT_RESOURCES.has(change.resourceType)) ||
  (change.resourceType === 'CAMPAIGN' && change.operation !== 'UPDATE');

function countSignals(rows: FindingRow[]): SignalCount[] {
  const counts = new Map<string, SignalCount>();
  for (const { checkKey, severity } of rows) {
    const key = `${checkKey}:${severity}`;
    counts.set(key, { checkKey, severity, count: (counts.get(key)?.count ?? 0) + 1 });
  }
  return [...counts.values()];
}

/**
 * What a `daily-review` or `weekly-review` job reads: the snapshot of the week ending on `date` (the account's figures and one row per
 * delivering campaign), the most urgent problems, the changes that matter and Madison's own last report. Everything else is a lookup away.
 * All of the account the job belongs to; a `customerId` the job does not belong to finds nothing. Null when the job does not exist.
 * On Meta the conversions are leads (the account's `leadActions`), the CPA the cost per lead, and there is no impression share.
 */
export async function readReportSnapshotInput({
  kind,
  jobId,
  date,
  customerId: asked,
  now = new Date(),
}: {
  kind: 'daily' | 'weekly';
  jobId: string;
  date: string;
  customerId?: string;
  now?: Date;
}): Promise<ReportSnapshotInput | null> {
  const db = getDb();
  const found = await findAccountJob(db, { jobId, customerId: asked });
  if (!found) return null;
  const { job, account } = found;
  const customerId = account.customerId;
  // The job's own workspace: every read below stays in it.
  const { workspaceId } = job;
  const scoredDate = kind === 'daily' ? shiftDate(date, -account.conversionLagDays) : date;
  const since = daysAgo(now, kind === 'daily' ? DAILY_CHANGES_DAYS : WEEKLY_CHANGES_DAYS);
  const [scorecards, live, previous, notes, feedbackStats, staff, platform] = await Promise.all([
    listScorecardsForDate(db, { workspaceId, customerId, date: scoredDate }),
    listLiveProblems(db, { workspaceId, customerId }),
    findLatestFeedItem(db, { workspaceId, customerId, kind: kind === 'daily' ? 'brief' : 'weekly' }),
    listNotes(db, { workspaceId, customerId }),
    countFeedItemFeedback(db, { workspaceId, customerId }),
    readChanges(db, { workspaceId, customerId, origin: 'staff', since, limit: CHANGES_READ_PER_ORIGIN }),
    readChanges(db, { workspaceId, customerId, origin: 'platform', since, limit: CHANGES_READ_PER_ORIGIN }),
  ]);
  const problems = live.filter((row) => isTriageProblem(row, account)).sort(compareProblems);
  const shown = problems.slice(0, PROBLEMS_SHOWN);
  const { findings, openAlerts } = await readJobFindings(db, {
    workspaceId,
    sweepId: job.sweepId,
    customerId,
    rows: shown,
    whyOf: () => null,
  });
  return {
    kind,
    date: scoredDate,
    account: jobAccount(now, account),
    figures: sumFigures({ rows: scorecards, to: scoredDate }),
    campaigns: scorecards
      .map(toReportCampaignRow)
      .sort((a, b) => b.spend - a.spend)
      .slice(0, CAMPAIGNS_SHOWN),
    findings,
    signalCounts: countSignals(live.filter((row) => !shown.some((problem) => problem.id === row.id))),
    changes: {
      staff: staff.filter(isImportantChange).slice(0, CHANGES_PER_ORIGIN),
      platform: platform.filter(isImportantChange).slice(0, CHANGES_PER_ORIGIN),
    },
    previous: previous ? { date: previous.period, headline: previous.title, watchlist: previous.writeup?.watchlist ?? [] } : null,
    notes: jobNotes(notes),
    openAlerts,
    feedbackStats,
    lookups: JOB_LOOKUPS,
  };
}
