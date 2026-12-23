import type { FormViewErrors, FormViewField } from "@/components/ui/form-view-types";
import { WEB_URL_ERROR, normalizeWebUrl } from "@/libs/utils/website-url";

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function isMissing<V>(field: FormViewField<V>, values: V): boolean {
  return !!field.required && !!field.name && isEmpty(values[field.name]);
}

function fieldError<V>(field: FormViewField<V>, values: V): string | null | undefined {
  if (isMissing(field, values)) return `${field.label ?? "This field"} is required`;
  if (field.type === "fact") return null;
  if (field.type === "custom") return field.validate?.(values);
  const value = values[field.name];
  // A web address is typed without its scheme ("zernio.com"): blur and submit add https://, so only a value that can't be one is wrong.
  if (field.type === "url" && typeof value === "string" && value.trim() && !normalizeWebUrl(value)) return WEB_URL_ERROR;
  // Each field's `validate` takes its own value type; `name` guarantees the value has that type.
  const validate = field.validate as ((value: unknown, values: V) => string | null | undefined) | undefined;
  return validate?.(value, values);
}

export function visibleFields<V>(fields: Array<FormViewField<V> | false | null | undefined>, values: V): FormViewField<V>[] {
  return fields.filter((field): field is FormViewField<V> => !!field && !field.hidden?.(values));
}

export function fieldKey<V>(field: FormViewField<V>, index: number): string {
  return field.name ?? `custom-${index}`;
}

export function missingRequiredKeys<V>(fields: FormViewField<V>[], values: V): Set<string> {
  return new Set(fields.flatMap((field, index) => (isMissing(field, values) ? [fieldKey(field, index)] : [])));
}

export function validateFormView<V>({ fields, values, validate }: {
  fields: FormViewField<V>[];
  values: V;
  validate?: (values: V) => FormViewErrors<V>;
}): Record<string, string> {
  const errors: Record<string, string> = {};
  fields.forEach((field, index) => {
    const message = fieldError(field, values);
    if (message) errors[fieldKey(field, index)] = message;
  });
  return { ...errors, ...cleanErrors(validate?.(values) ?? {}) };
}

export function cleanErrors<V>(errors: FormViewErrors<V>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [name, message] of Object.entries(errors)) {
    if (typeof message === "string" && message) clean[name] = message;
  }
  return clean;
}

/** The values with every visible `url` field's address made whole ("zernio.com" → "https://zernio.com"), as submit sends them. */
export function normalizeUrlFields<V>(fields: FormViewField<V>[], values: V): V {
  let next = values;
  for (const field of fields) {
    if (field.type !== "url") continue;
    const value = values[field.name];
    if (typeof value !== "string") continue;
    const normalized = normalizeWebUrl(value);
    if (normalized && normalized !== value) next = { ...next, [field.name]: normalized };
  }
  return next;
}
