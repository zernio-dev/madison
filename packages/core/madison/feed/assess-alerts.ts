import { listEscalatedFindingIds } from '../repositories/events.repository';
import { listLatestReviews } from '../repositories/reviews.repository';
import type { AlertAssessment, FeedItemRow, MadisonDb, CustomerScope } from '../types';

type ReviewRow = NonNullable<ReturnType<Awaited<ReturnType<typeof listLatestReviews>>['get']>>;

/** Madison labels the paragraphs her cause and her action sit in; the assessment shows those on their own, so the details leave them out. */
const LABELLED = /^\*\*(Cause|Why|Do|Reason|Recommendation)\b[^*]*:\*\*\s*/i;
const CAUSE_LABEL = /^\*\*(Cause|Why)\b[^*]*:\*\*\s*/i;

const paragraphsOf = (body: string) =>
  body
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
const firstSentence = (text: string) => text.split(/(?<=[.!?])\s/)[0]?.trim() ?? '';

/** A review written for this alert or after it; an older one describes numbers the alert has moved on from. */
const isCurrent = ({ review, alert }: { review: ReviewRow | null; alert: FeedItemRow }) =>
  review !== null && (review.jobId === alert.sourceJobId || review.createdAt >= alert.publishedAt);

function causeOf({ alert, review }: { alert: FeedItemRow; review: ReviewRow | null }): { cause: string | null; fromOpening: boolean } {
  if (review) return { cause: review.cause, fromOpening: false };
  const labelled = paragraphsOf(alert.body).find((paragraph) => CAUSE_LABEL.test(paragraph));
  if (labelled) return { cause: labelled.replace(CAUSE_LABEL, ''), fromOpening: false };
  return { cause: firstSentence(alert.body) || null, fromOpening: true };
}

/** The alert's paragraphs past its cause and action: the numbers, and the opening once it is not the cause itself. */
function detailsOf({ body, cause, fromOpening }: { body: string; cause: string | null; fromOpening: boolean }): string {
  const [first = '', ...others] = paragraphsOf(body).filter((paragraph) => !LABELLED.test(paragraph));
  const opening = fromOpening && cause && first.startsWith(cause) ? first.slice(cause.length).trim() : first;
  return [opening, ...others].filter(Boolean).join('\n\n');
}

function assessmentOf({
  alert,
  reviews,
  escalated,
}: {
  alert: FeedItemRow;
  reviews: Awaited<ReturnType<typeof listLatestReviews>>;
  escalated: Set<string>;
}): AlertAssessment {
  const latest = alert.findingIds.map((findingId) => reviews.get(findingId)).find((found) => found !== undefined) ?? null;
  const review = isCurrent({ review: latest, alert }) ? latest : null;
  const action = alert.actions[0] ?? null;
  const { cause, fromOpening } = causeOf({ alert, review });
  return {
    escalated: alert.findingIds.some((findingId) => escalated.has(findingId)),
    verdict: latest?.verdict ?? null,
    reason: cause,
    recommendation: review?.proposedFix ?? (action ? { action: action.action, target: action.target, rationale: action.rationale } : null),
    explanation: review?.explanation ?? null,
    details: detailsOf({ body: alert.body, cause, fromOpening }),
  };
}

/** Each alert's cause, recommendation and the rest: from its finding's review when that is current, else from what the alert says. */
export async function assessAlerts(
  db: MadisonDb,
  { workspaceId, customerId, alerts }: { workspaceId: string; customerId: CustomerScope; alerts: FeedItemRow[] },
): Promise<Map<string, AlertAssessment>> {
  const findingIds = [...new Set(alerts.flatMap((alert) => alert.findingIds))];
  const [reviews, escalated] = await Promise.all([
    listLatestReviews(db, { workspaceId, findingIds }),
    listEscalatedFindingIds(db, { workspaceId, customerId, findingIds }),
  ]);
  return new Map(alerts.map((alert) => [alert.id, assessmentOf({ alert, reviews, escalated })]));
}
