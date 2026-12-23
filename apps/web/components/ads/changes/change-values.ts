import type { AdChangeDetail, AdChangeDiffEntry } from '@/components/ads/changes/types';

type ChangeValueView =
  | { kind: 'text'; text: string }
  | { kind: 'lines'; lines: { label: string; text: string }[] }
  | { kind: 'json'; json: string };

type Primitive = string | number | boolean | null;

const isPrimitive = (value: unknown): value is Primitive =>
  value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** "budgetType" and "special_ad_categories" read "Budget type" and "Special ad categories". */
export function humanizeKey(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A diff field is a dotted path of body keys: "budget.amount" reads "Budget, amount". */
export function humanizePath(field: string): string {
  const [first, ...rest] = field.split('.').map(humanizeKey);
  return [first, ...rest.map((segment) => segment.toLowerCase())].join(', ');
}

type ValueAtPath = { found: boolean; value: unknown };

/** The value a dotted diff field points at inside the current values of the object. */
export function valueAtPath({ values, field }: { values: Record<string, unknown>; field: string }): ValueAtPath {
  let current: unknown = values;
  for (const segment of field.split('.')) {
    if (!isRecord(current) || !Object.hasOwn(current, segment)) return { found: false, value: undefined };
    current = current[segment];
  }
  return { found: true, value: current };
}

// Country and currency codes (ES, USD) are upper case too and must stay as written.
const isEnumLike = (text: string) => /^[A-Z0-9]+(_[A-Z0-9]+)*$/.test(text) && /[A-Z]/.test(text) && (text.length > 3 || text.includes('_'));

function primitiveText(value: Primitive): string {
  if (value === null || value === '') return 'None';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  return isEnumLike(value) ? humanizeKey(value) : value;
}

function simpleText(value: unknown): string | null {
  if (isPrimitive(value)) return primitiveText(value);
  if (!Array.isArray(value) || !value.every(isPrimitive)) return null;
  return value.length === 0 ? 'None' : value.map(primitiveText).join(', ');
}

function budgetText(value: Record<string, unknown>): string | null {
  const { amount, type, ...rest } = value;
  if (typeof amount !== 'number' || typeof type !== 'string' || Object.keys(rest).length > 0) return null;
  return `${amount} ${humanizeKey(type).toLowerCase()}`;
}

function linesOf(value: Record<string, unknown>): { label: string; text: string }[] | null {
  const lines: { label: string; text: string }[] = [];
  for (const [key, entry] of Object.entries(value)) {
    const text = simpleText(entry);
    if (text !== null) {
      lines.push({ label: humanizeKey(key), text });
      continue;
    }
    if (!isRecord(entry)) return null;
    for (const [innerKey, innerEntry] of Object.entries(entry)) {
      const innerText = simpleText(innerEntry);
      if (innerText === null) return null;
      lines.push({ label: `${humanizeKey(key)}, ${humanizeKey(innerKey).toLowerCase()}`, text: innerText });
    }
  }
  return lines;
}

/** How one side of a diff reads: a line of text, labelled lines for an object up to two levels deep, else formatted JSON. */
export function describeChangeValue(value: unknown): ChangeValueView {
  const text = simpleText(value);
  if (text !== null) return { kind: 'text', text };
  if (isRecord(value)) {
    const budget = budgetText(value);
    if (budget) return { kind: 'text', text: budget };
    const lines = linesOf(value);
    if (lines && lines.length > 0) return { kind: 'lines', lines };
  }
  return { kind: 'json', json: JSON.stringify(value, null, 2) };
}

/** A value the edit form shows as one control: a line of text, a number or a switch. */
export const isPlainValue = (value: unknown): value is string | number | boolean =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

function setAtPath({ target, field, value }: { target: Record<string, unknown>; field: string; value: unknown }): void {
  const segments = field.split('.');
  let current = target;
  for (const segment of segments.slice(0, -1)) {
    const next = current[segment];
    if (!isRecord(next)) current[segment] = {};
    current = current[segment] as Record<string, unknown>;
  }
  current[segments[segments.length - 1]] = value;
}

/**
 * The body an edit sends: the stored body of the change with the edited values in place, by dotted path.
 * PATCH replaces the stored body with what is sent, and the diff leaves out the keys that steer the write
 * and the leaves equal to the live value, so the body is never rebuilt from the diff.
 */
export function bodyWithEdits({ body, edits }: { body: Record<string, unknown>; edits: Record<string, unknown> }): Record<string, unknown> {
  const edited = structuredClone(body);
  for (const [field, value] of Object.entries(edits)) setAtPath({ target: edited, field, value });
  return edited;
}

/**
 * The diff entries a person can edit: the ones under a key of the stored body. A path or query value of a
 * staged request is not one, nor a Google bid field the diff shows a strategy switch removing.
 */
export function editableDiff({ diff, detail }: { diff: AdChangeDiffEntry[]; detail: Pick<AdChangeDetail, 'body' | 'request'> }): AdChangeDiffEntry[] {
  const outsideBody = new Set(Object.keys({ ...detail.request?.query, ...detail.request?.params }));
  return diff.filter(({ field }) => {
    const key = field.split('.')[0];
    return !outsideBody.has(key) && Object.hasOwn(detail.body, key);
  });
}
