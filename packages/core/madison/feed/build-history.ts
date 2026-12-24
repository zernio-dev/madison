import { closedLabel } from './closed-label';
import { formatDateTime } from '../format';
import { whoIs } from '../owner-identity';
import type { EventRow, HistoryItem, Problem } from '../types';
import { checkErrorText } from '../stored-errors';

const SEVERITY_WORDS = { info: 'info', warn: 'warning', critical: 'critical' } as const;

type Line = Omit<HistoryItem, 'id' | 'at'>;

function findingLine({ event, headline, timeZone }: { event: EventRow; headline: string; timeZone: string }): Line | null {
  switch (event.type) {
    case 'opened':
      return { tone: event.severity, label: 'New problem', text: headline };
    case 'escalated': {
      const from = event.details?.fromSeverity;
      return {
        tone: event.severity,
        label: 'Got worse',
        text: headline,
        ...(from ? { detail: `From ${SEVERITY_WORDS[from]} to ${SEVERITY_WORDS[event.severity]}` } : {}),
      };
    }
    case 'resolved':
      return { tone: 'good', label: event.details?.reason === 'expired' ? closedLabel(event.severity) : 'Back to normal', text: headline };
    case 'acked':
      return { tone: 'muted', label: 'Cleared', text: headline, detail: `By ${whoIs(event.actor)}` };
    case 'snoozed':
      return {
        tone: 'muted',
        label: 'Snoozed',
        text: headline,
        detail: `By ${whoIs(event.actor)}${event.details?.until ? `, until ${formatDateTime({ iso: event.details.until, timeZone })}` : ''}`,
      };
    case 'unsnoozed':
      return { tone: 'warn', label: 'Snooze ended', text: headline, detail: 'It is still happening' };
    default:
      return null;
  }
}

function runLine({ kind, status, error }: NonNullable<NonNullable<EventRow['details']>['run']>): Line {
  if (status === 'parked')
    return { tone: 'warn', label: 'Check skipped', text: `The ${kind} check could not read any data, so nothing was checked` };
  return { tone: 'critical', label: 'Check failed', text: `The ${kind} check failed`, ...(error ? { detail: checkErrorText(error) } : {}) };
}

export function buildHistory({ problems, events, timeZone }: { problems: Problem[]; events: EventRow[]; timeZone: string }): HistoryItem[] {
  const headlines = new Map(problems.map((problem) => [problem.id, problem.headline]));
  return events.flatMap((event) => {
    const run = event.details?.run;
    const headline = headlines.get(event.findingId ?? '');
    const line = run ? runLine(run) : headline ? findingLine({ event, headline, timeZone }) : null;
    return line ? [{ id: event.id, at: event.at.toISOString(), ...line }] : [];
  });
}
