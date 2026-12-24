import type { Severity } from '../types';

/** What is said of a problem that closed by its age (`eventFindingTtlMs`, `infoEventFindingTtlMs`): no check saw it go back to normal. */
export const closedLabel = (severity: Severity): string => (severity === 'info' ? 'Closed after 1 day' : 'Closed after 7 days');
