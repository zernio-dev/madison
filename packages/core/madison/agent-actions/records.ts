import { z } from 'zod';
import { getDb } from '@madison/core/db';
import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { parseRecordRef, recordRef, type RecordKind, reportReferenceTitle } from '../chat/record-references';
import { madisonTimeZoneOf } from '../config';
import { assessAlerts } from '../feed/assess-alerts';
import { toKeywordAuditItem } from '../feed/list-keyword-items';
import { listStream } from '../feed/list-stream';
import { accountOfRow, toFeedItem, toProblem } from '../feed/map-rows';
import { toChangeItem } from '../feed/to-change-item';
import { reportDateOf, sumFigures, sumKpis } from '../report-figures';
import { listJobsBySweeps } from '../repositories/agent-jobs.repository';
import { findChange } from '../repositories/events.repository';
import { findFeedItem, listFeedItemsByJobs } from '../repositories/feed-items.repository';
import { findFindingsByIds } from '../repositories/findings.repository';
import { findAuditItem } from '../repositories/keyword-audits.repository';
import { listLatestReviews } from '../repositories/reviews.repository';
import { listScorecardsForDates } from '../repositories/scorecards.repository';
import { findLatestSnapshot } from '../repositories/snapshots.repository';
import { findSweep } from '../repositories/sweeps.repository';
import type { FeedItem, MadisonDb, Problem, StreamEntry } from '../types';
import { workspaceCustomerIds } from '../workspaces';
import { type AgentActionHandler, parseAgentInput } from './contract';

/** The most records of one list. */
const LIST_MAX = 20;
/** How far back the list looks for the last brief and weekly review. Open alerts have no limit of days. */
const REPORT_DAYS = 30;
/** What the list shows of a text; the record itself has the whole one. */
const LIST_TEXT = 400;
/** The most characters of one answer, as JSON. */
const ANSWER_MAX = 30_000;

/** Where a record is looked for: the chat's workspace and the ad accounts that it watches, as every page of the app reads. */
interface Scope {
  db: MadisonDb;
  workspaceId: string;
  customerId: string[];
}
type Read = (scope: Scope, id: string) => Promise<Record<string, unknown> | null>;

/** What the app shows of a stream item. The job and the ids that made it are no answer to a person. */
const itemOf = ({ title, body, actions, importance, campaignId, campaignName, platform, currency, period, ...item }: FeedItem) => ({
  title,
  text: body,
  actions,
  importance,
  campaign: campaignId ? { id: campaignId, name: campaignName } : null,
  platform,
  currency,
  period,
  publishedAt: item.publishedAt,
  cleared: item.dismissedAt !== null,
  feedback: item.feedback,
  feedbackNote: item.feedbackNote,
});

const problemOf = ({ review, ...problem }: Problem) => ({
  ref: recordRef({ kind: 'signal', id: problem.id }),
  headline: problem.headline,
  detail: problem.detail,
  check: problem.checkKey,
  scope: problem.scope,
  severity: problem.severity,
  state: problem.state,
  firstSeenAt: problem.firstSeenAt,
  lastSeenAt: problem.lastSeenAt,
  occurrences: problem.occurrences,
  resolvedAt: problem.resolvedAt,
  evidence: problem.evidence,
  baseline: problem.baseline,
  platform: problem.platform,
  currency: problem.currency,
  review: review && {
    verdict: review.verdict,
    important: review.important,
    confidence: review.confidence,
    cause: review.cause,
    explanation: review.explanation,
    proposedFix: review.proposedFix,
    reviewedAt: review.reviewedAt,
  },
});

async function campaignNamesOf({ db, workspaceId }: Scope, customerId: string): Promise<Map<string, string>> {
  const snapshot = await findLatestSnapshot(db, { workspaceId, customerId });
  return new Map(snapshot?.payload.campaigns.map((campaign) => [campaign.id, campaign.name]));
}

/** The findings of these ids on the workspace's accounts, each with its latest review. */
async function problemsOf({ db, workspaceId, customerId }: Scope, ids: string[]) {
  const rows = (await findFindingsByIds(db, { workspaceId, ids })).filter((row) => customerId.includes(row.customerId));
  const reviews = await listLatestReviews(db, { workspaceId, findingIds: rows.map((row) => row.id) });
  return rows.map((row) => problemOf(toProblem({ row, review: reviews.get(row.id) ?? null })));
}

/** An item of the stream, of the kind that the reference names. */
const readItem =
  (kind: 'alert' | 'brief' | 'digest' | 'weekly'): Read =>
  async (scope, itemId) => {
    const { db, workspaceId, customerId } = scope;
    const row = await findFeedItem(db, { workspaceId, itemId, customerId });
    if (!row || row.kind !== kind) return null;
    const item = itemOf(toFeedItem({ row, campaignNames: await campaignNamesOf(scope, row.customerId) }));
    if (kind !== 'alert') return { ...item, report: row.writeup };
    const [assessments, findings] = await Promise.all([
      assessAlerts(db, { workspaceId, customerId, alerts: [row] }),
      problemsOf(scope, row.findingIds),
    ]);
    return { ...item, assessment: assessments.get(row.id) ?? null, findings };
  };

/** A daily or weekly report: its figures, and what Madison wrote about it. */
const readReport: Read = async (scope, sweepId) => {
  const { db, workspaceId, customerId } = scope;
  const sweep = await findSweep(db, { workspaceId, sweepId, customerId });
  if (!sweep?.report || sweep.status !== 'ok') return null;
  const { report } = sweep;
  const date = reportDateOf(report);
  const [jobs, scorecards, campaignNames] = await Promise.all([
    listJobsBySweeps(db, { workspaceId, customerId: sweep.customerId, sweepIds: [sweep.id] }),
    listScorecardsForDates(db, { workspaceId, customerId: sweep.customerId, dates: [date] }),
    campaignNamesOf(scope, sweep.customerId),
  ]);
  const items = await listFeedItemsByJobs(db, { workspaceId, customerId: sweep.customerId, jobIds: jobs.map((job) => job.id) });
  const row = items.find((item) => item.kind === 'brief' || item.kind === 'weekly');
  const { platform, currency } = accountOfRow(sweep.customerId);
  return {
    period: report.kind,
    date,
    builtAt: (sweep.finishedAt ?? sweep.startedAt).toISOString(),
    platform,
    currency,
    figures: sumFigures({ rows: scorecards, to: date }),
    lastSevenDays: sumKpis({ rows: scorecards }),
    written: row ? { ...itemOf(toFeedItem({ row, campaignNames })), report: row.writeup } : null,
  };
};

const READERS: Record<RecordKind, Read> = {
  alert: readItem('alert'),
  brief: readItem('brief'),
  digest: readItem('digest'),
  weekly: readItem('weekly'),
  report: readReport,
  signal: async (scope, id) => (await problemsOf(scope, [id]))[0] ?? null,
  keyword: async ({ db, workspaceId, customerId }, itemId) => {
    const found = await findAuditItem(db, { workspaceId, customerId, itemId });
    if (!found) return null;
    const { id: _, ...item } = toKeywordAuditItem(found.item);
    return { ...item, weekEnding: found.weekEnding, currency: accountOfRow(found.customerId).currency };
  },
  change: async (scope, eventId) => {
    const { db, workspaceId, customerId } = scope;
    const event = await findChange(db, { workspaceId, customerId, eventId });
    if (!event) return null;
    // The names of ad sets come from Zernio, not from the database: such a change says `Ad group <id>`.
    const campaignNames = event.customerId ? await campaignNamesOf(scope, event.customerId) : new Map<string, string>();
    const [change] = toChangeItem({ event, campaignNames, adGroupNames: new Map() });
    if (!change) return null;
    const { id: _, ...rest } = change;
    return rest;
  },
};

const cut = (text: string, most: number): string => (text.length > most ? `${text.slice(0, most)}… [cut]` : text);

/** `value` with no text longer than `text` and no list longer than `list`. */
function trimmed(value: unknown, text: number, list: number): unknown {
  if (typeof value === 'string') return cut(value, text);
  if (Array.isArray(value)) return value.slice(0, list).map((item) => trimmed(item, text, list));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, trimmed(field, text, list)]));
}

/** The answer within ANSWER_MAX: long texts and lists get shorter until it fits, and it says so. */
function withinLimit(answer: Record<string, unknown>): Record<string, unknown> {
  if (JSON.stringify(answer).length <= ANSWER_MAX) return answer;
  for (const [text, list] of [
    [4_000, 50],
    [1_000, 25],
    [200, 10],
    [50, 3],
  ] as const) {
    const short = { ...(trimmed(answer, text, list) as Record<string, unknown>), shortened: true };
    if (JSON.stringify(short).length <= ANSWER_MAX) return short;
  }
  return { ref: answer.ref, shortened: true, text: 'This record is too large to read here. It is in the app.' };
}

function listedOf(entry: StreamEntry, timeZone: string) {
  if (entry.type === 'item') {
    const { title, text, importance, campaign, platform } = itemOf(entry.item);
    return {
      ref: recordRef({ kind: entry.kind, id: entry.id }),
      kind: entry.kind,
      at: entry.at,
      title,
      text: cut(text, LIST_TEXT),
      importance,
      campaign,
      platform,
    };
  }
  const { report, builtAt, platform, item } = entry.entry;
  return {
    ref: recordRef({ kind: 'report', id: entry.id }),
    kind: entry.kind,
    at: entry.at,
    title: item?.title ?? reportReferenceTitle({ kind: report.kind, builtAt, timeZone }),
    text: cut(item?.body ?? '', LIST_TEXT),
    platform,
  };
}

/** The open alerts and the last brief and weekly review of each platform, newest first. */
async function listNewest(workspaceId: string, limit: number) {
  const [alerts, reports] = await Promise.all([
    listStream({ workspaceId, days: 'all', kind: ['alert'], skip: 0, limit }),
    listStream({ workspaceId, days: REPORT_DAYS, kind: ['brief', 'weekly'], skip: 0, limit: REPORT_DAYS * 10 }),
  ]);
  const seen = new Set<string>();
  const last = reports.items.filter((entry) => {
    const of = `${entry.kind} ${entry.type === 'item' ? entry.item.platform : entry.entry.platform}`;
    return !seen.has(of) && seen.add(of);
  });
  const written = last.slice(0, limit);
  const open = alerts.items.slice(0, limit - written.length);
  const timeZone = madisonTimeZoneOf();
  return {
    records: [...open, ...written].sort((a, b) => b.at.localeCompare(a.at)).map((entry) => listedOf(entry, timeZone)),
    openAlerts: alerts.total,
    moreAlerts: alerts.total - open.length,
  };
}

/** The daily briefs and weekly reviews of the last REPORT_DAYS days, newest first. */
export async function listReportRecords({ workspaceId }: { workspaceId: string }): Promise<unknown> {
  const { items } = await listStream({ workspaceId, days: REPORT_DAYS, kind: ['brief', 'weekly'], skip: 0, limit: LIST_MAX });
  const timeZone = madisonTimeZoneOf();
  return withinLimit({ reports: items.map((entry) => listedOf(entry, timeZone)) });
}

/** One of them, by the `ref` of the list. Null when there is none. */
export async function readReportRecord({ workspaceId, ref }: { workspaceId: string; ref: string }): Promise<unknown> {
  const record = parseRecordRef(ref.replace(/^@/, ''));
  if (!record || !['brief', 'weekly', 'report'].includes(record.kind)) return null;
  const found = await READERS[record.kind]({ db: getDb(), workspaceId, customerId: workspaceCustomerIds(workspaceId) }, record.id);
  return found && withinLimit({ ref: recordRef(record), kind: record.kind, ...found });
}

const inputSchema = z.object({ ref: z.string().max(64).optional(), limit: z.number().int().min(1).max(LIST_MAX).optional() }).strict();

/**
 * One record that a message names as `@<kind>/<id>`, or without a reference the newest: what a person sees of them in the app. It reads
 * only the rows of the chat's workspace on the ad accounts that it watches: any other id is the same 404 as one that does not exist.
 */
export const readRecords: AgentActionHandler = async ({ caller: { workspaceId }, input }) => {
  const { ref, limit = LIST_MAX } = parseAgentInput(inputSchema, input);
  if (ref === undefined) return { result: withinLimit(await listNewest(workspaceId, limit)) };
  const record = parseRecordRef(ref.replace(/^@/, ''));
  if (!record)
    throw new ApiError({
      code: ErrorCodes.INVALID_FIELD_VALUE,
      message: 'ref: a reference is <kind>/<id>, as the message or the list gives it, for example alert/65f0000000000000000000a1',
      param: 'ref',
    });
  const found = await READERS[record.kind]({ db: getDb(), workspaceId, customerId: workspaceCustomerIds(workspaceId) }, record.id);
  if (!found)
    throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'No such record in this workspace', param: 'ref' });
  return { result: withinLimit({ ref: recordRef(record), kind: record.kind, ...found }) };
};
