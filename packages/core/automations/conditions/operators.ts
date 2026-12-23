import { renderValue } from './render-value';

export const CONDITION_OPERATORS = [
  'equals',
  'not_equals',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'exists',
  'not_exists',
  'matches',
  'greater_than',
  'less_than',
  'greater_or_equal',
  'less_or_equal',
  'before',
  'after',
  'has_tag',
  'not_has_tag',
  'is_true',
  'is_false',
] as const;
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

const COMPARISON_SYMBOLS = {
  '>': 'greater_than',
  '>=': 'greater_or_equal',
  '<': 'less_than',
  '<=': 'less_or_equal',
} as const satisfies Record<string, ConditionOperator>;
type ComparisonSymbol = keyof typeof COMPARISON_SYMBOLS;

/** Ad rules store `>`, `>=`, `<`, `<=`; they compare exactly like the named numeric operators. */
export type Operator = ConditionOperator | ComparisonSymbol;

function isComparisonSymbol(op: Operator): op is ComparisonSymbol {
  return op in COMPARISON_SYMBOLS;
}

/**
 * Text operators compare the rendered values case-insensitively; numeric and date
 * operators parse both sides, and a side that does not parse (missing, empty, text)
 * never matches.
 */
export function compareValues({ actual, op, expected }: { actual: unknown; op: Operator; expected: string | number }): boolean {
  const operator = isComparisonSymbol(op) ? COMPARISON_SYMBOLS[op] : op;
  const left = renderValue(actual);
  const right = String(expected);
  const l = left.toLowerCase();
  const r = right.toLowerCase();
  switch (operator) {
    case 'equals':
      return l === r;
    case 'not_equals':
      return l !== r;
    case 'contains':
      return l.includes(r);
    case 'not_contains':
      return !l.includes(r);
    case 'starts_with':
      return l.startsWith(r);
    case 'ends_with':
      return l.endsWith(r);
    case 'exists':
      return actual !== undefined && actual !== null && left !== '';
    case 'not_exists':
      return actual === undefined || actual === null || left === '';
    case 'matches':
      try {
        return new RegExp(right, 'i').test(left);
      } catch {
        return false;
      }
    case 'greater_than':
      return compareParsed({ left, right, parse: parseNumber, test: (a, b) => a > b });
    case 'less_than':
      return compareParsed({ left, right, parse: parseNumber, test: (a, b) => a < b });
    case 'greater_or_equal':
      return compareParsed({ left, right, parse: parseNumber, test: (a, b) => a >= b });
    case 'less_or_equal':
      return compareParsed({ left, right, parse: parseNumber, test: (a, b) => a <= b });
    case 'before':
      return compareParsed({ left, right, parse: parseDate, test: (a, b) => a < b });
    case 'after':
      return compareParsed({ left, right, parse: parseDate, test: (a, b) => a > b });
    case 'has_tag':
      return hasTag(actual, r);
    case 'not_has_tag':
      return !hasTag(actual, r);
    case 'is_true':
      return actual === true || l === 'true';
    case 'is_false':
      return actual === false || l === 'false';
    default:
      return false;
  }
}

function parseNumber(value: string): number {
  return value.trim() === '' ? NaN : Number(value);
}

function parseDate(value: string): number {
  return value.trim() === '' ? NaN : Date.parse(value);
}

function compareParsed({
  left,
  right,
  parse,
  test,
}: {
  left: string;
  right: string;
  parse: (value: string) => number;
  test: (a: number, b: number) => boolean;
}): boolean {
  const a = parse(left);
  const b = parse(right);
  return Number.isFinite(a) && Number.isFinite(b) && test(a, b);
}

function hasTag(actual: unknown, tag: string): boolean {
  return Array.isArray(actual) && actual.some((entry) => String(entry).trim().toLowerCase() === tag.trim());
}
