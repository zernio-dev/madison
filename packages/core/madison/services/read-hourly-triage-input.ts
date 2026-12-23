import { getDb } from '@madison/core/db';
import { madisonConfig, type MadisonConfig, type MadisonPlatform } from '../config';
import { findingIdsOfJob } from '../jobs/review-state';
import { JOB_LOOKUPS } from '../jobs/lookups';
import { compareProblems, countOmitted, isTriageProblem } from '../decide-triage';
import { describeChanges } from '../feed/list-changes';
import { toProblem } from '../feed/map-rows';
import { countFeedItemFeedback, findLatestFeedItem, listAlertsForFindings, listFeedItems } from '../repositories/feed-items.repository';
import { listNotes } from '../repositories/campaign-notes.repository';
import { listChangesByOrigin, listSweepFindingChanges, type SweepFindingChange } from '../repositories/events.repository';
import { findFindingsByIds, listLiveProblems } from '../repositories/findings.repository';
import { listJobReviews, listLatestReviews } from '../repositories/reviews.repository';
import { listLatestScorecards } from '../repositories/scorecards.repository';
import { findLatestSnapshot } from '../repositories/snapshots.repository';
import { accountClock } from '../schedule';
import { findAccountJob, findAccountSweep } from './job-account';
import type { MadisonWatchlistEntry } from '../../db/schema/madison-feed-items';
import type {
  AgentJobRow,
  CampaignNoteRow,
  CampaignSnapshot,
  ChangedField,
  ChangeOrigin,
  ReviewedChangeOrigin,
  EventRow,
  FeedItemRow,
  FindingReview,
  FindingRow,
  JobCandidate,
  JobOmitted,
  MadisonDb,
  Problem,
  FeedbackStats,
  ReviewVerdict,
  ScorecardRow,
  SweepRow,
  SweepSummary,
} from '../types';

const RECENT_CHANGES_DAYS = 7;
/** Per origin, on the candidates' campaigns and the account; the agent caps the whole input, so a busy week must not fill it. */
const RECENT_CHANGES_LIMIT = 60;
const RECENT_ALERTS_HOURS = 48;
const RECENT_ALERTS_LIMIT = 50;
const CHANGE_PRECEDENCE: SweepFindingChange[] = ['opened', 'escalated'];

export type JobFinding = Pick<
  Problem,
  | 'id'
  | 'key'
  | 'checkKey'
  | 'lifecycle'
  | 'severity'
  | 'state'
  | 'title'
  | 'headline'
  | 'detail'
  | 'scope'
  | 'evidence'
  | 'baseline'
  | 'firstSeenAt'
  | 'lastSeenAt'
  | 'occurrences'
> & {
  changedThisSweep: SweepFindingChange | null;
  /** Why the gate chose the finding; the daily review reads every live finding and carries no reason. */
  why?: JobCandidate['why'];
  /** The alert that stands on the finding, raised since it was last opened; Madison alerts again only when its verdict changes. */
  openAlert: Pick<OpenAlert, 'feedItemId' | 'title' | 'verdict' | 'publishedAt' | 'usefulness' | 'usefulnessNote'> | null;
  previousReview: Pick<
    FindingReview,
    'important' | 'verdict' | 'confidence' | 'cause' | 'explanation' | 'proposedFix' | 'reviewedAt'
  > | null;
};

export interface OpenAlert {
  feedItemId: string;
  campaignId: string | null;
  findingIds: string[];
  title: string;
  verdict: ReviewVerdict;
  publishedAt: string;
  /** What staff said about the alert, null until someone rated it. */
  usefulness: 'useful' | 'not-useful' | null;
  usefulnessNote: string | null;
}

export interface Change {
  at: string;
  actor: string | null;
  client: string | null;
  operation: string;
  resourceType: string | null;
  campaignId: string | null;
  campaignName: string | null;
  adGroupId: string | null;
  text: string;
  /** On Google, empty unless the change moves spend: `text` already says what changed. Meta's `text` only names the change, so its values always come, the first few. */
  fields: ChangedField[];
  movesSpend: boolean;
}

type TriagedCampaign = CampaignSnapshot & {
  /** Campaign roles are not kept yet. */
  role: null;
  /** The hourly rows are read live by the worker and not stored, so the day so far is not available here. */
  today: null;
  /** The campaign's latest scorecard; null before its first daily sweep. */
  scorecard: ScorecardRow | null;
};

export interface JobAccount {
  platform: MadisonPlatform;
  customerId: string;
  currency: string;
  timeZone: string;
  now: string;
  /** Today in the account's own time zone (Google's zone on Google, Meta's on Meta). */
  accountDate: string;
}

interface JobSweep {
  id: string;
  kind: SweepRow['kind'];
  status: SweepRow['status'];
  startedAt: string;
  finishedAt: string | null;
  summary: SweepSummary | null;
}

export interface JobNote {
  campaignId: string;
  campaignName: string | null;
  staffNote: string | null;
  madisonNote: string | null;
  madisonNoteAt: string | null;
}

interface LastBrief {
  date: string;
  body: string;
  watchlist: MadisonWatchlistEntry[];
}

export interface HourlyTriageInput {
  /** Null for a job staff asked for, which belongs to no sweep. */
  sweep: JobSweep | null;
  account: JobAccount;
  /** The gate's candidates: problems only (`triage.checks` at warn or above), at most `triage.maxCandidates`; for a requested review, exactly the findings asked for. */
  findings: JobFinding[];
  /** The live problems the job did not carry (the gate's cap, or opened since), by check. */
  omitted: JobOmitted;
  /** The candidates' campaigns only; the rest are one lookup away. */
  campaigns: TriagedCampaign[];
  /** The last week of changes on the candidates' campaigns and the account, newest first, at most 60 per origin. */
  changes: Record<ReviewedChangeOrigin, Change[]>;
  notes: JobNote[];
  lastBrief: LastBrief | null;
  recentAlerts: Array<{ feedItemId: string; campaignId: string | null; findingIds: string[]; title: string; publishedAt: string }>;
  feedbackStats: FeedbackStats;
  lookups: typeof JOB_LOOKUPS;
}

export function jobAccount(now: Date, account: MadisonConfig = madisonConfig()): JobAccount {
  return {
    platform: account.platform,
    customerId: account.customerId,
    currency: account.currency,
    timeZone: account.timeZone,
    now: now.toISOString(),
    accountDate: accountClock({ now, timeZone: account.timeZone }).date,
  };
}

function jobSweep(sweep: SweepRow): JobSweep {
  return {
    id: sweep.id,
    kind: sweep.kind,
    status: sweep.status,
    startedAt: sweep.startedAt.toISOString(),
    finishedAt: sweep.finishedAt?.toISOString() ?? null,
    summary: sweep.summary,
  };
}

export function jobNotes(notes: CampaignNoteRow[]): JobNote[] {
  return notes.map((note) => ({
    campaignId: note.campaignId,
    campaignName: note.campaignName,
    staffNote: note.staffNote,
    madisonNote: note.madisonNote,
    madisonNoteAt: note.madisonNoteAt?.toISOString() ?? null,
  }));
}

/** The scorecard as triage reads it: the settled windows only. `recent` is the Monitoring page's last seven days, not yet settled, and no check or prompt reads it. */
function settledScorecard(row: ScorecardRow | undefined): ScorecardRow | null {
  if (!row) return null;
  const { w0, w1, w2 } = row.windows;
  return { ...row, windows: { w0, w1, w2 } };
}

function lastBriefOf(row: FeedItemRow | null): LastBrief | null {
  return row ? { date: row.period, body: row.body, watchlist: row.writeup?.watchlist ?? [] } : null;
}

function toJobFinding({
  problem,
  why,
  changedThisSweep,
  openAlert,
}: {
  problem: Problem;
  why: JobCandidate['why'] | null;
  changedThisSweep: SweepFindingChange | null;
  openAlert: OpenAlert | null;
}): JobFinding {
  const { review } = problem;
  return {
    id: problem.id,
    key: problem.key,
    checkKey: problem.checkKey,
    lifecycle: problem.lifecycle,
    severity: problem.severity,
    state: problem.state,
    title: problem.title,
    headline: problem.headline,
    detail: problem.detail,
    scope: problem.scope,
    evidence: problem.evidence,
    baseline: problem.baseline,
    firstSeenAt: problem.firstSeenAt,
    lastSeenAt: problem.lastSeenAt,
    occurrences: problem.occurrences,
    changedThisSweep,
    ...(why ? { why } : {}),
    openAlert: openAlert && {
      feedItemId: openAlert.feedItemId,
      title: openAlert.title,
      verdict: openAlert.verdict,
      publishedAt: openAlert.publishedAt,
      usefulness: openAlert.usefulness,
      usefulnessNote: openAlert.usefulnessNote,
    },
    previousReview: review && {
      important: review.important,
      verdict: review.verdict,
      confidence: review.confidence,
      cause: review.cause,
      explanation: review.explanation,
      proposedFix: review.proposedFix,
      reviewedAt: review.reviewedAt,
    },
  };
}

/** The most telling change this sweep made to each finding: opened over escalated. */
function changesByFinding(changes: Array<{ findingId: string; type: SweepFindingChange }>): Map<string, SweepFindingChange> {
  const byFinding = new Map<string, SweepFindingChange>();
  for (const { findingId, type } of changes) {
    const current = byFinding.get(findingId);
    if (!current || CHANGE_PRECEDENCE.indexOf(type) < CHANGE_PRECEDENCE.indexOf(current)) byFinding.set(findingId, type);
  }
  return byFinding;
}

/** The newest alert naming each finding since it was last opened, with the verdict of the review it was raised on. */
async function openAlertsByFinding(
  db: MadisonDb,
  {
    workspaceId,
    customerId,
    findingIds,
    firstSeenAt,
  }: { workspaceId: string; customerId: string; findingIds: string[]; firstSeenAt: Map<string, Date> },
): Promise<Map<string, OpenAlert>> {
  const alerts = await listAlertsForFindings(db, { workspaceId, customerId, findingIds });
  const reviews = await listJobReviews(db, { workspaceId, jobIds: [...new Set(alerts.map((alert) => alert.sourceJobId))] });
  const verdictOf = ({ alert, findingId }: { alert: FeedItemRow; findingId: string }) =>
    reviews.find((review) => review.jobId === alert.sourceJobId && review.findingId === findingId)?.verdict ?? 'real';
  const byFinding = new Map<string, OpenAlert>();
  for (const alert of alerts) {
    for (const findingId of alert.findingIds) {
      const openedAt = firstSeenAt.get(findingId);
      if (!openedAt || byFinding.has(findingId) || alert.publishedAt < openedAt) continue;
      byFinding.set(findingId, {
        feedItemId: alert.id,
        campaignId: alert.campaignId,
        findingIds: alert.findingIds,
        title: alert.title,
        verdict: verdictOf({ alert, findingId }),
        publishedAt: alert.publishedAt.toISOString(),
        usefulness: alert.feedback === 'agree' ? 'useful' : alert.feedback === 'disagree' ? 'not-useful' : null,
        usefulnessNote: alert.feedbackNote ?? null,
      });
    }
  }
  return byFinding;
}

/**
 * `rows` as a job reads them: each with its reason (`whyOf`), what this sweep did to it, its last review and the alert standing
 * on it. `openAlerts` is what stands on them, for the daily review's `openAlerts[]`.
 */
export async function readJobFindings(
  db: MadisonDb,
  {
    workspaceId,
    sweepId,
    customerId,
    rows,
    whyOf,
  }: {
    workspaceId: string;
    sweepId: string | null;
    customerId: string;
    rows: FindingRow[];
    whyOf: (row: FindingRow) => JobCandidate['why'] | null;
  },
): Promise<{ findings: JobFinding[]; openAlerts: OpenAlert[] }> {
  const changes = sweepId ? await listSweepFindingChanges(db, { workspaceId, sweepId, customerId }) : [];
  const findingIds = rows.map((row) => row.id);
  const [reviews, alerts] = await Promise.all([
    listLatestReviews(db, { workspaceId, findingIds }),
    openAlertsByFinding(db, { workspaceId, customerId, findingIds, firstSeenAt: new Map(rows.map((row) => [row.id, row.firstSeenAt])) }),
  ]);
  const changed = changesByFinding(changes);
  const findings = rows.map((row) =>
    toJobFinding({
      problem: toProblem({ row, review: reviews.get(row.id) ?? null }),
      why: whyOf(row),
      changedThisSweep: changed.get(row.id) ?? null,
      openAlert: alerts.get(row.id) ?? null,
    }),
  );
  const openAlerts = [...new Map([...alerts.values()].map((alert) => [alert.feedItemId, alert])).values()];
  return { findings, openAlerts };
}

export const daysAgo = (now: Date, days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

const META_FIELDS_PER_CHANGE = 12;

/** The changes of one origin since `since`, newest first; with `campaignIds`, only the ones on those campaigns and the account-level ones. */
export async function readChanges(
  db: MadisonDb,
  {
    workspaceId,
    customerId,
    origin,
    since,
    campaignIds,
    limit,
  }: {
    workspaceId: string;
    customerId: string;
    origin: ChangeOrigin;
    since: Date;
    campaignIds?: Set<string>;
    limit: number;
  },
): Promise<Change[]> {
  const events = await listChangesByOrigin(db, {
    workspaceId,
    customerId,
    since,
    origin,
    limit,
    ...(campaignIds ? { onCampaigns: [...campaignIds] } : {}),
  });
  const eventsById = new Map<string, EventRow>(events.map((event) => [event.id, event]));
  const items = await describeChanges(db, { workspaceId, events });
  return items.map((item) => {
    const event = eventsById.get(item.id);
    return {
      at: item.at,
      actor: item.actor,
      client: item.client,
      operation: item.operation,
      resourceType: item.resourceType,
      campaignId: event?.campaignId ?? null,
      campaignName: item.campaign,
      adGroupId: event?.adGroupId ?? null,
      text: item.text,
      fields: item.platform === 'meta' ? item.fields.slice(0, META_FIELDS_PER_CHANGE) : item.movesSpend ? item.fields : [],
      movesSpend: item.movesSpend,
    };
  });
}

/** The job's candidates in the order the gate chose them, with its reasons; the live problems it did not carry are only counted. */
function candidatesOf({ live, job, account }: { live: FindingRow[]; job: AgentJobRow; account: MadisonConfig }): {
  rows: FindingRow[];
  whyOf: (row: FindingRow) => JobCandidate['why'];
  omitted: JobOmitted;
} {
  const byId = new Map(live.map((row) => [row.id, row]));
  const shown = job.candidates.filter(({ leftOut }) => !leftOut);
  const why = new Map(shown.map((candidate) => [candidate.findingId, candidate.why]));
  const rows = shown.flatMap((candidate) => byId.get(candidate.findingId) ?? []);
  const left = live.filter((row) => !why.has(row.id) && isTriageProblem(row, account));
  return { rows, whyOf: (row) => why.get(row.id) ?? 'stale', omitted: countOmitted(left) };
}

/** The findings a staff member asked Madison to review, resolved ones included while an alert still names them; the rest of the live problems are only counted. */
function requestedOf({
  live,
  found,
  findingIds,
  account,
}: {
  live: FindingRow[];
  found: FindingRow[];
  findingIds: string[];
  account: MadisonConfig;
}): { rows: FindingRow[]; whyOf: (row: FindingRow) => JobCandidate['why']; omitted: JobOmitted } {
  const byId = new Map(found.map((row) => [row.id, row]));
  const rows = findingIds.flatMap((id) => byId.get(id) ?? []);
  const left = live.filter((row) => !byId.has(row.id) && isTriageProblem(row, account));
  return { rows, whyOf: () => 'requested', omitted: countOmitted(left) };
}

/** The findings asked for when the request names some, the job's own candidates otherwise, and without a job every live problem. */
async function chooseCandidates({
  db,
  workspaceId,
  account,
  live,
  job,
  findingIds,
}: {
  db: MadisonDb;
  workspaceId: string;
  account: MadisonConfig;
  live: FindingRow[];
  job: AgentJobRow | null;
  findingIds?: string[];
}) {
  const requested = findingIds ?? (job ? findingIdsOfJob(job) : []);
  if (requested.length > 0) {
    const found = (await findFindingsByIds(db, { workspaceId, ids: requested })).filter((row) => row.customerId === account.customerId);
    return requestedOf({ live, found, findingIds: requested, account });
  }
  return job ? candidatesOf({ live, job, account }) : problemsOf({ live, account });
}

/** Without a job, every live problem as if the gate had chosen them all, under the same cap. */
function problemsOf({ live, account }: { live: FindingRow[]; account: MadisonConfig }): {
  rows: FindingRow[];
  whyOf: (row: FindingRow) => JobCandidate['why'];
  omitted: JobOmitted;
} {
  const problems = live.filter((row) => isTriageProblem(row, account)).sort(compareProblems);
  const max = account.triage.maxCandidates;
  return { rows: problems.slice(0, max), whyOf: () => 'stale', omitted: countOmitted(problems.slice(max)) };
}

const campaignIdsOf = (findings: JobFinding[]) =>
  new Set(findings.flatMap((finding) => (finding.scope.campaignId ? [finding.scope.campaignId] : [])));

/**
 * What the `hourly-triage` job reads: the candidates the gate chose (every live problem under the same cap when `jobId` is null),
 * each with its last review and the alert standing on it, plus the campaigns with their scorecard, the week's changes on the
 * candidates' campaigns by who made them, the notes, the last brief, the alerts of the last two days and how staff rated Madison
 * so far, all of the account the job (or sweep) belongs to. Null when the sweep, or the job, does not exist.
 */
export async function readHourlyTriageInput({
  jobId,
  sweepId,
  findingIds,
  now = new Date(),
}: {
  jobId: string | null;
  sweepId?: string;
  findingIds?: string[];
  now?: Date;
}): Promise<HourlyTriageInput | null> {
  const db = getDb();
  const found = jobId ? await findAccountJob(db, { jobId }) : null;
  if (jobId && !found) return null;
  const swept = sweepId
    ? await findAccountSweep(db, { workspaceId: found?.job.workspaceId, sweepId, customerId: found?.account.customerId })
    : null;
  if ((sweepId && !swept) || (!sweepId && !found)) return null;
  const account = found?.account ?? swept?.account ?? madisonConfig();
  const job = found?.job ?? null;
  const sweep = swept?.sweep ?? null;
  const customerId = account.customerId;
  const workspaceId = job?.workspaceId ?? sweep?.workspaceId ?? account.workspaceId;
  const live = await listLiveProblems(db, { workspaceId, customerId });
  const { rows, whyOf, omitted } = await chooseCandidates({ db, workspaceId, account, live, job, findingIds });
  const { findings } = await readJobFindings(db, { workspaceId, sweepId: sweepId ?? job?.sweepId ?? null, customerId, rows, whyOf });
  const since = daysAgo(now, RECENT_CHANGES_DAYS);
  const campaignIds = campaignIdsOf(findings);
  const [staff, platform, notes, snapshot, scorecards, recentAlerts, lastBrief, feedbackStats] = await Promise.all([
    readChanges(db, { workspaceId, customerId, origin: 'staff', since, campaignIds, limit: RECENT_CHANGES_LIMIT }),
    readChanges(db, { workspaceId, customerId, origin: 'platform', since, campaignIds, limit: RECENT_CHANGES_LIMIT }),
    listNotes(db, { workspaceId, customerId }),
    findLatestSnapshot(db, { workspaceId, customerId }),
    listLatestScorecards(db, { workspaceId, customerId }),
    listFeedItems(db, {
      workspaceId,
      customerId,
      since: new Date(now.getTime() - RECENT_ALERTS_HOURS * 60 * 60 * 1000),
      kinds: ['alert'],
      limit: RECENT_ALERTS_LIMIT,
      offset: 0,
    }),
    findLatestFeedItem(db, { workspaceId, customerId, kind: 'brief' }),
    countFeedItemFeedback(db, { workspaceId, customerId }),
  ]);
  const scorecardOf = new Map(scorecards.map((row) => [row.campaignId, row]));
  return {
    sweep: sweep && jobSweep(sweep),
    account: jobAccount(now, account),
    findings,
    omitted,
    campaigns: (snapshot?.payload.campaigns ?? [])
      .filter((campaign) => campaignIds.has(campaign.id))
      .map((campaign) => ({ ...campaign, role: null, today: null, scorecard: settledScorecard(scorecardOf.get(campaign.id)) })),
    changes: { staff, platform },
    notes: jobNotes(notes),
    lastBrief: lastBriefOf(lastBrief),
    recentAlerts: recentAlerts.map((alert) => ({
      feedItemId: alert.id,
      campaignId: alert.campaignId,
      findingIds: alert.findingIds,
      title: alert.title,
      publishedAt: alert.publishedAt.toISOString(),
    })),
    feedbackStats,
    lookups: JOB_LOOKUPS,
  };
}

/** The former `sweep-review` read, kept for the `sweeps/[id]` route: every live problem, as if the gate had chosen them all. */
export function readSweepReviewInput({ sweepId, now }: { sweepId: string; now?: Date }): Promise<HourlyTriageInput | null> {
  return readHourlyTriageInput({ jobId: null, sweepId, now });
}
