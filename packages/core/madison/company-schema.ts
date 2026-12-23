import { Cron } from 'croner';
import { z } from 'zod';
import type { MadisonCheckKey } from '../db/schema/madison-findings';
import { DEFAULT_SCHEDULES, DEFAULT_SEARCH_INTENT_TEXTS, DEFAULT_WORKSPACE_ID, RULE_CHECK_KEYS } from './company-defaults.ts';
import { WORKSPACE_ID_PATTERN } from '../db/workspace-setting.ts';

// The keys of madison.yaml; examples/company/madison.yaml shows the common ones.

/** Every check of Madison: the list of `MADISON_CHECK_KEYS` without `user-rule`, which is a person's rule and no setting. That one lives with its table, and every table reads the workspace id from these settings. */
const CHECK_KEYS = [
  'spend-pace',
  'zero-delivery',
  'status-flip',
  'cpc-blowout',
  'cpc-drift',
  'conversion-health',
  'budget-limited',
  'frequency',
  'search-term-waste',
  'keyword-waste',
  'negative-conflict',
  'off-brand',
  'term-cpc-outlier',
] as const satisfies readonly MadisonCheckKey[];

const text = z.string().trim().min(1);
/** A Zernio id is hex: unquoted, YAML reads one of digits only (or digits and one `e`) as a number, which loses digits. */
const zernioId = z.string({ error: 'must be a Zernio id, in quotes' }).trim().min(1);
/** A regular expression with exactly one group (the brand), which has to compile. */
const competitorPattern = z.string().refine(
  (pattern) => {
    try {
      return new RegExp(`${pattern}|`).exec('')?.length === 2;
    } catch {
      return false;
    }
  },
  { error: 'must be a regular expression with one group around the brand, such as ^rival: (.+)$' },
);
const lowerCaseWords = z.array(text.transform((word) => word.toLowerCase()));
const amount = z.number().nonnegative();
const count = z.int().nonnegative();
const days = z.int().positive();
/** Settings that each have a default: any may be left out, and one that is not listed is refused. */
const settings = <Shape extends z.ZodRawShape>(shape: Shape) => z.strictObject(shape).partial().optional();

const timeZone = z.string().refine(
  (zone) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  },
  { error: 'is not a time zone, such as America/New_York or UTC' },
);

const CRON_NAMES = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|sun|mon|tue|wed|thu|fri|sat)\b/gi;

/** Whether `cron` is a standard five-field cron (no seconds, no `L`, `W` or `#`) that fires at some time. */
function isCron(cron: string): boolean {
  if (cron.split(' ').length !== 5 || !/^[\d*,/ -]+$/.test(cron.replace(CRON_NAMES, '0'))) return false;
  try {
    return new Cron(cron, { mode: '5-part', timezone: 'UTC' }).nextRun() !== null;
  } catch {
    return false;
  }
}

/** A five-field cron, or null for `off`. */
const schedule = z
  .string()
  .transform((cron) => cron.trim().replace(/\s+/g, ' '))
  .refine((cron) => cron === 'off' || isCron(cron), { error: 'must be a five-field cron that fires, such as "20 6 * * *", or off' })
  .transform((cron) => (cron === 'off' ? null : cron));

const SWEEP_SCHEDULES = ['hourly', 'daily', 'weekly'] as const;

const schedulesSchema = z
  .strictObject({
    /** The zone the crons are read in. */
    timeZone: timeZone.default(DEFAULT_SCHEDULES.timeZone),
    hourly: schedule.default(DEFAULT_SCHEDULES.hourly),
    daily: schedule.default(DEFAULT_SCHEDULES.daily),
    weekly: schedule.default(DEFAULT_SCHEDULES.weekly),
    /** How often the scheduler looks for routines that are due: staff pick a routine's minute, so every minute. */
    routines: schedule.default(DEFAULT_SCHEDULES.routines),
  })
  .superRefine((schedules, ctx) => {
    // A run is told apart by its cron alone (`sweepKindForCron`), so two schedules with one cron would run only the first.
    const seen = new Map<string, string>([...(schedules.routines ? [[schedules.routines, 'routines'] as const] : [])]);
    for (const kind of SWEEP_SCHEDULES) {
      const cron = schedules[kind];
      if (!cron) continue;
      const other = seen.get(cron);
      if (other)
        ctx.addIssue({ code: 'custom', path: [kind], message: `has the same cron as schedules.${other}; move one of them by a minute` });
      seen.set(cron, kind);
    }
  });

const toleranceSchema = settings({
  'spend-pace': settings({ ratio: amount }),
  'zero-delivery': settings({ hoursWithoutImpressions: amount }),
  'budget-limited': settings({ lostToBudget: amount }),
  'cpc-drift': settings({ ratio: amount }),
});

/** The thresholds of each check, as config.ts explains them. */
const checksSchema = settings({
  'spend-pace': settings({
    open: settings({ high: amount, low: amount }),
    hold: settings({ high: amount, low: amount }),
    criticalHigh: amount,
    budgetMultiple: amount.nullable(),
    minExpectedSpend: amount,
    minExpectedBudgetShare: amount.nullable(),
    madMultiplier: amount,
    budgetChangeQuietDays: days,
    budgetChangeSettleDays: days,
    confirm: z.boolean(),
  }),
  'zero-delivery': settings({ minExpectedImpressions: amount, minExpectedDayImpressions: amount }),
  'cpc-blowout': settings({
    ratio: amount,
    minHourSpend: amount,
    minHourBudgetShare: amount.nullable(),
    baselineDays: days,
    minBaselineClicks: count,
    excludedChannelTypes: z.array(text).nullable(),
  }),
  'cpc-drift': settings({
    open: amount,
    critical: amount,
    hold: amount,
    minSpend: amount,
    lowClicks: count,
    lowClickMinSpend: amount,
    baselineDays: days,
    minBaselineClicks: count,
  }),
  'conversion-health': settings({ zeroDays: days }),
  'budget-limited': settings({ days, open: amount, hold: amount, rankLostShare: amount }),
  frequency: settings({ max: amount, channelTypes: z.array(text).nullable() }),
  'search-term-waste': settings({ spendFloor: amount, days, topTerms: days }),
  'keyword-waste': settings({ minSpend: amount, criticalSpend: amount, topKeywords: days }),
  'negative-conflict': settings({ topKeywords: days }),
  'off-brand': settings({ words: lowerCaseWords, minClicks: count, topItems: days }),
  'term-cpc-outlier': settings({
    days,
    minSpend: amount,
    ratioToCampaignCpc: amount,
    minCpc: amount,
    criticalSpend: amount,
    topTerms: days,
  }),
});

/** One ad account: which one it is, then every setting of config.ts, each with a default per platform. */
const accountSchema = z
  .strictObject({
    platform: z.enum(['google', 'meta']),
    /** The ad platform's id. YAML reads an unquoted Google id as a number. */
    customerId: z.union([z.string(), z.int()]).transform(String),
    /** The ad account's connection in Zernio, and the profile that holds it. */
    socialAccountId: zernioId,
    profileId: zernioId,
    currency: z.string().regex(/^[A-Z]{3}$/, { error: 'must be a currency code, such as EUR' }),
    timeZone,
    enabled: z.boolean().optional(),
    conversionLagDays: count.optional(),
    baselineWeeks: days.optional(),
    minBaselineSamples: days.optional(),
    floors: settings({ impressions: amount, clicks: amount, conversions: amount, spend: amount, weekImpressions: amount }),
    checks: checksSchema,
    keywordAudit: settings({ minTermSpend: amount, maxTerms: days, maxKeywords: days, maxHeadlinesPerTerm: days }),
    /** What the account usually spends a day, in its currency: the money limits of the checks are shares of it (config.ts). */
    dailySpend: amount.positive().optional(),
    classifierAsksPerSweep: count.optional(),
    knownCompetitors: z.array(text).optional(),
    /** A regular expression with one group around the brand, read on the name of each ad group. */
    competitorAdGroupPattern: competitorPattern.nullable().optional(),
    spendMovingPatterns: lowerCaseWords.optional(),
    goalChangeWatchDays: days.optional(),
    /** The settings of the removed proposals job: still accepted, so that a file that names them loads, and read by nothing. */
    proposals: settings({
      youtubeChannelId: z
        .string()
        .regex(/^[\w-]+$/, { error: 'must be a YouTube channel id' })
        .nullable(),
      sitemapUrl: z.url({ protocol: /^https?$/ }).nullable(),
      maxInputsPerJob: days,
      minHoursBetweenJobs: amount,
      baselineDays: days,
    }),
    retention: settings({
      scorecardDays: days,
      reviewDays: days,
      eventDays: days,
      hourlySweepDays: days,
      jobDays: days,
      feedItemDays: days,
      resolvedFindingDays: days,
      reportSweepDays: days,
      keywordAuditDays: days,
      proposalDays: days,
    }),
    triage: settings({
      checks: z.array(z.enum(CHECK_KEYS)),
      maxCandidates: days,
      staleAfterMs: count,
      tolerance: toleranceSchema,
      movesCountFromHour: settings({ 'spend-pace': z.int().min(0).max(23) }),
    }),
    resolveAfterMisses: days.optional(),
    reviveWithinMs: count.optional(),
    eventFindingTtlMs: count.optional(),
    infoEventFindingTtlMs: count.optional(),
    eventRuleRunLookbackMs: count.optional(),
    staleRunningSweepMs: count.optional(),
    statusEventLookbackMs: count.optional(),
    enabledChecks: z.array(z.enum(CHECK_KEYS)).nullable().optional(),
    ruleChecks: z.array(z.enum(RULE_CHECK_KEYS)).optional(),
    rulesRunAt: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: 'must be a time, such as 06:00' })
      .optional(),
    /**
     * Meta only: the action types that count as a lead, in tiers. The first tier with a count is the count, so one conversion
     * that Meta reports under several keys counts once. Absent: Meta's standard lead keys.
     */
    leadActions: z
      .array(
        z
          .array(text)
          .min(1)
          .refine((tier) => new Set(tier).size === tier.length, { error: 'names a key twice, which would count its leads twice' }),
      )
      .min(1)
      .optional(),
  })
  .superRefine(({ platform, customerId, leadActions }, ctx) => {
    const [shape, example] =
      platform === 'google' ? [/^\d+$/, 'digits only, such as 1234567890'] : [/^act_\d+$/, 'act_ and digits, such as act_1234567890'];
    if (!shape.test(customerId)) ctx.addIssue({ code: 'custom', path: ['customerId'], message: `must be ${example}` });
    if (leadActions && platform !== 'meta') ctx.addIssue({ code: 'custom', path: ['leadActions'], message: 'is for a meta account only' });
  });
export type CompanyAccount = z.output<typeof accountSchema>;

/**
 * The answers the classifier gives besides a product: they are stored as an intent, so no product may have their key. They are
 * `MADISON_COMPETITOR_INTENT` and `MADISON_OFF_INTENT` of db/schema/madison-search-intents.ts, which this file does not
 * import (the browser loads it); a test of company-config checks that they agree.
 */
const FIXED_INTENTS = ['competitor', 'off-intent'];

/**
 * What the classifier reads a Google search or keyword as wanting. `instructions` is the question the classifier answers, `products` are the
 * answers that are one of the company's products, and `competitor` and `offIntent` describe the other two. Absent, the classifier is
 * not asked.
 */
const searchIntentsSchema = z
  .strictObject({
    instructions: text,
    products: z
      .array(
        z.strictObject({
          /** Stored with each answer: changing it later leaves the answers before without a label. */
          key: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, { error: 'must be lower-case letters, digits, - and _' }),
          /** What the pages show for the product. */
          label: text,
          /** What an ad that sells the product talks about. Absent: the company does not advertise it, and the classifier never picks it. */
          pitch: text.optional(),
        }),
      )
      .min(1)
      .refine((products) => products.some((product) => product.pitch), { error: 'needs at least one product with a pitch' }),
    /** The classifier adds the competitors it knows of as examples. */
    competitor: text.default(DEFAULT_SEARCH_INTENT_TEXTS.competitor),
    offIntent: text.default(DEFAULT_SEARCH_INTENT_TEXTS.offIntent),
  })
  .superRefine(({ products }, ctx) => {
    products.forEach(({ key }, index) => {
      if (FIXED_INTENTS.includes(key))
        ctx.addIssue({ code: 'custom', path: ['products', index, 'key'], message: `${key} is an answer of its own` });
      else if (products.findIndex((product) => product.key === key) !== index)
        ctx.addIssue({ code: 'custom', path: ['products', index, 'key'], message: `a second product ${key}` });
    });
  });

const companySchema = z
  .strictObject({
    workspace: z
      .strictObject({
        /** Every row in the database carries it: changing it later hides the rows stored before. */
        id: z.string().regex(WORKSPACE_ID_PATTERN, { error: 'must be lower-case letters, digits, - and _' }).default(DEFAULT_WORKSPACE_ID),
        /** Its id when absent. */
        name: text.optional(),
      })
      .prefault({}),
    /** At most one account per platform. Absent or empty, there are no accounts: config.ts has one for each platform, disabled, so that the app starts. A person chooses them in the set-up page. */
    accounts: z.array(accountSchema).optional(),
    /** Who may sign in: an address, or `@domain` for everyone on it. An empty list or none lets nobody in. Local sign-in does not read it. */
    allowedEmails: z.array(text.toLowerCase().regex(/^[^@\s]*@[^@\s]+$/, { error: 'must be an email address or @domain' })).optional(),
    /**
     * The sites an unattended job could fetch, `example.com` or `*.example.com`. Nothing reads it now (jobs fetch no pages); it
     * stays accepted so that settings that still name it load.
     */
    sites: z
      .array(
        text.toLowerCase().regex(/^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/, {
          error: 'must be a host, such as example.com or "*.example.com"',
        }),
      )
      .optional(),
    /** Where the company reads the numbers of its campaigns. The page of a campaign links to it. */
    adsDashboardUrl: z.url({ protocol: /^https?$/ }).optional(),
    searchIntents: searchIntentsSchema.optional(),
    schedules: schedulesSchema.prefault({}),
  })
  .superRefine(({ workspace, accounts }, ctx) => {
    if (!accounts && workspace.id !== DEFAULT_WORKSPACE_ID)
      ctx.addIssue({ code: 'custom', path: ['accounts'], message: `is required for the workspace ${workspace.id}` });
    accounts?.forEach(({ platform }, index) => {
      if (accounts.findIndex((account) => account.platform === platform) !== index)
        ctx.addIssue({
          code: 'custom',
          path: ['accounts', index, 'platform'],
          message: `a second ${platform} account: Madison watches one per platform`,
        });
    });
  });
export type CompanyConfig = z.output<typeof companySchema>;

/** `accounts.0.checks.spend-pace.confirm: message`; for an unknown key, the key itself and not the object that holds it. */
function describeIssue(issue: z.core.$ZodIssue): string {
  const at = issue.path.map(String);
  if (issue.code === 'unrecognized_keys') return issue.keys.map((key) => `${[...at, key].join('.')}: unknown key`).join('; ');
  return `${at.join('.') || 'the settings'}: ${issue.message}`;
}

/** The settings in `raw`, with the defaults filled in. `source` says in the error where they came from. */
export function parseCompanyConfig({ raw, source }: { raw: unknown; source: string }): CompanyConfig {
  const parsed = companySchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Wrong company settings in ${source}: ${parsed.error.issues.map(describeIssue).join('; ')}`);
  return parsed.data;
}
