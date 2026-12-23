/**
 * The smallest value that fits a JSON schema, for the fakes of this folder: a job's result (the input schema of Claude Code's
 * StructuredOutput, the `outputSchema` of a Codex turn, or the schema that a Gemini job prompt shows). Arrays are as short as
 * the schema allows (a triage with no review and no alert passes Madison's checks), a nullable value is null, and a string is a
 * fixed short text.
 */
export const TEXT = 'Written by the fake model.';

const resolveRef = (root, ref) =>
  String(ref)
    .replace(/^#\/?/, '')
    .split('/')
    .filter(Boolean)
    .reduce((node, part) => node?.[part.replaceAll('~1', '/').replaceAll('~0', '~')], root);

export function smallestValue(schema, root = schema, depth = 0) {
  if (!schema || typeof schema !== 'object' || depth > 40) return null;
  if (schema.$ref) return smallestValue(resolveRef(root, schema.$ref), root, depth + 1);
  if ('const' in schema) return schema.const;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  const choices = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(choices) && choices.length > 0) {
    if (choices.some((choice) => choice?.type === 'null')) return null;
    return smallestValue(choices[0], root, depth + 1);
  }
  if (Array.isArray(schema.allOf)) return Object.assign({}, ...schema.allOf.map((part) => smallestValue(part, root, depth + 1)));
  let type = schema.type;
  if (Array.isArray(type)) type = type.includes('null') ? 'null' : type[0];
  switch (type) {
    case 'null':
      return null;
    case 'boolean':
      return false;
    case 'integer':
    case 'number':
      return schema.minimum ?? (typeof schema.exclusiveMinimum === 'number' ? schema.exclusiveMinimum + 1 : 0);
    case 'string': {
      const text = schema.minLength > TEXT.length ? TEXT.padEnd(schema.minLength, '.') : TEXT;
      return typeof schema.maxLength === 'number' ? text.slice(0, schema.maxLength) : text;
    }
    case 'array':
      return Array.from({ length: schema.minItems ?? 0 }, () => smallestValue(schema.items ?? {}, root, depth + 1));
    default: {
      const properties = schema.properties ?? {};
      const names = Array.isArray(schema.required) ? schema.required : Object.keys(properties);
      return Object.fromEntries(names.map((name) => [name, smallestValue(properties[name] ?? {}, root, depth + 1)]));
    }
  }
}
