import { z } from 'zod';
import { isValidObjectId } from '../api/database-id';
import { MADISON_PLATFORMS } from './config';
import { isTimeZone } from './format';
import { MADISON_NOTE_MAX_LENGTH } from '../db/schema/madison-campaign-notes';
import { MADISON_EVENT_TYPES } from '../db/schema/madison-events';
import { MADISON_FEED_IMPORTANCES, MADISON_FEED_KINDS } from '../db/schema/madison-feed-items';
import { MADISON_CHECK_KEYS, MADISON_SEVERITIES } from '../db/schema/madison-findings';
import { MADISON_AUDIT_ITEM_KINDS, MADISON_AUDIT_VERDICTS } from '../db/schema/madison-keyword-audit-items';
import { MADISON_MATCH_SOURCES } from '../db/schema/madison-keyword-audits';

const googleAdsId = (field: string) => z.string().regex(/^\d+$/, { error: `Invalid ${field} format` });

const paging = {
  limit: z.coerce.number().int().positive().max(100).optional().default(25),
  skip: z.coerce.number().int().min(0).optional().default(0),
};

const listQuerySchema = z.object({
  /** One platform's account; absent reads every account Madison watches. */
  platform: z.enum(MADISON_PLATFORMS as ['google', 'meta']).optional(),
  days: z
    .union([z.literal('all'), z.coerce.number().int().min(1).max(90)])
    .optional()
    .default(7),
  campaignId: googleAdsId('campaignId').optional(),
  adGroupId: googleAdsId('adGroupId').optional(),
  /**
   * The clock of the person who looks: `days` are its days. Absent, they are the ad account's; so also for a zone that a new browser
   * knows and this server does not, as a list with other days is better than no list.
   */
  timeZone: z.string().max(64).refine(isTimeZone).optional().catch(undefined),
  ...paging,
});

export type MadisonListQuery = z.infer<typeof listQuerySchema>;

const severity = z.enum(MADISON_SEVERITIES).optional();

export const madisonProblemsQuerySchema = listQuerySchema.extend({
  severity,
  checkKey: z.enum(MADISON_CHECK_KEYS).optional(),
  important: z
    .stringbool({ truthy: ['true'], falsy: ['false'] })
    .optional()
    .meta({ type: 'boolean' }),
  showCleared: z
    .stringbool({ truthy: ['true'], falsy: ['false'] })
    .optional()
    .meta({ type: 'boolean' }),
  openOnly: z
    .stringbool({ truthy: ['true'], falsy: ['false'] })
    .optional()
    .meta({ type: 'boolean' }),
});
export type MadisonProblemsQuery = z.infer<typeof madisonProblemsQuerySchema>;

export const madisonHistoryQuerySchema = listQuerySchema.extend({
  severity,
  type: z.enum(MADISON_EVENT_TYPES).exclude(['change']).optional(),
});
export type MadisonHistoryQuery = z.infer<typeof madisonHistoryQuerySchema>;

const googleEnum = (field: string) => z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/, { error: `Invalid ${field} format` });
/** Google names its tools in enum case; Meta by the app that made the change (`Social Media Connector`). */
const changeClient = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _.()-]{0,63}$/, { error: 'Invalid client format' });

export const madisonChangesQuerySchema = listQuerySchema.extend({
  actor: z.string().min(1).max(320).optional(),
  resourceType: googleEnum('resourceType').optional(),
  operation: googleEnum('operation').optional(),
  client: changeClient.optional(),
  movesSpend: z
    .stringbool({ truthy: ['true'], falsy: ['false'] })
    .optional()
    .meta({ type: 'boolean' }),
  /** `google` is the name `platform` had while Google was the only account. */
  origin: z
    .enum(['staff', 'platform', 'automation', 'google'])
    .transform((origin) => (origin === 'google' ? 'platform' : origin))
    .optional(),
});
export type MadisonChangesQuery = z.infer<typeof madisonChangesQuerySchema>;

export const madisonChangesExportQuerySchema = madisonChangesQuerySchema.omit({ limit: true, skip: true });
export type MadisonChangesExportQuery = z.infer<typeof madisonChangesExportQuerySchema>;

export const madisonStreamQuerySchema = listQuerySchema.omit({ adGroupId: true, days: true }).extend({
  days: z
    .union([z.literal('all'), z.coerce.number().int().min(1).max(90)])
    .optional()
    .default(30),
  kind: z
    .string()
    .transform((value) => value.split(','))
    .pipe(z.array(z.enum(MADISON_FEED_KINDS)).min(1).max(MADISON_FEED_KINDS.length))
    .optional(),
  importance: z.enum(MADISON_FEED_IMPORTANCES).optional(),
  showCleared: z
    .stringbool({ truthy: ['true'], falsy: ['false'] })
    .optional()
    .meta({ type: 'boolean' }),
});
export type MadisonStreamQuery = z.infer<typeof madisonStreamQuerySchema>;

export const madisonJobsQuerySchema = listQuerySchema.pick({ days: true, platform: true, timeZone: true, limit: true, skip: true });

export const madisonKeywordAuditsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(52).optional().default(12),
});
export type MadisonKeywordAuditsQuery = z.infer<typeof madisonKeywordAuditsQuerySchema>;

export const madisonKeywordItemsQuerySchema = z.object({
  auditId: z.string().refine(isValidObjectId, { error: 'Invalid auditId format' }),
  kind: z.enum(MADISON_AUDIT_ITEM_KINDS).optional(),
  campaignId: googleAdsId('campaignId').optional(),
  matchSource: z.enum(MADISON_MATCH_SOURCES).optional(),
  matchType: googleEnum('matchType').optional(),
  verdict: z.enum([...MADISON_AUDIT_VERDICTS, 'unreviewed']).optional(),
  signal: z.enum(MADISON_CHECK_KEYS).optional(),
  ...paging,
});
export type MadisonKeywordItemsQuery = z.infer<typeof madisonKeywordItemsQuerySchema>;

export const madisonKeywordAuditParamsSchema = z.object({
  id: z.string().refine(isValidObjectId, { error: 'Invalid audit id format' }),
});

export const madisonStreamDismissBodySchema = z.object({
  ids: z
    .array(z.string().refine(isValidObjectId, { error: 'Invalid item id format' }))
    .min(1)
    .max(100),
  dismissed: z.boolean(),
});

export const madisonSignalsClearBodySchema = z.object({
  ids: z
    .array(z.string().refine(isValidObjectId, { error: 'Invalid signal id format' }))
    .min(1)
    .max(100),
  cleared: z.boolean(),
});

export const madisonStreamFeedbackBodySchema = z.object({
  feedback: z.enum(['agree', 'disagree']),
  note: z.string().trim().max(2000).optional(),
});

export const madisonCampaignParamsSchema = z.object({ id: googleAdsId('campaign id') });

/** Which platform's account to read; absent reads every account Madison watches. */
export const madisonPlatformQuerySchema = z.object({ platform: listQuerySchema.shape.platform });

export const madisonSweepBodySchema = z.object({
  kind: z.enum(['hourly', 'daily', 'weekly']),
  platform: z.enum(MADISON_PLATFORMS as ['google', 'meta']).optional(),
});

export const madisonCampaignNoteBodySchema = z.object({
  platform: listQuerySchema.shape.platform,
  staffNote: z.string().trim().max(MADISON_NOTE_MAX_LENGTH).nullable(),
});

export const madisonAlertParamsSchema = z.object({
  id: z.string().refine(isValidObjectId, { error: 'Invalid alert id format' }),
});

export const madisonSignalParamsSchema = z.object({
  id: z.string().refine(isValidObjectId, { error: 'Invalid signal id format' }),
});

export const madisonReportParamsSchema = z.object({
  id: z.string().refine(isValidObjectId, { error: 'Invalid report id format' }),
});
