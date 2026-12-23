import { isCredentialName, redactUrlSecrets } from '@madison/errors/redact';

const MASKED_FIELD = '[redacted]';
const MAX_DEPTH = 10;
// Objects that point at each other expand into every path between them.
const MAX_OBJECTS = 10_000;
// What HTTP clients hang on their errors: whole requests and responses, auth headers and form bodies included.
const HTTP_CLIENT_FIELDS = new Set(['config', 'request', 'response', 'toJSON']);

function isFlag(value: unknown): boolean {
  return value === null || value === undefined || typeof value === 'boolean';
}

function ownFields(error: Error): Array<[string, unknown]> {
  // TODO: read error.cause directly once the Workers' tsconfigs are on lib ES2022.
  const { cause: causedBy } = error as { cause?: unknown };
  const cause: Array<[string, unknown]> = causedBy === undefined ? [] : [['cause', causedBy]];
  return [
    ['name', error.name],
    ['message', error.message],
    ...Object.entries(error).filter(([key]) => !HTTP_CLIENT_FIELDS.has(key)),
    ...cause,
  ];
}

function readFields(value: object): unknown {
  if (value instanceof Error) return Object.fromEntries(ownFields(value));
  return 'toJSON' in value && typeof value.toJSON === 'function' ? value.toJSON() : value;
}

interface Walk {
  ancestors: object[];
  visited: { count: number };
}

function redactFields(fields: object, walk: Walk): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      redactUrlSecrets(key),
      isCredentialName(key) && !isFlag(value) ? MASKED_FIELD : redactValue(value, walk),
    ]),
  );
}

// A header or param given as a pair; a list of two field names is not one.
function isCredentialPair(items: unknown[]): boolean {
  const [name, value] = items;
  return items.length === 2 && typeof name === 'string' && typeof value === 'string' && isCredentialName(name) && /\d/.test(value);
}

function redactValue(value: unknown, { ancestors, visited }: Walk): unknown {
  if (typeof value === 'string') return redactUrlSecrets(value);
  if (!value || typeof value !== 'object') return value;
  if (ancestors.includes(value)) return '[circular]';
  if (ancestors.length > MAX_DEPTH) return '[too deep]';
  visited.count += 1;
  if (visited.count > MAX_OBJECTS) return '[too large]';
  const walk = { ancestors: [...ancestors, value], visited };
  if (Array.isArray(value)) return isCredentialPair(value) ? [value[0], MASKED_FIELD] : value.map((item) => redactValue(item, walk));
  try {
    const fields = readFields(value);
    return fields && typeof fields === 'object' && !Array.isArray(fields) ? redactFields(fields, walk) : redactValue(fields, walk);
  } catch {
    return '[unreadable]';
  }
}

/** The JSON shape of a log line's context with every credential masked: by field name, and inside strings. Errors keep their message and own fields. */
export function redactLogFields(value: unknown): unknown {
  return redactValue(value, { ancestors: [], visited: { count: 0 } });
}
