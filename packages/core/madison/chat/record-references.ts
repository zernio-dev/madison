import { isValidObjectId } from '../../api/database-id';
import { formatDate } from '../format';

/**
 * The records a message can name as `@<kind>/<id>`. madison-agentd reads the same tokens and tells the model what the
 * record is; its tool `read_records` reads the row through the app (agent-actions/records.ts, `packages/core/madison/docs/AGENT-CONTRACT.md`, "Record references"), so a kind added here needs the service's own list and a reader there.
 */
export const RECORD_KINDS = {
  alert: { label: 'Alert', group: 'Alerts' },
  brief: { label: 'Daily brief', group: 'Reports' },
  weekly: { label: 'Weekly review', group: 'Reports' },
  digest: { label: 'Digest', group: 'Digests' },
  report: { label: 'Report', group: 'Reports' },
  signal: { label: 'Signal', group: 'Signals' },
  keyword: { label: 'Keyword', group: 'Keywords' },
  change: { label: 'Change', group: 'Changes' },
} as const;

export type RecordKind = keyof typeof RECORD_KINDS;

export interface RecordRef {
  kind: RecordKind;
  id: string;
}

export const isRecordKind = (kind: string): kind is RecordKind => Object.hasOwn(RECORD_KINDS, kind);

/** What follows the `@` in a message, and the `ref` of the record's catalog entry. */
export function recordRef({ kind, id }: RecordRef): string {
  return `${kind}/${id}`;
}

/** Null for anything that is not a record kind followed by a 24-hex id, a catalog path like `assets/brand/logo.svg` included. */
export function parseRecordRef(ref: string): RecordRef | null {
  const [kind, id, ...deeper] = ref.split('/');
  return deeper.length === 0 && isRecordKind(kind) && isValidObjectId(id) ? { kind, id } : null;
}

/** A report is named after its kind and the day it was built, as its card in the Feed is. */
export function reportReferenceTitle({ kind, builtAt, timeZone }: { kind: 'daily' | 'weekly'; builtAt: string; timeZone: string }): string {
  return `${kind === 'daily' ? 'Daily' : 'Weekly'} report, ${formatDate({ iso: builtAt, timeZone })}`;
}
