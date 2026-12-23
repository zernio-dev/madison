import type { MadisonCheckKey } from '../db/schema/madison-findings';
import { activeCompanyConfig, activeWorkspaceId } from './active-workspace';
import { reloadCompanyConfig } from './company-config';
import { RULE_CHECK_KEYS, type RuleCheckKey } from './company-defaults';
import type { CompanyAccount, CompanyConfig } from './company-schema';
import { workspaceContext } from './workspace-context';
import { spendLimitsFor } from './spend-scale';

export { RULE_CHECK_KEYS, type RuleCheckKey };

const HOUR_MS = 60 * 60 * 1000;

/**
 * Days a deleted chat or routine stays in Deleted, where staff can restore it. Then the daily purge removes it for good,
 * here and, for a chat, on madison-agentd (chat/purge-chats.ts). madison-agentd purges any it still has a day later (apps/server/src/agent.ts PURGE_AFTER_DAYS).
 */
export const DELETED_CHAT_DAYS = 30;

/** The oldest delete that can still be restored; a chat deleted before it waits for the daily purge. */
export const restorableSince = (now: Date): Date => new Date(now.getTime() - DELETED_CHAT_DAYS * 24 * HOUR_MS);

/** The sweep that reads each rule check: an hourly rule runs every hour and its alerts are read by the hourly sweep; the others run each day at `rulesRunAt`. */
export const RULE_CHECK_KIND: Record<RuleCheckKey, 'daily' | 'hourly' | 'weekly'> = {
  'cpc-drift': 'daily',
  'conversion-health': 'daily',
  frequency: 'daily',
  'zero-delivery': 'hourly',
  'cpc-blowout': 'hourly',
  'spend-pace': 'hourly',
  'budget-limited': 'daily',
  'search-term-waste': 'weekly',
  'keyword-waste': 'weekly',
  'negative-conflict': 'weekly',
  'term-cpc-outlier': 'daily',
};

/** The ad platforms Madison watches, one account each. */
export type MadisonPlatform = 'google' | 'meta';
export const MADISON_PLATFORMS: readonly MadisonPlatform[] = ['google', 'meta'];

/**
 * What a Google Ads account starts from. The ids stand for no account: the company's settings name the real ones, and so
 * they do for what is only true of one company (its conversion action, competitors, off-brand words, videos and pages).
 */
const GOOGLE_DEFAULTS = {
  /** The workspace whose rows this account's sweeps, jobs and reads write and filter on: set per workspace (madisonAccounts). */
  workspaceId: '' as string,
  enabled: true,
  platform: 'google',
  customerId: '0000000000',
  /** The ad account's connection in Zernio. */
  socialAccountId: '000000000000000000000000',
  /** The connection's profile: the status-flip event automation is scoped to it. */
  profileId: '000000000000000000000000' as string,
  currency: 'USD',
  /** The ad account's own, as the campaigns source logs it (`customer.time_zone`) on the first sweep. */
  timeZone: 'UTC' as string,
  /** Conversions reach Google about a day late, so daily economics score day D-2. */
  conversionLagDays: 2,
  baselineWeeks: 8,
  minBaselineSamples: 4,
  floors: { impressions: 500, clicks: 20, conversions: 3, spend: 10, weekImpressions: 500 },
  checks: {
    /**
     * `open` thresholds open the rule's alert, `hold` keeps it open; `confirm` opens it only on the second consecutive match.
     * The finding follows the alert: the sweep adds no wait of its own to open it or to resolve it.
     * A pace is judged only where the same hours usually spend `minExpectedSpend`, and spending slower only where they usually serve
     * the impressions floor. `budgetChangeQuietDays` after a budget change on the campaign only the `budgetMultiple` rule can fire, and until
     * `budgetChangeSettleDays` (the usual still holds weeks on the old budget) a faster pace counts only once the day's budget is spent.
     * Null `budgetMultiple` and `minExpectedBudgetShare`: campaigns without their own budget (Meta ad set budgets) read no budget, so
     * the budget leaves would keep every pace from matching and the twice-the-budget rule could never fire.
     */
    'spend-pace': {
      open: { high: 1.6, low: 0.4 },
      hold: { high: 1.3, low: 0.55 },
      criticalHigh: 2.2,
      budgetMultiple: 2 as number | null,
      minExpectedSpend: 10,
      minExpectedBudgetShare: 0.05 as number | null,
      madMultiplier: 3,
      budgetChangeQuietDays: 3,
      budgetChangeSettleDays: 27,
      confirm: true,
    },
    /** `minExpectedDayImpressions` is the 3-hour floor kept up for a whole day (8 windows of 3 hours), so both branches notice the same size of campaign. */
    'zero-delivery': { minExpectedImpressions: 50, minExpectedDayImpressions: 400 },
    /**
     * The last complete hour at `ratio` times the campaign's cost per click over the `baselineDays` before today, once the hour spent
     * at least `minHourSpend` and `minHourBudgetShare` of the daily budget. Critical at once: after a goal change, Smart Bidding can
     * buy single clicks for many times the usual price. Null share: campaigns without their own budget (Meta ad set budgets) would never match the budget leaf.
     * `excludedChannelTypes` are not judged: a video campaign pays for views, so an hour without a click is normal there.
     * Null judges every campaign (Meta has no channel types).
     */
    'cpc-blowout': {
      ratio: 5,
      minHourSpend: 100,
      minHourBudgetShare: 0.2 as number | null,
      baselineDays: 28,
      minBaselineClicks: 20,
      excludedChannelTypes: ['VIDEO'] as readonly string[] | null,
    },
    /**
     * Yesterday's cost per click (clicks and cost are final the next day) against the `baselineDays` before it. Below `lowClicks` clicks a day
     * is judged only once it spent `lowClickMinSpend`: two cheap clicks are noise, one click at many times the usual price is not.
     */
    'cpc-drift': {
      open: 2,
      critical: 3,
      hold: 1.6,
      minSpend: 50,
      lowClicks: 5,
      lowClickMinSpend: 100,
      baselineDays: 28,
      minBaselineClicks: 20,
    },
    'conversion-health': { zeroDays: 2 },
    'budget-limited': { days: 7, open: 0.5, hold: 0.4, rankLostShare: 0.5 },
    frequency: { max: 3.0, channelTypes: ['DISPLAY', 'VIDEO', 'DEMAND_GEN'] },
    'search-term-waste': { spendFloor: 50, days: 28, topTerms: 5 },
    /** One signal per campaign whose keywords spent over `minSpend` with no conversions in the search-term window. */
    'keyword-waste': { minSpend: 50, criticalSpend: 300, topKeywords: 5 },
    'negative-conflict': { topKeywords: 5 },
    /** Lower-case words that mark a search by someone who is not a buyer. They count only while the brain has no list of its own (brain/search-words.ts). */
    'off-brand': { words: [] as readonly string[], minClicks: 1, topItems: 5 },
    'term-cpc-outlier': { days: 7, minSpend: 20, ratioToCampaignCpc: 5, minCpc: 40, criticalSpend: 200, topTerms: 5 },
  },
  /** The weekly keyword audit: every enabled keyword, and the search terms that got clicks and spent at least `minTermSpend` or tripped a check. */
  keywordAudit: { minTermSpend: 5, maxTerms: 400, maxKeywords: 1500, maxHeadlinesPerTerm: 3 },
  /**
   * What the account usually spends a day, in its currency. The money limits of the checks (the spend floors, the spend a campaign
   * needs before a check judges it, the spend that makes a finding critical) are shares of it: the amounts in `checks`, `floors` and
   * `keywordAudit` are the ones for 100 a day, and another number scales them (spend-scale.ts). A limit that the settings name is not scaled.
   */
  dailySpend: 100,
  /**
   * Classifier calls one weekly sweep may make, biggest spenders first: each is a worker subrequest, and the sweep's own reads need the
   * rest of the budget. Answers are kept, so a text left out is asked the next week.
   */
  classifierAsksPerSweep: 600,
  /** Competitors the classifier should recognize beyond the ones the account's own competitor ad groups already name (find-competitors.ts). */
  knownCompetitors: [] as readonly string[],
  /**
   * A regular expression, with one group around the brand, that reads a competitor's name from the name of an ad group (find-competitors.ts),
   * for a company that keeps one ad group per competitor. Case is ignored. Null reads none: only `knownCompetitors` count.
   */
  competitorAdGroupPattern: null as string | null,
  /** Lower-case fragments of a resource type or field path; a change that touches one moves spend. */
  spendMovingPatterns: ['budget', 'bid', 'cpc', 'cpm', 'cpv', 'targetcpa', 'targetroas', 'maximize', 'goal', 'conversion'],
  /**
   * Days a campaign stays watched after its conversion goals changed: Smart Bidding chases the new goal at any price (single
   * clicks at many times the usual price), and its CPA before the change measured something else.
   */
  goalChangeWatchDays: 14,
  retention: {
    scorecardDays: 120,
    reviewDays: 90,
    eventDays: 180,
    hourlySweepDays: 90,
    jobDays: 90,
    feedItemDays: 365,
    resolvedFindingDays: 180,
    reportSweepDays: 365,
    keywordAuditDays: 365,
    /** The old rows of the removed proposals job. */
    proposalDays: 365,
  },
  /**
   * When a live problem earns another Madison look: its evidence moved past the tolerance, or its last triage is older than `staleAfterMs`.
   * `checks` are the ones that signal a delivery or money problem on one campaign; the rest are signals the daily review sees as counts.
   */
  triage: {
    checks: ['spend-pace', 'zero-delivery', 'status-flip', 'budget-limited', 'cpc-blowout', 'cpc-drift'],
    maxCandidates: 40,
    staleAfterMs: 24 * HOUR_MS,
    /** A number is an absolute move of the field, `relative` a fraction of its previous value. `lostToBudget` is in percentage points. */
    tolerance: {
      'spend-pace': { ratio: 0.3 },
      'zero-delivery': { hoursWithoutImpressions: 2 },
      'budget-limited': { lostToBudget: 10 },
      'cpc-drift': { ratio: 0.5 },
    },
    /** A check's evidence has not settled before this account hour, so its moves are not worth another look. */
    movesCountFromHour: { 'spend-pace': 6 },
  },
  /** Consecutive sweeps a condition must go undetected before it resolves. */
  resolveAfterMisses: 2,
  /** A condition that resolved this recently comes back as the same finding. */
  reviveWithinMs: 48 * HOUR_MS,
  eventFindingTtlMs: 7 * 24 * HOUR_MS,
  /** An info event is context, not a problem: it closes this long after it was last seen. */
  infoEventFindingTtlMs: 24 * HOUR_MS,
  /** How far back each hourly sweep reads the runs of an event rule (cpc-blowout): a spike that cleared before a missed sweep or a failed read is still reported. */
  eventRuleRunLookbackMs: 6 * HOUR_MS,
  staleRunningSweepMs: 20 * 60 * 1000,
  /** How far back each hourly sweep reads the status automation's checks: a missed sweep or two still sees its events. */
  statusEventLookbackMs: 6 * HOUR_MS,
  /** Null runs every check; an account that names checks runs only those. */
  enabledChecks: null,
  /** Checks the account runs as Madison's ad rules (`rules/definitions.ts`) instead of a detector. */
  ruleChecks: [
    'cpc-drift',
    'conversion-health',
    'zero-delivery',
    'cpc-blowout',
    'spend-pace',
    'budget-limited',
    'frequency',
    'keyword-waste',
    'search-term-waste',
    'term-cpc-outlier',
    'negative-conflict',
  ],
  /** Account time the daily and weekly rules run each day: before the 06:20 UTC daily and the Monday 06:40 UTC weekly sweeps read them, in both summer and winter time. */
  rulesRunAt: '06:00',
} as const;

/** Literal types widened to their primitives, in lists too: a company's file may hold other values. */
type Widen<T> = T extends string
  ? string
  : T extends number
    ? number
    : T extends boolean
      ? boolean
      : T extends readonly (infer Item)[]
        ? readonly Widen<Item>[]
        : { readonly [K in keyof T]: Widen<T[K]> };
type GoogleShape = Widen<typeof GOOGLE_DEFAULTS>;

export type MadisonConfig = Omit<GoogleShape, 'platform' | 'checks' | 'triage' | 'enabledChecks' | 'ruleChecks'> & {
  platform: MadisonPlatform;
  ruleChecks: readonly RuleCheckKey[];
  enabledChecks: readonly MadisonCheckKey[] | null;
  triage: Omit<GoogleShape['triage'], 'checks'> & { readonly checks: readonly MadisonCheckKey[] };
  /** Meta only: what counts as a lead, in tiers (ads/meta-leads.ts). Absent: Meta's standard lead keys. */
  leadActions?: readonly (readonly string[])[];
  checks: Omit<GoogleShape['checks'], 'frequency'> & {
    /** `channelTypes` null judges every campaign. */
    frequency: { readonly max: number; readonly channelTypes: readonly string[] | null };
  };
};

/** What an ad account starts from, per platform. */
const ACCOUNT_DEFAULTS: Record<MadisonPlatform, MadisonConfig> = {
  google: { ...GOOGLE_DEFAULTS },
  meta: {
    ...GOOGLE_DEFAULTS,
    platform: 'meta',
    customerId: 'act_0000000000',
    /** Meta attributes a signup to its click within the day; the day before yesterday is the last one that moves little. */
    conversionLagDays: 1,
    enabledChecks: ['spend-pace', 'zero-delivery', 'cpc-blowout', 'status-flip', 'cpc-drift', 'conversion-health', 'frequency'],
    ruleChecks: ['frequency', 'cpc-drift', 'conversion-health', 'zero-delivery', 'cpc-blowout', 'spend-pace'],
    /** For an account west of UTC: the evening before the account day the 06:20 UTC sweep reads. */
    rulesRunAt: '21:00',
    checks: {
      ...GOOGLE_DEFAULTS.checks,
      /** A small campaign spends little in an hour: a blowout matters from 20 in an hour. */
      'cpc-blowout': { ...GOOGLE_DEFAULTS.checks['cpc-blowout'], minHourSpend: 20, minHourBudgetShare: null, excludedChannelTypes: null },
      'spend-pace': { ...GOOGLE_DEFAULTS.checks['spend-pace'], budgetMultiple: null, minExpectedBudgetShare: null },
      frequency: { max: 2.5, channelTypes: null },
    },
  },
};

const isGroup = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `base` with the settings of `changes` on top, group by group. A list is replaced whole. */
function withSettings<T>(base: T, changes: unknown): T {
  if (changes === undefined) return base;
  if (!isGroup(base) || !isGroup(changes)) return changes as T;
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(changes)) merged[key] = withSettings(merged[key], value);
  return merged as T;
}

/** The account's settings with the money limits it does not name set to its share of `dailySpend` (spend-scale.ts). */
function withSpendLimits(account: CompanyAccount): CompanyAccount {
  const defaults = ACCOUNT_DEFAULTS[account.platform];
  if (account.dailySpend === undefined || account.dailySpend === defaults.dailySpend) return account;
  const limits = spendLimitsFor({ defaults, defaultDailySpend: defaults.dailySpend, dailySpend: account.dailySpend });
  return withSettings(limits, account) as CompanyAccount;
}

/** The full settings of an account of the company's settings, checked by company-config.ts. */
function accountOf(account: CompanyAccount): MadisonConfig {
  const defaults = ACCOUNT_DEFAULTS[account.platform];
  // An account that names its checks runs only those.
  const ruleChecks = defaults.ruleChecks.filter((key) => !account.enabledChecks || account.enabledChecks.includes(key));
  return withSettings({ ...defaults, ruleChecks }, account);
}

/**
 * A workspace whose settings name no ad account (`accounts` is absent or `[]`). It starts, and every page opens, but there is nothing to watch: these two
 * stand for no account, so they are off and no schedule sweeps them.
 */
const NO_ACCOUNTS: readonly MadisonConfig[] = MADISON_PLATFORMS.map((platform) => ({ ...ACCOUNT_DEFAULTS[platform], enabled: false }));

/** The accounts of any settings, also ones that are not saved yet (setup/check-settings.ts). The workspace's own are `madisonAccounts()`. */
export function readAccounts({ accounts }: CompanyConfig, workspaceId: string): readonly MadisonConfig[] {
  const list = accounts?.length
    ? accounts
        .map((account) => accountOf(withSpendLimits(account)))
        .sort((a, b) => MADISON_PLATFORMS.indexOf(a.platform) - MADISON_PLATFORMS.indexOf(b.platform))
    : NO_ACCOUNTS;
  return list.map((account) => ({ ...account, workspaceId }));
}

/** The accounts of each settings object read: a new madison.yaml, or another workspace, is a new object. */
const accountsOfSettings = new WeakMap<CompanyConfig, { workspaceId: string; accounts: readonly MadisonConfig[] }>();

/**
 * Every account the sweeps watch in the workspace the code runs for (active-workspace.ts), Google first: each runs its
 * own sweep, in this order. A self-hosted install's are those of its madison.yaml; in cloud mode, those of the workspace
 * of `withMadisonWorkspace`, and outside one this throws. Read it inside a function, never into a constant of a module.
 */
export function madisonAccounts(): readonly MadisonConfig[] {
  const settings = activeCompanyConfig();
  const workspaceId = activeWorkspaceId();
  const known = accountsOfSettings.get(settings);
  if (known?.workspaceId === workspaceId) return known.accounts;
  const accounts = readAccounts(settings, workspaceId);
  accountsOfSettings.set(settings, { workspaceId, accounts });
  return accounts;
}

/**
 * The Google Ads account, or the only account when there is no Google one. The keyword audit and every other Google-only
 * path read it directly; what runs for each account reads `madisonAccounts()`.
 */
export const madisonConfig = (): MadisonConfig => madisonAccounts()[0];

/** The account a stored row or a job names; absent is the first account (Google's), an id no account has is an error. */
export function madisonAccount(customerId?: string | null): MadisonConfig {
  const accounts = madisonAccounts();
  if (!customerId) return accounts[0];
  const account = accounts.find((candidate) => candidate.customerId === customerId);
  if (!account) throw new Error(`Madison watches no ad account ${customerId}`);
  return account;
}

/** The accounts of one platform, or all of them. */
export function madisonAccountsOf(platform?: MadisonPlatform | null): readonly MadisonConfig[] {
  const accounts = madisonAccounts();
  return platform ? accounts.filter((account) => account.platform === platform) : accounts;
}

/** The time zone a list narrowed to `platform` reads its days in; with every account in view, Google's. */
export function madisonTimeZoneOf(platform?: MadisonPlatform | null): string {
  const accounts = madisonAccountsOf(platform);
  return (accounts.length === 1 ? accounts[0] : madisonConfig()).timeZone;
}

/** The ad account ids of the workspace the code runs for. */
export const madisonCustomerIds = (): readonly string[] => madisonAccounts().map((account) => account.customerId);

/**
 * Takes the ad accounts a person chose on the Ad accounts page since the last call, with no restart. The web app calls it for each
 * request and the scheduler for each run. A wrong `madison.yaml` throws, and the accounts stay. In cloud mode a
 * workspace's settings are read for each `withMadisonWorkspace`, so there is nothing to take.
 */
export function refreshAccounts(): void {
  if (workspaceContext()) return;
  reloadCompanyConfig();
}

export const MADISON_PLATFORM_NAMES: Record<MadisonPlatform, string> = { google: 'Google', meta: 'Meta' };
