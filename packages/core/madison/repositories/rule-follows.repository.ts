import { and, eq, inArray, sql } from 'drizzle-orm';
import { madisonEvents } from '../../db/schema/madison-events';
import { madisonFindings } from '../../db/schema/madison-findings';
import { madisonRuleFollows } from '../../db/schema/madison-rule-follows';
import { USER_RULE_CHECK } from '../detectors/detect-user-rules';
import type { MadisonDb } from '../types';

const t = madisonRuleFollows;

/** The reason on the `resolved` event of a finding that closes because a person switched its rule off. */
export const UNFOLLOWED_REASON = 'Madison stops following this rule';

export interface RuleFollow {
  customerId: string;
  ruleId: string;
  follows: boolean;
  /** When a person last turned the switch. */
  changedAt: Date;
}

/** Every switch a person turned on the workspace, or on one ad account. A rule with no row is followed. */
export async function listRuleFollows(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId?: string },
): Promise<RuleFollow[]> {
  return db
    .select({ customerId: t.customerId, ruleId: t.ruleId, follows: t.follows, changedAt: t.updatedAt })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), customerId === undefined ? undefined : eq(t.customerId, customerId)));
}

/** A finding is live until it resolves: a cleared (`acked`) one too. */
const LIVE_STATES = ['open', 'acked', 'snoozed'] as const;

/**
 * Turns Madison's switch for one rule of a person, from a click on the Rules page. Switched off, the rule's live findings close at once,
 * in the same transaction, with `UNFOLLOWED_REASON`. Switched on again, nothing reopens: the next sweep opens a new finding for an alert
 * that is still open (the sweep does not revive a finding that closed before the switch, `followedAgain`). Returns the closed ids.
 */
export async function setRuleFollow(
  db: MadisonDb,
  {
    workspaceId,
    customerId,
    ruleId,
    follows,
    actor,
    now,
  }: { workspaceId: string; customerId: string; ruleId: string; follows: boolean; actor: string; now: Date },
): Promise<string[]> {
  return db.transaction(async (tx) => {
    await tx
      .insert(t)
      .values({ workspaceId, customerId, ruleId, follows, changedBy: actor, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: [t.workspaceId, t.customerId, t.ruleId], set: { follows, changedBy: actor, updatedAt: now } });
    if (follows) return [];
    const closed = await tx
      .update(madisonFindings)
      .set({ state: 'resolved', resolvedAt: now, snoozedUntil: null, updatedAt: now })
      .where(
        and(
          eq(madisonFindings.workspaceId, workspaceId),
          eq(madisonFindings.customerId, customerId),
          eq(madisonFindings.checkKey, USER_RULE_CHECK),
          sql`${madisonFindings.evidence}->>'ruleId' = ${ruleId}`,
          inArray(madisonFindings.state, [...LIVE_STATES]),
        ),
      )
      .returning({ id: madisonFindings.id, severity: madisonFindings.severity, scope: madisonFindings.scope });
    if (closed.length > 0)
      await tx.insert(madisonEvents).values(
        closed.map((row) => ({
          workspaceId,
          customerId,
          findingId: row.id,
          type: 'resolved' as const,
          at: now,
          actor,
          severity: row.severity,
          campaignId: row.scope.campaignId ?? null,
          adGroupId: row.scope.adGroupId ?? null,
          details: { reason: UNFOLLOWED_REASON },
          sweepId: null,
        })),
      );
    return closed.map(({ id }) => id);
  });
}

/**
 * Whether a finding of a person's rule closed before a person last turned the rule's switch: a sweep then does not revive it, so
 * switching a rule on again starts a fresh finding.
 */
export function followedAgain({
  finding,
  follows,
}: {
  finding: { checkKey: string; evidence: unknown; resolvedAt: Date };
  follows: readonly RuleFollow[];
}): boolean {
  if (finding.checkKey !== USER_RULE_CHECK) return false;
  const ruleId = (finding.evidence as { ruleId?: unknown } | null)?.ruleId;
  const follow = follows.find((one) => one.ruleId === ruleId);
  return follow !== undefined && follow.changedAt.getTime() >= finding.resolvedAt.getTime();
}
