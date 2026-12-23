/** Arrays and objects (contact.tags, contact.fields, a webhook body) render as JSON, never `[object Object]`. */
export function renderValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
