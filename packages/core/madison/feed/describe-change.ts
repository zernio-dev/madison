import { humanizeEnum, humanizeFieldPath } from '../format';
import type { AccountChange, ChangedField } from '../types';

const CHANGE_VERBS: Record<string, string> = { CREATE: 'created', UPDATE: 'changed', REMOVE: 'removed' };

/** `ana@example.com changed a campaign budget`. */
export function changeHeadline({
  actor,
  operation,
  resourceType,
}: {
  actor: string | null;
  operation: string | null;
  resourceType: string | null;
}): string {
  const noun = humanizeEnum(resourceType ?? 'object');
  return `${actor ?? 'Someone'} ${CHANGE_VERBS[operation ?? ''] ?? 'changed'} ${/^[aeiou]/.test(noun) ? 'an' : 'a'} ${noun}`;
}

/** `Ana Example: Ad status updated, Spring // Image // 1`, in the words of Meta's activity log. */
export function activityHeadline({ actor, label, objectName }: { actor: string | null; label: string; objectName: string | null }): string {
  return `${actor ?? 'Someone'}: ${label}${objectName ? `, ${objectName}` : ''}`;
}

const isNested = (value: unknown): value is object => typeof value === 'object' && value !== null;

function flatten(value: object, prefix = ''): Map<string, unknown> {
  const leaves = new Map<string, unknown>();
  const entries = Array.isArray(value) ? value.map((item, index) => [String(index + 1), item] as const) : Object.entries(value);
  for (const [key, child] of entries) {
    const path = `${prefix}${key}`;
    if (!isNested(child)) leaves.set(path, child);
    else for (const [nested, leaf] of flatten(child, `${path}.`)) leaves.set(nested, leaf);
  }
  return leaves;
}

/** Micros are divided out without a currency: Google also keeps fractions and percentages in micros. */
function display({ path, value }: { path: string; value: unknown }): string | null {
  if (value === undefined || value === null) return null;
  if (path.endsWith('Micros') && Number.isFinite(Number(value))) return String(Number(value) / 1_000_000);
  return String(value);
}

export function describeChange(change: Pick<AccountChange, 'old' | 'new'>): ChangedField[] {
  const before = flatten(change.old ?? {});
  const after = flatten(change.new ?? {});
  const rows: ChangedField[] = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const from = display({ path, value: before.get(path) });
    const to = display({ path, value: after.get(path) });
    if (from !== to) rows.push({ label: humanizeFieldPath(path), from, to });
  }
  return rows;
}
