import { getDb } from '@madison/core/db';
import { madisonConfig } from '../config';
import { JOB_LOOKUPS } from '../jobs/lookups';
import { findAccountJob } from './job-account';
import { listNotes } from '../repositories/campaign-notes.repository';
import { findAudit, findPreviousAudit, listAuditItems, listMistakes } from '../repositories/keyword-audits.repository';
import { describeSearchIntent } from '../describe-search-intent';
import type {
  AuditAction,
  AuditItemKind,
  AuditVerdict,
  CheckKey,
  KeywordAuditCampaign,
  KeywordAuditItemRow,
  KeywordAuditTotals,
  MadisonDb,
  SearchIntent,
} from '../types';
import { jobAccount, jobNotes, type JobAccount, type JobNote } from './read-hourly-triage-input';

const LAST_AUDIT_MISTAKES = 30;
/** Every flagged item travels, up to this many; the rest of the audit is a lookup away. */
const FLAGGED_SHOWN = 300;
/** The biggest spenders without a signal, per kind: what the money goes to looks fine until Madison says otherwise. */
const UNFLAGGED_SHOWN_PER_KIND = 40;

interface AuditedItem {
  id: string;
  kind: AuditItemKind;
  campaignId: string;
  adGroup: string | null;
  text: string;
  matchType: string | null;
  /** Search terms only: which matching brought the term. */
  matchSource: string | null;
  /** Keywords: their status; search terms: ADDED, EXCLUDED or NONE. */
  status: string | null;
  qualityScore: number | null;
  impressions: number;
  clicks: number;
  spend: number;
  cpc: number | null;
  conversions: number;
  signals: CheckKey[];
  negated: boolean;
  headlines: string[];
  landingPage: string | null;
  intent: SearchIntent | null;
  /** Set when the classifier already judged the item from its intent: Madison writes its reason and action, not its verdict. */
  classifierVerdict: AuditVerdict | null;
}

const KEYWORD_AUDIT_LOOKUPS = {
  tools: JOB_LOOKUPS.tools,
  note: `${JOB_LOOKUPS.note} The input carries the flagged items and the biggest spenders of the audit. No tool reads its other items.`,
};

export interface KeywordAuditInput {
  account: JobAccount;
  audit: { id: string; weekEnding: string; fromDate: string; toDate: string; totals: KeywordAuditTotals };
  campaigns: KeywordAuditCampaign[];
  /** The flagged keywords and search terms, then the biggest unflagged spenders of each kind; `omitted` says how many stayed in the table. */
  items: AuditedItem[];
  omitted: number;
  lastAudit: {
    weekEnding: string;
    summary: string | null;
    mistakes: Array<{
      kind: AuditItemKind;
      text: string;
      campaignId: string;
      verdict: AuditVerdict | null;
      action: AuditAction | null;
      lostAmount: number | null;
    }>;
  } | null;
  notes: JobNote[];
  lookups: typeof KEYWORD_AUDIT_LOOKUPS;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

function toItem(row: KeywordAuditItemRow): AuditedItem {
  const spend = round2(row.costMicros / 1_000_000);
  return {
    id: row.id,
    kind: row.kind,
    campaignId: row.campaignId,
    adGroup: row.adGroupName,
    text: row.text,
    matchType: row.matchType,
    matchSource: row.matchSource,
    status: row.kind === 'keyword' ? row.keywordStatus : row.termStatus,
    qualityScore: row.qualityScore,
    impressions: row.impressions,
    clicks: row.clicks,
    spend,
    cpc: row.clicks > 0 ? round2(spend / row.clicks) : null,
    conversions: round2(row.conversions),
    signals: row.signals,
    negated: row.negated,
    headlines: row.headlines ?? [],
    landingPage: row.landingPage,
    intent: describeSearchIntent(row),
    classifierVerdict: row.verdictSource === 'classifier' ? row.verdict : null,
  };
}

const isClassifierMistake = (row: KeywordAuditItemRow) => row.verdictSource === 'classifier' && row.verdict === 'mistake';

/**
 * Items come biggest spender first; the flagged ones all go (to the cap), then every mistake the classifier set (so each gets her reason and
 * action, flagged or not), then the top unflagged of each kind.
 */
function pickItems(rows: KeywordAuditItemRow[]): { items: AuditedItem[]; omitted: number } {
  const flagged = rows.filter((row) => row.signals.length > 0).slice(0, FLAGGED_SHOWN);
  const classifierMistakes = rows.filter((row) => row.signals.length === 0 && isClassifierMistake(row));
  const unflagged = (kind: AuditItemKind) =>
    rows.filter((row) => row.signals.length === 0 && !isClassifierMistake(row) && row.kind === kind).slice(0, UNFLAGGED_SHOWN_PER_KIND);
  const picked = [...flagged, ...classifierMistakes, ...unflagged('keyword'), ...unflagged('search-term')];
  return { items: picked.map(toItem), omitted: rows.length - picked.length };
}

async function readLastAudit(
  db: MadisonDb,
  { workspaceId, customerId, weekEnding }: { workspaceId: string; customerId: string; weekEnding: string },
): Promise<KeywordAuditInput['lastAudit']> {
  const previous = await findPreviousAudit(db, { workspaceId, customerId, weekEnding });
  if (!previous) return null;
  const mistakes = await listMistakes(db, { workspaceId, auditId: previous.id, limit: LAST_AUDIT_MISTAKES });
  return {
    weekEnding: previous.weekEnding,
    summary: previous.summary,
    mistakes: mistakes.map((row) => ({
      kind: row.kind,
      text: row.text,
      campaignId: row.campaignId,
      verdict: row.verdict,
      action: row.action,
      lostAmount: row.lostAmount,
    })),
  };
}

/**
 * What the `keyword-audit` job reads: the audit's totals and campaign economics, the flagged keywords and search terms with the
 * biggest spenders, what the last audit concluded, and the campaign notes. Everything else is a lookup away. Null when the job or
 * the audit does not exist.
 */
export async function readKeywordAuditInput({
  jobId,
  auditId,
  now = new Date(),
}: {
  jobId: string;
  auditId: string;
  now?: Date;
}): Promise<KeywordAuditInput | null> {
  const db = getDb();
  const customerId = madisonConfig().customerId;
  // madison-agentd names only the job: the job's row says whose workspace every read below is in.
  const job = (await findAccountJob(db, { jobId, customerId }))?.job;
  if (!job) return null;
  const { workspaceId } = job;
  const audit = await findAudit(db, { workspaceId, customerId, auditId });
  if (!audit) return null;
  const [rows, lastAudit, notes] = await Promise.all([
    listAuditItems(db, { workspaceId, auditId, limit: null }),
    readLastAudit(db, { workspaceId, customerId, weekEnding: audit.weekEnding }),
    listNotes(db, { workspaceId, customerId }),
  ]);
  return {
    account: jobAccount(now),
    audit: { id: audit.id, weekEnding: audit.weekEnding, fromDate: audit.fromDate, toDate: audit.toDate, totals: audit.totals },
    campaigns: audit.campaigns,
    ...pickItems(rows),
    lastAudit,
    notes: jobNotes(notes),
    lookups: KEYWORD_AUDIT_LOOKUPS,
  };
}
