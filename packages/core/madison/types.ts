import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { MadisonConfig, MadisonPlatform, RuleCheckKey } from './config';

export type { MadisonConfig };
import type { CustomerScope } from './repositories/customer-scope';
export type { CustomerScope };
import type {
  MadisonBaselineSummary,
  MadisonCheckKey,
  MadisonFindingEvidence,
  MadisonFindingLifecycle,
  MadisonFindingRow,
  MadisonFindingScope,
  MadisonFindingState,
  MadisonSeverity,
} from '../db/schema/madison-findings';
import type { MadisonAccountChange, MadisonEventDetails, MadisonEventRow, MadisonEventType } from '../db/schema/madison-events';
import type { MadisonFindingReviewRow, MadisonProposedFix, MadisonReviewVerdict } from '../db/schema/madison-finding-reviews';
import type { MadisonCampaignScorecardInsert, MadisonCampaignScorecardRow } from '../db/schema/madison-campaign-scorecards';
import type {
  MadisonFeedAction,
  MadisonFeedFeedback,
  MadisonFeedImportance,
  MadisonFeedItemInsert,
  MadisonFeedItemRow,
  MadisonFeedKind,
  MadisonReportWriteup,
} from '../db/schema/madison-feed-items';
import type { MadisonCampaignNoteRow } from '../db/schema/madison-campaign-notes';
import type {
  MadisonAgentJobInsert,
  MadisonAgentJobKind,
  MadisonAgentJobReason,
  MadisonAgentJobRow,
  MadisonAgentJobStatus,
  MadisonJobCandidate,
} from '../db/schema/madison-agent-jobs';
import type {
  MadisonAuditSourceEconomics,
  MadisonKeywordAuditCampaign,
  MadisonKeywordAuditCampaignReview,
  MadisonKeywordAuditInsert,
  MadisonKeywordAuditRow,
  MadisonKeywordAuditTotals,
  MadisonMatchSource,
} from '../db/schema/madison-keyword-audits';
import type {
  MadisonAuditAction,
  MadisonAuditItemKind,
  MadisonAuditVerdict,
  MadisonAuditVerdictSource,
  MadisonKeywordAuditItemInsert,
  MadisonKeywordAuditItemRow,
} from '../db/schema/madison-keyword-audit-items';
import type { MadisonSearchIntentInsert, MadisonSearchIntentRow } from '../db/schema/madison-search-intents';
import type { MadisonCampaignSnapshot, MadisonSnapshotPayload, MadisonStateRow } from '../db/schema/madison-state';
import type {
  MadisonSweepKind,
  MadisonSweepReport,
  MadisonSweepRow,
  MadisonSweepStatus,
  MadisonSweepSummary,
  MadisonSweepTrigger,
} from '../db/schema/madison-sweeps';
import type { NegativeKeyword } from '../ads/google/match-negatives';

export type { MadisonBaselineSummary as BaselineSummary, MadisonFindingEvidence as FindingEvidence };
export type { MadisonCheckKey as CheckKey, MadisonSeverity as Severity };
export type {
  MadisonFindingRow as FindingRow,
  MadisonEventRow as EventRow,
  MadisonEventType as EventType,
  MadisonEventDetails as EventDetails,
};
export type { MadisonAccountChange as AccountChange, MadisonStateRow as StateRow };
export type { MadisonSweepKind as SweepKind, MadisonSweepTrigger as SweepTrigger, MadisonSweepStatus as SweepStatus };
export type { MadisonSweepReport as SweepReport };

/** Why a check was skipped on a sweep: a rule of the check, or the status automation, is not on the account or is off (`rule-missing`), Zernio cannot run any of its rules on this account (`not-available`), Madison does not make its rule now and none is there (`not-made`), Madison adds its rules by itself soon (`rule-comes`) or when it may change rules (`rule-waits`), its rule is new and did not run yet (`first-run`), its last run failed or missed its slot, or the check cannot be judged yet. */
export type RuleSkipReason =
  | 'read-failed'
  | 'rule-missing'
  | 'not-available'
  | 'not-made'
  | 'rule-comes'
  | 'rule-waits'
  | 'first-run'
  | 'run-failed'
  | 'run-stale';

/** `skipReasons` names why each skipped rule check was skipped; absent on sweeps stored before it existed and for the other checks, except a status check with no automation. */
export type SweepSummary = MadisonSweepSummary & { skipReasons?: Partial<Record<MadisonCheckKey, RuleSkipReason>> };
export type SweepRow = Omit<MadisonSweepRow, 'summary'> & { summary: SweepSummary | null };
export type { MadisonCampaignSnapshot as CampaignSnapshot, MadisonSnapshotPayload as SnapshotPayload };
export type { MadisonFindingReviewRow as ReviewRow, MadisonFeedFeedback as ReviewFeedback, MadisonReviewVerdict as ReviewVerdict };

/** How staff rated what Madison published (`agree` is useful, `disagree` not useful), overall and per kind of item; a kind nobody rated is absent. */
export interface FeedbackStats {
  reviews: number;
  agree: number;
  disagree: number;
  byKind: Partial<Record<MadisonFeedKind, { agree: number; disagree: number }>>;
}
export type { MadisonCampaignScorecardRow as ScorecardRow, MadisonCampaignScorecardInsert as ScorecardInsert };
export type { MadisonFeedItemRow as FeedItemRow, MadisonFeedItemInsert as FeedItemInsert };
export type { MadisonCampaignNoteRow as CampaignNoteRow, MadisonAgentJobRow as AgentJobRow, MadisonAgentJobInsert as AgentJobInsert };
export type { MadisonAgentJobKind as AgentJobKind, MadisonAgentJobReason as AgentJobReason, MadisonJobCandidate as JobCandidate };
export type {
  MadisonKeywordAuditRow as KeywordAuditRow,
  MadisonKeywordAuditInsert as KeywordAuditInsert,
  MadisonKeywordAuditItemRow as KeywordAuditItemRow,
  MadisonKeywordAuditItemInsert as KeywordAuditItemInsert,
};
export type {
  MadisonKeywordAuditCampaign as KeywordAuditCampaign,
  MadisonKeywordAuditCampaignReview as KeywordAuditCampaignReview,
  MadisonKeywordAuditTotals as KeywordAuditTotals,
};
export type {
  MadisonSearchIntentRow as SearchIntentRow,
  MadisonSearchIntentInsert as SearchIntentInsert,
  MadisonAuditVerdictSource as AuditVerdictSource,
};

/** The classifier's answer on a text: a product key of the company's `searchIntents`, `competitor` or `off-intent`, and how sure it is. */
export type SearchIntentAnswer = Pick<MadisonSearchIntentRow, 'intent' | 'confidence'>;
/** The classifier's answers by normalized text. */
export type SearchIntents = Map<string, SearchIntentAnswer>;
export type {
  MadisonAuditSourceEconomics as AuditSourceEconomics,
  MadisonAuditItemKind as AuditItemKind,
  MadisonAuditVerdict as AuditVerdict,
  MadisonAuditAction as AuditAction,
};

/** The live problems a job did not carry once its candidates were full, by check; computed when the input is read, never stored. */
export interface JobOmitted {
  count: number;
  byCheck: Partial<Record<MadisonCheckKey, number>>;
}

/** Who made an account change: a person on staff, or the ad platform (Google or Meta) on its own. */
/** `automation` is a test campaign or an audience sync: stored, but listed only when asked for and never reviewed. */
export type ChangeOrigin = 'staff' | 'platform' | 'automation';
export type ReviewedChangeOrigin = Exclude<ChangeOrigin, 'automation'>;

export type MadisonQueries = Pick<NodePgDatabase, 'select' | 'insert' | 'update' | 'delete'>;

/**
 * The app's pool or the scheduler's client, both built with `casing: 'snake_case'`.
 * `transaction` is declared as a method so the app's schema-typed database stays assignable.
 */
export interface MadisonDb extends MadisonQueries {
  transaction<T>(run: (tx: MadisonQueries) => Promise<T>): Promise<T>;
}

/** @lintignore Read by apps/scheduler/, which knip does not scan. */
export interface CampaignObjects {
  campaigns: MadisonCampaignSnapshot[];
  timeZone: string | null;
}

export interface ChangeEvent {
  /** Google's `change_date_time`, account-local; compared as a string against the change cursor. */
  eventTime: string;
  at: Date;
  actor: string | null;
  campaignId: string | null;
  adGroupId: string | null;
  changedFields: string[];
  severity: 'info' | 'warn';
  change: MadisonAccountChange;
}

/** A `campaign.status_changed` event Madison's status automation recorded: raw platform statuses, Google's reasons sorted. */
export interface CampaignStatusEvent {
  eventId: string;
  at: string;
  campaignId: string;
  campaignName: string | null;
  status: string;
  previousStatus: string;
  reasons: string[];
  previousReasons: string[];
}

export interface CampaignDayEconomics {
  campaignId: string;
  campaignName: string | null;
  date: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
}

/** One campaign's search impression share over the last final week, with the traffic behind it. */
export interface ImpressionShareWeekRow {
  campaignId: string;
  campaignName: string | null;
  channelType: string | null;
  impressions: number;
  spend: number;
  searchImpressionShare: number | null;
  budgetLostShare: number | null;
  rankLostShare: number | null;
}

/** @lintignore Read by apps/scheduler/, which knip does not scan. */
export interface CampaignInventoryRow {
  platformCampaignId: string;
  name: string | null;
  status: string;
  channelType: string | null;
  spendInWindow: number;
}

/** Daily series of every delivering campaign. */
export interface CampaignEconomics {
  daily: CampaignDayEconomics[];
  /** The network had more rows than one read takes, so sums over the account are too low. */
  partial?: boolean;
}

export interface AdStrengthRow {
  adId: string;
  adGroupId: string;
  adGroupName: string | null;
  campaignId: string;
  campaignName: string | null;
  adStrength: string | null;
  approvalStatus: string | null;
}

export interface SearchTermRow {
  searchTerm: string;
  status: string | null;
  matchType: string | null;
  /** ADVERTISER_PROVIDED_KEYWORD, AI_MAX_BROAD_MATCH or AI_MAX_KEYWORDLESS; null on reports from before the field was read. */
  matchSource: string | null;
  campaignId: string | null;
  campaignName: string | null;
  adGroupId: string | null;
  adGroupName: string | null;
  impressions: number;
  clicks: number;
  costMicros: number;
  conversions: number;
}

export type { NegativeKeyword };

/** A keyword the account bids on, with its metrics over the search-term window. */
export interface KeywordRow {
  criterionId: string;
  text: string;
  matchType: string | null;
  status: string | null;
  qualityScore: number | null;
  campaignId: string;
  campaignName: string | null;
  adGroupId: string;
  adGroupName: string | null;
  impressions: number;
  clicks: number;
  costMicros: number;
  conversions: number;
}

interface AiMaxCampaignSetting {
  campaignId: string;
  campaignName: string | null;
  aiMaxEnabled: boolean | null;
  textCustomization: boolean | null;
  finalUrlExpansion: boolean | null;
}

interface AiMaxAdGroupSetting {
  adGroupId: string;
  adGroupName: string | null;
  campaignId: string;
  searchTermMatchingDisabled: boolean | null;
}

export interface AiMaxSettings {
  campaigns: AiMaxCampaignSetting[];
  adGroups: AiMaxAdGroupSetting[];
}

/** What AI Max showed for a search term: the headline it picked and where it sent the click. */
export interface AiMaxCombinationRow {
  searchTerm: string;
  headline: string | null;
  landingPage: string | null;
  campaignId: string | null;
  adGroupId: string | null;
  impressions: number;
  clicks: number;
  conversions: number;
}

/** One condition of an ad rule as it read on a campaign. */
interface RuleConditionRead {
  metric: string;
  window: string;
  /** `usual`: the reading is the window's usual value, not its current one. */
  of?: string;
  compareTo?: unknown;
  actual: number | null;
  /** Whether the condition held: a rule of which one condition is enough also gives those that did not. */
  met?: boolean;
}

/** What one of Madison's ad rules last saw: its latest run and the campaigns it holds an open alert on. */
export interface RuleMatch {
  id: string;
  name: string;
  campaignId: string | null;
  campaignName: string | null;
  conditions: RuleConditionRead[];
}

export interface RuleCheckState {
  checkKey: RuleCheckKey;
  /** Which of the check's rules this is (`rank` for budget-limited's second); null for its main rule. */
  variant?: string | null;
  ruleId: string;
  /** When Zernio made the rule: one that is new has no run yet. */
  madeAt?: string;
  /** What the rule judges is what Madison wrote for the settings of now. Missing or false: a person can have changed it. */
  asMade?: boolean;
  /** The account time at which a daily rule first runs each day, as Zernio has it. Missing for a rule with no such time. */
  runsAt?: string;
  /**
   * `today` is the account day the run judged, null when the run recorded no evaluation; `hourlyThrough` where its hourly windows ended;
   * `matchedTotal` how many objects it matched, of which `matches` holds the recorded ones.
   */
  lastRun: {
    ranAt: string;
    outcome: 'triggered' | 'cooldown' | 'no_match' | 'failed';
    today: string | null;
    hourlyThrough?: string | null;
    matchedTotal?: number | null;
  } | null;
  /** On a keyword or search-term rule, what its last run matched; its alerts are per keyword or term and are not read. */
  matches?: RuleMatch[];
  /**
   * On an event rule (cpc-blowout), every campaign its runs within `eventRuleRunLookbackMs` matched, newest run first, with the
   * account day and the hour that run judged: a match is an event even when its alert closed before a sweep read it.
   */
  recentMatches?: Array<RuleMatch & { today: string; hourlyThrough: string | null }>;
  /**
   * `matched` false: the rule holds the alert open without matching the campaign, and its run recorded no reading of it.
   * `lastEvaluatedAt` older than the last run: that run did not judge the campaign (a filter moved it to the check's other rule).
   */
  openAlerts: Array<{
    campaignId: string;
    severity: 'warning' | 'critical' | null;
    openedAt: string | null;
    lastEvaluatedAt?: string | null;
    campaignName: string | null;
    matched: boolean;
    conditions: RuleConditionRead[];
  }>;
}

export interface UserRuleAlert {
  objectId: string;
  /** The names, the campaign of anything below a campaign, and the conditions come from the rule's last run: absent when that run did not match the object. */
  objectName: string | null;
  campaignId: string | null;
  campaignName: string | null;
  severity: 'warning' | 'critical' | null;
  openedAt: string | null;
  matched: boolean;
  conditions: RuleConditionRead[];
}

/** An ad rule that a person made, with its open alerts. */
export interface UserRuleState {
  ruleId: string;
  name: string;
  level: string;
  /** What the rule does besides notify (`pause`, `adjust_budget`); empty for a monitoring rule. */
  changes: string[];
  /** The account day that the rule's last run judged: what `yesterday` in its conditions counts from. */
  today?: string | null;
  openAlerts: UserRuleAlert[];
}

export interface SourceData {
  campaigns: CampaignObjects;
  'rule-checks': RuleCheckState[];
  'user-rules': UserRuleState[];
  'change-events': ChangeEvent[];
  'status-events': CampaignStatusEvent[];
  'campaign-inventory': CampaignInventoryRow[];
  'campaign-economics': CampaignEconomics;
  'impression-share-week': ImpressionShareWeekRow[];
  'ad-strength': AdStrengthRow[];
  'search-terms': SearchTermRow[];
  negatives: NegativeKeyword[];
  keywords: KeywordRow[];
}

export type SourceKey = keyof SourceData;

export interface AccountClock {
  date: string;
  hour: number;
  weekday: string;
}

export interface DetectedFinding {
  key: string;
  checkKey: MadisonCheckKey;
  lifecycle: MadisonFindingLifecycle;
  severity: MadisonSeverity;
  title: string;
  scope: MadisonFindingScope;
  evidence: MadisonFindingEvidence;
  baseline: MadisonBaselineSummary | null;
  /** `hold` keeps a live finding alive without opening or escalating one: the band between a check's open and clear thresholds. */
  strength: 'open' | 'hold';
  /** The account change behind this finding is already an event of its own, so opening it writes no second one. */
  openedByChange?: boolean;
  /** No reading of its own (an ad rule's alert held open): a live finding keeps its evidence, title and scope. */
  keepsReading?: boolean;
}

export type LiveFinding = Pick<
  MadisonFindingRow,
  | 'id'
  | 'key'
  | 'checkKey'
  | 'lifecycle'
  | 'severity'
  | 'state'
  | 'firstSeenAt'
  | 'lastSeenAt'
  | 'occurrences'
  | 'snoozedUntil'
  | 'scope'
  | 'evidence'
>;

export interface FeedFinding {
  id: string;
  key: string;
  checkKey: MadisonCheckKey;
  lifecycle: MadisonFindingLifecycle;
  title: string;
  scope: MadisonFindingScope;
  severity: MadisonSeverity;
  state: MadisonFindingState;
  firstSeenAt: string;
  lastSeenAt: string;
  occurrences: number;
  snoozedUntil: string | null;
  resolvedAt: string | null;
  ackedBy: string | null;
  evidence: MadisonFindingEvidence;
  baseline: MadisonBaselineSummary | null;
}

/** Madison's latest read of a finding: whether it matters, why it happened, and what it would change. */
export interface FindingReview {
  id: string;
  important: boolean;
  verdict: MadisonReviewVerdict;
  confidence: number;
  cause: string;
  explanation: string;
  proposedFix: MadisonProposedFix | null;
  reviewedAt: string;
  /** Whether the verdict still counts. Not on a critical problem, nor once the severity changed or Madison last agreed over a day ago. */
  stands: boolean;
}

/** A finding written for a person: what is wrong and the numbers behind it, with Madison's review once there is one. */
export interface Problem extends FeedFinding {
  /** The account the problem is on, and the currency of its money. */
  platform: MadisonPlatform;
  currency: string;
  headline: string;
  detail: string;
  review: FindingReview | null;
  /** A review staff asked for on it, where the Signals list reads them. */
  reviewRequest?: AlertReview | null;
}

export interface FeedSweep {
  id: string;
  platform: MadisonPlatform;
  kind: MadisonSweepKind;
  status: MadisonSweepStatus;
  trigger: MadisonSweepTrigger;
  startedAt: string;
  finishedAt: string | null;
  counts: MadisonSweepSummary['counts'] | null;
  report: MadisonSweepReport | null;
  error: string | null;
}

export interface FeedFilter {
  workspaceId: string;
  /** One account, or several: the Monitor's All view. */
  customerId: CustomerScope;
  /** Null lifts the date bound. */
  since: Date | null;
  campaignId?: string;
  adGroupId?: string;
  severity?: MadisonSeverity;
}

export interface EventFilter extends FeedFilter {
  /** Leaves out what happened from this instant on. */
  until?: Date;
  type?: MadisonEventType;
  /** Keeps the events on one of these campaigns and the account-level ones (no campaign). */
  onCampaigns?: string[];
  /** Keeps the account changes a person made, or the ones the platform made on its own. */
  origin?: ChangeOrigin;
  /** Leaves out the changes whose origin is `automation`. */
  hideAutomation?: boolean;
  /** Leaves out the account changes and everything that happened to a finding one of them opened. */
  withoutChanges?: boolean;
  actor?: string;
  change?: ChangeFilter;
}

/** Narrows account changes by what Google recorded about each one. */
export interface ChangeFilter {
  resourceType?: string;
  operation?: string;
  client?: string;
}

export type ChangeFacet = 'actor' | keyof ChangeFilter;

/** Narrows Madison's stream; `since` null lifts the date bound. */
export interface StreamFilter {
  workspaceId: string;
  customerId: CustomerScope;
  since: Date | null;
  kinds?: MadisonFeedKind[];
  importance?: MadisonFeedImportance;
  campaignId?: string;
  /** Cleared items are left out unless asked for. */
  showCleared?: boolean;
}

export interface FindingFilter extends FeedFilter {
  checkKey?: MadisonCheckKey;
  /** Keeps the findings whose latest review calls them important, and the ones not reviewed yet. */
  important?: boolean;
  /** Lists only the cleared problems instead of leaving them out. */
  showCleared?: boolean;
  /** Leaves out the problems that went back to normal, as the charts do. */
  openOnly?: boolean;
}

/** A campaign and ad group something was recorded against; names are absent where only the ids were stored. */
export interface ScopeRow {
  campaignId: string | null;
  adGroupId: string | null;
  campaignName?: string | null;
  adGroupName?: string | null;
}

export interface CheckStatus {
  key: MadisonCheckKey;
  label: string;
  kind: MadisonSweepKind;
  /** `not-set-up`: what the check needs in Zernio is missing or off, so no run can do it until a person sets it up. `not-available`: Zernio cannot run it on this ad account. `not-used`: the account's settings leave it out. */
  state: 'ok' | 'skipped' | 'not-set-up' | 'not-available' | 'not-used' | 'not-run';
  /** Why the check did not run, in words; null when it ran. */
  reason: string | null;
  lastRunAt: string | null;
  /** Of `not-set-up`: Madison made every alert of the check, so a person turned one off or deleted it in Zernio. */
  gone?: true;
}

/** A source the latest finished run of `kind` could not read; `reason` is in words, for the Checks card. */
export interface SourceFailure {
  kind: MadisonSweepKind;
  source: SourceKey;
  reason: string;
}

export interface LiveCount {
  checkKey: MadisonCheckKey;
  severity: MadisonSeverity;
  state: MadisonFindingState;
  count: number;
}

export interface ProblemsPage {
  items: Problem[];
  total: number;
  /** Problems still happening behind the dates, campaign and ad group, whatever the severity, check, importance or page. */
  live: LiveCount[];
  /** Problems still happening under every filter, the list's own: what the overview charts draw while they follow the list. */
  matching: LiveCount[];
}

export type HistoryTone = 'critical' | 'warn' | 'info' | 'good' | 'muted';

export interface HistoryItem {
  id: string;
  at: string;
  tone: HistoryTone;
  /** What kind of entry this is, in two or three words: `New problem`, `Back to normal`. */
  label: string;
  text: string;
  detail?: string;
}

export interface ChangedField {
  label: string;
  from: string | null;
  to: string | null;
}

/** An edit someone made in the ad account. It has no severity: it is a record, not something Madison judged. */
export interface ChangeItem {
  id: string;
  platform: MadisonPlatform;
  at: string;
  actor: string | null;
  text: string;
  campaign: string | null;
  adGroup: string | null;
  movesSpend: boolean;
  origin: ChangeOrigin;
  operation: string;
  resourceType: string | null;
  client: string | null;
  fields: ChangedField[];
  /** What a change imported from a Google Ads export says beyond its headline; empty for one read from the API. */
  notes: string[];
}

export interface ChangesPage {
  items: ChangeItem[];
  total: number;
  /** What there is to filter by behind the dates, campaign and ad group, most frequent first. */
  options: { actors: string[]; resourceTypes: string[]; clients: string[] };
}

export interface HistoryPage {
  items: HistoryItem[];
  total: number;
}
export interface CampaignNotes {
  staffNote: string | null;
  staffNoteBy: string | null;
  staffNoteAt: string | null;
  madisonNote: string | null;
  madisonNoteAt: string | null;
}

/** Why an alert was raised and what to do about it, read off the review of the finding it names. */
export interface AlertAssessment {
  /** The finding it names was escalated at some point. */
  escalated: boolean;
  verdict: MadisonReviewVerdict | null;
  reason: string | null;
  recommendation: MadisonProposedFix | null;
  /** Madison's longer account of the cause, from a review as new as the alert. */
  explanation: string | null;
  /** The alert's own text past its cause and action, usually the numbers behind it. */
  details: string;
}

/** A review staff asked for on an alert or a signal, as far as it has got; one that came back says so for a while, then leaves no state. */
export interface AlertReview {
  status: 'running' | 'failed' | 'done';
  error: string | null;
  /** When a done review came back. */
  finishedAt: string | null;
}

/** One thing Madison published: an alert, a daily brief, or the weekly review. */
export interface FeedItem {
  id: string;
  platform: MadisonPlatform;
  currency: string;
  kind: MadisonFeedKind;
  importance: MadisonFeedImportance;
  campaignId: string | null;
  campaignName: string | null;
  title: string;
  /** Markdown. */
  body: string;
  actions: MadisonFeedAction[];
  findingIds: string[];
  period: string;
  publishedAt: string;
  sourceJobId: string;
  feedback: MadisonFeedFeedback | null;
  feedbackNote: string | null;
  feedbackBy: string | null;
  feedbackAt: string | null;
  dismissedAt: string | null;
  dismissedBy: string | null;
  /** Set on alerts only. */
  assessment?: AlertAssessment | null;
  /** Set on alerts only. */
  review?: AlertReview | null;
}

/** One entry of the feed: something Madison published, or a report with the write-up Madison made on the same run. */
export type StreamEntry =
  | { type: 'report'; id: string; at: string; kind: 'brief' | 'weekly'; entry: ReportEntry }
  | { type: 'item'; id: string; at: string; kind: MadisonFeedKind; item: FeedItem };

export interface AlertUsefulness {
  useful: number;
  notUseful: number;
  unrated: number;
}

export interface StreamPage {
  items: StreamEntry[];
  total: number;
  /** How staff rated the alerts in the window; only when the stream holds alerts alone. */
  usefulness?: AlertUsefulness;
}

/** One campaign's scorecard as of a report's date. */
export interface ReportCampaignRow {
  campaignId: string;
  campaignName: string | null;
  channelType: string | null;
  /** The final week ending on the scored date. */
  spend: number;
  clicks: number;
  conversions: number;
  cpc: number | null;
  cpa: number | null;
  impressionShare: { share: number; lostToBudget: number; lostToRank: number } | null;
}

export interface ReportCampaigns {
  date: string | null;
  rows: ReportCampaignRow[];
}

/** A madison-agentd job the app asked for, as the Health tab lists it. */
export interface JobSummary {
  id: string;
  platform: MadisonPlatform;
  kind: MadisonAgentJobKind;
  reason: MadisonAgentJobReason;
  candidates: number;
  status: MadisonAgentJobStatus;
  costUsd: number | null;
  requestedAt: string;
  finishedAt: string | null;
  sweepId: string | null;
  /** Why a job that did not come back as a result failed. */
  error: string | null;
}

export interface JobsPage {
  items: JobSummary[];
  total: number;
}

/** How Madison's review of a sweep kind went last time: the hourly triage, or the daily or weekly review. */
export type SweepReviewJob = Pick<JobSummary, 'kind' | 'status' | 'error' | 'finishedAt'>;

/** How much Madison's jobs ran and cost, for the Health tab. */
export interface JobsStatus {
  last24h: { count: number; costUsd: number };
  last30d: { count: number; costUsd: number };
  lastFailed: Pick<JobSummary, 'id' | 'kind' | 'status' | 'requestedAt'> | null;
}

export interface CampaignDetail {
  campaignId: string;
  campaignName: string | null;
  notes: CampaignNotes;
  /** The problems still open on the campaign, most urgent first. */
  signals: Problem[];
  feedItems: FeedItem[];
}

/** What Madison wrote on a report's run: the brief with its watchlist, or the weekly review with its judgements, facts and charts. */
export interface ReportItem extends FeedItem {
  /** Null on items written before reports had a write-up of their own; their title and body are all there is. */
  writeup: MadisonReportWriteup | null;
}

/** The week a report is a snapshot of: the account's totals. */
export interface ReportFigures {
  from: string;
  to: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  cpc: number | null;
  cpa: number | null;
}

/**
 * The Monitoring page's figures: the same six for every platform, summed over the account's campaigns for `from` to `to`, the last seven
 * full days ending the day before the daily run. Nothing here belongs to one platform.
 */
export interface ReportKpis {
  from: string;
  to: string;
  spend: number;
  impressions: number;
  clicks: number;
  cpc: number | null;
  conversions: number;
  cpa: number | null;
}

/** Whether Madison wrote about a report: `waiting` while her review is running. A report no review was asked for, or whose review did not deliver, is not listed. */
export type ReportWriteUp = 'written' | 'waiting';

export interface ReportEntry {
  id: string;
  /** The account the report is of, and the currency of its figures. */
  platform: MadisonPlatform;
  currency: string;
  builtAt: string;
  report: MadisonSweepReport;
  /** Null when no scorecards were built for the report's date. */
  figures: ReportFigures | null;
  /** The last seven full days before the run, for the Monitoring page's figures; null when no scorecards were built for the report's date. */
  kpis: ReportKpis | null;
  /** Null until Madison's review of that run came back. */
  item: ReportItem | null;
  writeUp: ReportWriteUp;
  /** The campaign the Feed is filtered to: the figures and `item` are that campaign's alone. */
  campaign: { id: string; name: string | null } | null;
}

/** Where a keyword audit stands, read off its `keyword-audit` job row: none or refused, running, failed, or answered. */
export type KeywordAuditState = 'not-asked' | 'waiting' | 'failed' | 'reviewed';

export interface KeywordAuditSummary {
  id: string;
  weekEnding: string;
  fromDate: string;
  toDate: string;
  sweepId: string | null;
  totals: MadisonKeywordAuditTotals;
  campaigns: MadisonKeywordAuditCampaign[];
  campaignReviews: MadisonKeywordAuditCampaignReview[];
  summary: string | null;
  lostAmount: number | null;
  reviewedAt: string | null;
  state: KeywordAuditState;
  job: { id: string; status: MadisonAgentJobStatus; requestedAt: string; error: string | null } | null;
  mistakes: number;
  createdAt: string;
}

export interface KeywordAuditsPage {
  items: KeywordAuditSummary[];
}

export interface KeywordAuditItem {
  id: string;
  kind: MadisonAuditItemKind;
  campaignId: string;
  campaignName: string | null;
  adGroupId: string | null;
  adGroupName: string | null;
  text: string;
  matchType: string | null;
  matchSource: string | null;
  criterionId: string | null;
  qualityScore: number | null;
  keywordStatus: string | null;
  termStatus: string | null;
  impressions: number;
  clicks: number;
  spend: number;
  cpc: number | null;
  conversions: number;
  signals: MadisonCheckKey[];
  negated: boolean;
  headlines: string[];
  landingPage: string | null;
  verdict: MadisonAuditVerdict | null;
  verdictSource: MadisonAuditVerdictSource | null;
  reason: string | null;
  lostAmount: number | null;
  action: MadisonAuditAction | null;
  intent: SearchIntent | null;
}

/** What the classifier reads the text as wanting: a product key of the company's `searchIntents`, `competitor` or `off-intent` (none of its products). */
export interface SearchIntent {
  intent: string;
  label: string;
  offIntent: boolean;
  confidence: number;
}

export interface KeywordItemsPage {
  items: KeywordAuditItem[];
  total: number;
}

/** Narrows one audit's items; every field but `auditId` is optional. */
export interface KeywordItemFilter {
  workspaceId: string;
  auditId: string;
  kind?: MadisonAuditItemKind;
  campaignId?: string;
  matchSource?: MadisonMatchSource;
  matchType?: string;
  verdict?: MadisonAuditVerdict | 'unreviewed';
  signal?: MadisonCheckKey;
}

export interface DetectorContext {
  /**
   * Whether Zernio keeps hourly numbers for the ad account: without them it refuses the rules with an hourly window, so those are not
   * missing. Null when that could not be read; absent when no such rule is missing, so nobody asked.
   */
  hourlyWindows?: boolean | null;
  /**
   * Of the checks (`checkOf`) with no rule: those that Madison does not make now, those that it adds by itself soon, and those that it
   * adds when it may change rules.
   */
  noRuleYet?: { notMade: ReadonlySet<string>; comes: ReadonlySet<string>; waits: ReadonlySet<string> };
  now: Date;
  clock: AccountClock;
  config: MadisonConfig;
  /** Campaigns someone on staff changed in the last day: what happens to them is context, not an alert. */
  recentStaffChangedCampaignIds: string[];
  /** Campaigns with a live or just-detected CPC problem: a budget that runs out there is the price of clicks, not demand. */
  pricedOutCampaignIds?: string[];
  /** Campaign id -> ISO instant its conversion goals last changed, within `goalChangeWatchDays`. */
  goalChangedAt?: Record<string, string>;
  /** The weekly sweep's classifier answers on its keywords and search terms; without one a text falls back to the off-brand words. */
  searchIntents?: SearchIntents;
  /** Keys of the live status-flip findings: a change that opened its own finding keeps it when it turns out to be info. */
  liveStatusFlipKeys?: string[];
}

export interface Detector {
  key: MadisonCheckKey;
  kind: MadisonSweepKind;
  /** Sources that must have succeeded this sweep; missing one marks the check skipped. */
  needs: SourceKey[];
  /** False when the check cannot judge at this moment (the account day has not delivered enough yet): it is skipped and resolves nothing. */
  ready?(context: DetectorContext): boolean;
  detect(inputs: Partial<SourceData>, context: DetectorContext): DetectedFinding[];
}
