import type { FeedItem, Problem, StreamEntry } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';

import { problemWords } from './problem-words';

interface RowBase {
  id: string;
  platform: MadisonPlatform;
  /** The campaign, or what the action is on. */
  subject: string | null;
  /** What to do; without a fix, what is wrong. */
  title: string;
  /** One line with the reason and its numbers. */
  why: string;
  /** Since when. */
  at: string;
}

export type FocusRow = RowBase & ({ type: 'signal'; problem: Problem; hasFix: boolean } | { type: 'report'; item: FeedItem });

const SEVERITY_RANK: Record<Problem['severity'], number> = { critical: 0, warn: 1, info: 2 };

const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** `Bike bags paid €4.65 a click` under the name Bike bags says it once: `Paid €4.65 a click`. */
export function withoutSubject(headline: string, subject: string | null): string {
  if (!subject || !headline.startsWith(subject)) return headline;
  const rest = headline.slice(subject.length);
  return /^(: | )\S/.test(rest) ? upperFirst(rest.replace(/^:?\s+/, '')) : headline;
}

/** Madison looked and found nothing to fix, and that still counts: the check fired, but it is what she expected, or noise. */
export const isRuledOut = ({ review }: Problem) => review !== null && review.stands && review.verdict !== 'real';

function signalRow(problem: Problem): FocusRow {
  const subject = problem.scope.campaignName ?? null;
  const fix = problem.review?.proposedFix ?? null;
  const words = problemWords(problem);
  const headline = withoutSubject(words.headline, subject);
  return {
    type: 'signal',
    id: problem.id,
    platform: problem.platform,
    subject,
    title: fix ? fix.action : headline,
    why: fix ? headline : words.why,
    at: problem.firstSeenAt,
    problem,
    hasFix: fix !== null,
  };
}

/** The newest daily report of each ad platform that has Madison's write-up; none when a person cleared that one. */
function latestReports(entries: StreamEntry[]): FeedItem[] {
  const items = new Map<MadisonPlatform, FeedItem>();
  const daily = entries.flatMap((entry) => (entry.type === 'report' && entry.entry.report.kind === 'daily' ? [entry.entry] : []));
  for (const { platform, item } of daily.toSorted((a, b) => b.builtAt.localeCompare(a.builtAt))) {
    if (item && !items.has(platform)) items.set(platform, item);
  }
  return [...items.values()].filter((item) => item.dismissedAt === null);
}

/** Every open problem of one severity, one with a fix ready first: as many as the ring counts, also those that need no action. */
export const severityRows = ({ problems, severity }: { problems: Problem[]; severity: Problem['severity'] }): FocusRow[] =>
  problems
    .filter((problem) => problem.severity === severity)
    .map(signalRow)
    .sort((a, b) => Number(b.type === 'signal' && b.hasFix) - Number(a.type === 'signal' && a.hasFix));

const names = (target: string, name: string | null | undefined) => Boolean(name) && (target === name || target.startsWith(`${name} (`));

/**
 * What a person should do first: each open problem that needs a fix, the most serious first and one with a fix ready before one
 * without, then what the last daily report proposes that no problem above already covers.
 */
export function focusRows({ problems, reports }: { problems: Problem[]; reports: StreamEntry[] }): FocusRow[] {
  const signals = problems
    .filter((problem) => problem.state === 'open' && (!isRuledOut(problem) || problem.review?.important))
    .filter((problem) => problem.severity !== 'info' || problem.review?.proposedFix)
    .map(signalRow)
    .filter((row) => row.type === 'signal')
    .sort((a, b) => SEVERITY_RANK[a.problem.severity] - SEVERITY_RANK[b.problem.severity] || Number(b.hasFix) - Number(a.hasFix));
  const covered = (item: FeedItem, target: string) =>
    signals.some(
      ({ platform, subject, problem }) =>
        platform === item.platform && (names(target, subject) || names(target, problem.review?.proposedFix?.target)),
    );
  const proposals = latestReports(reports).flatMap((item) =>
    item.actions
      .map((action, index): FocusRow => ({
        type: 'report',
        // Two actions of a report can have the same label.
        id: `${item.id}:${index}`,
        platform: item.platform,
        subject: action.target,
        title: action.action,
        why: action.rationale,
        at: item.publishedAt,
        item,
      }))
      .filter(({ subject }) => !covered(item, subject ?? '')),
  );
  return [...signals, ...proposals];
}

/** `5h`, `3d`: how long ago, for the end of a row. */
export function age({ iso, now }: { iso: string; now: string }): string {
  const minutes = Math.max(0, Math.round((new Date(now).getTime() - new Date(iso).getTime()) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}
