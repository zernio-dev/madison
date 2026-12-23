/** What madison-agentd answers for a job, and the result each kind must match. Mirrors the fragments of packages/jobs/src/results.ts, the result schemas of the agent service. */
import { z } from 'zod';
import { isValidObjectId } from '../../api/database-id';
import { MADISON_AGENT_JOB_KINDS } from '../../db/schema/madison-agent-jobs';
import { MADISON_FEED_IMPORTANCES, MADISON_WATCHLIST_CONCERNS } from '../../db/schema/madison-feed-items';
import { MADISON_REVIEW_VERDICTS } from '../../db/schema/madison-finding-reviews';
import {
  MADISON_AUDIT_ACTION_LEVELS,
  MADISON_AUDIT_ACTION_TYPES,
  MADISON_AUDIT_VERDICTS,
} from '../../db/schema/madison-keyword-audit-items';

const databaseId = (field: string) => z.string().refine(isValidObjectId, { error: `Invalid ${field} format` });
const campaignId = z.string().min(1).max(64);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: 'Expected YYYY-MM-DD' });
/** The ad account a review is about, as madison-agentd validates it: a Google customer id or a Meta `act_` id. Absent is Google. */
const reviewCustomerId = z.string().regex(/^(act_)?[0-9]{1,20}$/, { error: 'Invalid customerId format' });

export const agentJobSchema = z.object({
  id: databaseId('job id'),
  kind: z.string(),
  params: z.record(z.string(), z.unknown()),
  status: z.enum(['queued', 'running', 'succeeded', 'failed']),
  result: z.record(z.string(), z.unknown()).nullable(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  costUsd: z.number().nullable(),
  finishedAt: z.string().nullable(),
});
export type AgentJob = z.infer<typeof agentJobSchema>;

export const agentJobKindSchema = z.enum(MADISON_AGENT_JOB_KINDS);

/** Mirrors the service's `JOB_KINDS[kind].maxInputChars`: an input over it is refused as `invalid_request`. */
export const JOB_INPUT_MAX_CHARS: Record<z.infer<typeof agentJobKindSchema>, number> = {
  'hourly-triage': 120_000,
  'daily-review': 80_000,
  'weekly-review': 80_000,
  'keyword-audit': 120_000,
};

const reviewSchema = z.object({
  findingId: z.string().max(64),
  important: z.boolean(),
  verdict: z.enum(MADISON_REVIEW_VERDICTS),
  confidence: z.number().min(0).max(1),
  cause: z.string().max(200),
  explanation: z.string().max(800),
  proposedFix: z.object({ action: z.string().max(200), target: z.string().max(120), rationale: z.string().max(300) }).nullable(),
});

const actionSchema = z.object({
  label: z.string().max(60),
  action: z.string().max(200),
  target: z.string().max(120),
  rationale: z.string().max(300),
});

const importanceSchema = z.enum(MADISON_FEED_IMPORTANCES);

const alertItemSchema = z.object({
  kind: z.literal('alert'),
  campaignId: campaignId.nullable(),
  findingIds: z.array(z.string().max(64)).max(10),
  title: z.string().max(120),
  body: z.string().max(2000),
  actions: z.array(actionSchema).max(3),
  importance: importanceSchema,
});

/** A report's headline is the title; the sections are in the report's write-up. Legacy agents may still send a body. */
const reportItem = <K extends 'brief' | 'weekly'>(kind: K) =>
  z.object({
    kind: z.literal(kind),
    campaignId: z.null().default(null),
    findingIds: z.array(z.string().max(64)).max(0).default([]),
    title: z.string().max(120),
    body: z.string().max(12_000).default(''),
    actions: z.array(actionSchema).max(6),
    importance: importanceSchema,
  });
const briefItemSchema = reportItem('brief');
const weeklyItemSchema = reportItem('weekly');
export type JobFeedItem = z.infer<typeof alertItemSchema> | z.infer<typeof briefItemSchema> | z.infer<typeof weeklyItemSchema>;

const noteSchema = z.object({ campaignId, note: z.string().max(600) });

const watchSchema = z.object({
  campaignId,
  concern: z.enum(MADISON_WATCHLIST_CONCERNS),
  level: z.enum(['watch', 'act']),
  reason: z.string().max(240),
  value: z.number().nullable(),
  reference: z.number().nullable(),
});

const hourlyTriageResultSchema = z.object({
  summary: z.string().max(600),
  findings: z.array(reviewSchema).max(100),
  feedItems: z.array(alertItemSchema).max(10),
  notes: z.array(noteSchema).max(20),
});
export type HourlyTriageResult = z.infer<typeof hourlyTriageResultSchema>;

const reportWriteupSchema = z.object({
  noticing: z.array(z.string().max(200)).max(6).default([]),
  fyi: z.array(z.string().max(200)).max(5).default([]),
  watchlist: z.array(watchSchema).max(30).default([]),
  campaigns: z
    .array(z.object({ campaignId, read: z.string().max(200) }))
    .max(40)
    .default([]),
  changes: z.array(z.string().max(140)).max(5).default([]),
});

const dailyReviewResultSchema = z.object({
  findings: z.array(reviewSchema).max(100),
  feedItems: z.array(z.union([briefItemSchema, alertItemSchema])).max(12),
  report: reportWriteupSchema.default(() => reportWriteupSchema.parse({})),
  notes: z.array(noteSchema).max(30),
});
export type DailyReviewResult = z.infer<typeof dailyReviewResultSchema>;

const weeklyReviewResultSchema = z.object({
  feedItem: weeklyItemSchema,
  report: reportWriteupSchema.default(() => reportWriteupSchema.parse({})),
  notes: z.array(noteSchema).max(40),
});
export type WeeklyReviewResult = z.infer<typeof weeklyReviewResultSchema>;

const itemActionSchema = z.object({
  type: z.enum(MADISON_AUDIT_ACTION_TYPES),
  level: z.enum(MADISON_AUDIT_ACTION_LEVELS),
  target: z.string().max(120),
});

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The amount lost was `lostEur` until every account had its own currency. An agent service that has not restarted yet still answers with the old name: read both. */
const withLostAmount = (value: unknown): unknown => {
  const renamed = (row: Row): Row => (row.lostAmount === undefined && 'lostEur' in row ? { ...row, lostAmount: row.lostEur } : row);
  if (!isRow(value)) return value;
  const root = renamed(value);
  return Array.isArray(root.items) ? { ...root, items: root.items.map((item) => (isRow(item) ? renamed(item) : item)) } : root;
};

/** Madison's audit of the keywords we bid on and the search terms they matched: a verdict per item and a write-up. */
const keywordAuditResultSchema = z.preprocess(
  withLostAmount,
  z.object({
    summary: z.string().max(6000),
    lostAmount: z.number().min(0).nullable(),
    items: z
      .array(
        z.object({
          itemId: databaseId('itemId'),
          verdict: z.enum(MADISON_AUDIT_VERDICTS),
          reason: z.string().max(240),
          lostAmount: z.number().min(0).nullable(),
          action: itemActionSchema.nullable(),
        }),
      )
      .max(2000),
    proposals: z.array(actionSchema.extend({ campaignId: campaignId.nullable(), expectedEffect: z.string().max(200) })).max(8),
    notes: z.array(noteSchema).max(20),
  }),
);
export type KeywordAuditResult = z.infer<typeof keywordAuditResultSchema>;

/** The params each kind's job carries, as the input route reads them off the query. */
export const jobParamsSchemas = {
  'hourly-triage': z.object({
    sweepId: databaseId('sweepId').optional(),
    findingIds: z
      .string()
      .transform((ids) => ids.split(','))
      .pipe(z.array(databaseId('findingIds')).min(1).max(10))
      .optional(),
  }),
  'daily-review': z.object({ date: isoDate, customerId: reviewCustomerId.optional() }),
  'weekly-review': z.object({ weekEnding: isoDate, customerId: reviewCustomerId.optional() }),
  'keyword-audit': z.object({ auditId: databaseId('auditId') }),
} as const;

/** A finished job's result next to its kind, so the applier reads each kind's shape without a cast. */
export const jobResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hourly-triage'), result: hourlyTriageResultSchema }),
  z.object({ kind: z.literal('daily-review'), result: dailyReviewResultSchema }),
  z.object({ kind: z.literal('weekly-review'), result: weeklyReviewResultSchema }),
  z.object({ kind: z.literal('keyword-audit'), result: keywordAuditResultSchema }),
]);
export type JobResult = z.infer<typeof jobResultSchema>;
