import type { MadisonAccountChange } from '../db/schema/madison-events';

/** A campaign, keyword or conversion action can be called anything, so names are dropped before reading a change's words. */
const QUOTED_NAMES = /‘[^’]*’|'[^']*'|"[^"]*"|\[[^\]]*\]/g;
const GOAL_WORDS = /\b(goals?|conversions?)\b/i;

type GoalChange = Pick<MadisonAccountChange, 'operation' | 'resourceType' | 'old' | 'new' | 'report'>;

const isEmpty = (side: Record<string, unknown> | undefined) => !side || Object.keys(side).length === 0;

/** A line of a change that an older version imported from an export of Google Ads, that edits conversion goals or actions. */
function mentionsGoals(lines: string[]): boolean {
  return lines.some((line) => GOAL_WORDS.test(line.replace(QUOTED_NAMES, '')));
}

/**
 * Google's change history API records an edit of a campaign's conversion goals as an update of the campaign that names no field
 * and carries no values; the export says it in words.
 * A stored change keeps no `changedFields`, so only a change read this sweep passes them.
 */
export function touchesGoals({ change, changedFields = [] }: { change: GoalChange; changedFields?: string[] }): boolean {
  if (change.report) return mentionsGoals(change.report.lines);
  return (
    change.resourceType === 'CAMPAIGN' &&
    change.operation === 'UPDATE' &&
    changedFields.length === 0 &&
    isEmpty(change.old) &&
    isEmpty(change.new)
  );
}

/** Each campaign's latest goal change among `changes`, as an ISO instant. An account-wide goal change names no campaign and is left out. */
export function findGoalChangedCampaigns(
  changes: Array<{ campaignId: string | null; at: Date; change: GoalChange | undefined; changedFields?: string[] }>,
): Record<string, string> {
  const latest: Record<string, string> = {};
  for (const { campaignId, at, change, changedFields } of changes) {
    if (!campaignId || !change || !touchesGoals({ change, changedFields })) continue;
    const iso = at.toISOString();
    if (!latest[campaignId] || iso > latest[campaignId]) latest[campaignId] = iso;
  }
  return latest;
}
