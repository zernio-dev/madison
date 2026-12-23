import { madisonAccounts, madisonConfig, madisonAccountsOf, madisonTimeZoneOf, type MadisonConfig, type MadisonPlatform } from '../config';
import { accountClock, accountInstant, shiftDate } from '../schedule';
import type { MadisonListQuery } from '../schemas';
import type { FeedFilter, FeedItem, FeedItemRow, FeedSweep, FindingReview, FindingRow, Problem, ReviewRow, SweepRow } from '../types';
import { describeFinding } from './describe-finding';
import { checkErrorText } from '../stored-errors';
import { verdictStands } from '../repositories/reviews.repository';

const iso = (date: Date | null) => (date ? date.toISOString() : null);

/** The account a stored row belongs to; a row of no account Madison watches reads as Google's. */
export function accountOfRow(customerId: string | undefined): MadisonConfig {
  return madisonAccounts().find((account) => account.customerId === customerId) ?? madisonConfig();
}

/** What a list row says about its account: which platform, and the currency its money is in. */
export function accountTag(customerId: string | undefined): { platform: MadisonPlatform; currency: string } {
  const { platform, currency } = accountOfRow(customerId);
  return { platform, currency };
}

/**
 * A window is whole days ending today, so 1 day is today since midnight, not the last 24 hours. The days are those of `timeZone`, the
 * clock of the person who looks, as the lists say each time in it; without one, the account's (Google's when every account is read).
 * `platform` narrows to that platform's account.
 */
export function toFeedFilter({
  workspaceId,
  days,
  campaignId,
  adGroupId,
  platform,
  timeZone: viewerZone,
  now,
}: Pick<MadisonListQuery, 'days' | 'campaignId' | 'adGroupId' | 'platform' | 'timeZone'> & { workspaceId: string; now: Date }): FeedFilter {
  const accounts = madisonAccountsOf(platform);
  const timeZone = viewerZone ?? madisonTimeZoneOf(platform);
  const today = accountClock({ now, timeZone }).date;
  const since = days === 'all' ? null : accountInstant({ dateTime: `${shiftDate(today, 1 - days)} 00:00:00`, timeZone });
  const ids = accounts.map((account) => account.customerId);
  return { workspaceId, customerId: ids.length === 1 ? ids[0] : ids, since, campaignId, adGroupId };
}

/**
 * The start of the window for the reports, `since` or earlier. A report is named after the ad account's day, which can be another one than
 * the viewer's day on which it came. "Today" has both: the reports that came today, and the ones that are named after today.
 */
export function reportsSince({
  since,
  days,
  platform,
  timeZone: viewerZone,
  now,
}: Pick<MadisonListQuery, 'days' | 'platform' | 'timeZone'> & { since: Date | null; now: Date }): Date | null {
  if (since === null || days === 'all') return null;
  const timeZone = madisonTimeZoneOf(platform);
  const today = accountClock({ now, timeZone: viewerZone ?? timeZone }).date;
  const named = accountInstant({ dateTime: `${shiftDate(today, 1 - days)} 00:00:00`, timeZone });
  return named < since ? named : since;
}

/** The ids a filter's account scope names. */
export const customerIdsOf = (scope: FeedFilter['customerId']): string[] => (typeof scope === 'string' ? [scope] : [...scope]);

function toFindingReview({ row, finding, now }: { row: ReviewRow; finding: FindingRow; now: Date }): FindingReview {
  return {
    id: row.id,
    important: row.important,
    verdict: row.verdict,
    confidence: row.confidence,
    cause: row.cause,
    explanation: row.explanation,
    proposedFix: row.proposedFix,
    reviewedAt: row.createdAt.toISOString(),
    stands: verdictStands({ review: row, finding, now }),
  };
}

export function toProblem({ row, review = null, now = new Date() }: { row: FindingRow; review?: ReviewRow | null; now?: Date }): Problem {
  const { platform, currency } = accountTag(row.customerId);
  const finding = {
    id: row.id,
    key: row.key,
    checkKey: row.checkKey,
    lifecycle: row.lifecycle,
    title: row.title,
    scope: row.scope,
    severity: row.severity,
    state: row.state,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    occurrences: row.occurrences,
    snoozedUntil: iso(row.snoozedUntil),
    resolvedAt: iso(row.resolvedAt),
    ackedBy: row.ackedBy,
    evidence: row.evidence,
    baseline: row.baseline,
  };
  return {
    ...finding,
    ...describeFinding({ finding, currency }),
    platform,
    currency,
    review: review ? toFindingReview({ row: review, finding: row, now }) : null,
  };
}

export function toFeedSweep(row: SweepRow): FeedSweep {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    trigger: row.trigger,
    startedAt: row.startedAt.toISOString(),
    finishedAt: iso(row.finishedAt),
    counts: row.summary?.counts ?? null,
    report: row.report,
    error: row.error === null ? null : checkErrorText(row.error),
    platform: accountTag(row.customerId).platform,
  };
}

export function toFeedItem({ row, campaignNames }: { row: FeedItemRow; campaignNames: Map<string, string> }): FeedItem {
  return {
    id: row.id,
    kind: row.kind,
    importance: row.importance,
    campaignId: row.campaignId,
    campaignName: row.campaignId ? (campaignNames.get(row.campaignId) ?? null) : null,
    title: row.title,
    body: row.body,
    actions: row.actions,
    findingIds: row.findingIds,
    period: row.period,
    publishedAt: row.publishedAt.toISOString(),
    sourceJobId: row.sourceJobId,
    feedback: row.feedback,
    feedbackNote: row.feedbackNote,
    feedbackBy: row.feedbackBy,
    feedbackAt: iso(row.feedbackAt),
    dismissedAt: iso(row.dismissedAt),
    dismissedBy: row.dismissedBy,
    ...accountTag(row.customerId),
  };
}
