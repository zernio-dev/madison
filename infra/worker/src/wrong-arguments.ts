/** The name of an operation or an argument (`listPosts`, `posts_create_post`), by its letters alone: a value with a digit, a space or a sign is none. */
const NAME = /^(?:[a-z][A-Za-z]{0,60}|[a-z]{1,30}(?:_[a-z]{1,30}){1,12})$/;
/** Where a wrong argument is: `body.keywords.0.text`. */
const isPath = (value: string): boolean => value.split('.').every((part) => NAME.test(part) || /^\d{1,3}$/.test(part));

/** `body.keywords[0].text` and `['body', 'keywords', 0]` as `body.keywords.0`; null for what is no path of names. */
function pathOf(value: unknown): string | null {
  const parts: unknown[] = Array.isArray(value) ? value.slice(0, 20) : [value];
  if (!parts.every((part) => typeof part === 'string' || typeof part === 'number')) return null;
  const path = parts
    .join('.')
    .slice(0, 200)
    .replaceAll(/\[(\d{1,3})\]/g, '.$1');
  return isPath(path) ? path : null;
}

const list = (all: (string | null)[]): string => {
  const names = [...new Set(all.filter((one) => one !== null))].slice(0, 10);
  const others = all.filter((one) => one === null).length;
  return [...names, ...(others > 0 ? [`${others} other`] : [])].join(', ') || 'none';
};

function wrongOnes(content: string): string {
  const answer = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1)) as Record<string, unknown> | null;
  const error = (answer?.error ?? {}) as { issues?: unknown; param?: unknown };
  const issues = answer?.issues ?? error.issues;
  const found = (Array.isArray(issues) ? (issues as unknown[]) : []).slice(0, 10).flatMap((issue) => {
    const { path, param, field, keys } = (issue ?? {}) as Record<string, unknown>;
    return [path, param, field, ...(Array.isArray(keys) ? (keys as unknown[]).slice(0, 10) : [])];
  });
  const named = [...found, answer?.param, error.param].filter(
    (one) => one !== undefined && one !== '' && !(Array.isArray(one) && !one.length),
  );
  return list(named.map(pathOf));
}

/**
 * For the log: the operation whose arguments Zernio refused, the names of the wrong ones and of those that the call gave. Null for any other
 * error. Names only, never a value, and nothing of the answer's text: it can repeat a value.
 */
export function wrongArguments(input: unknown, content: string): string | null {
  if (!content.includes('invalid_arguments')) return null;
  const { operation_id, name, arguments: given } = (input ?? {}) as Record<string, unknown>;
  const operation = [operation_id, name].find((one) => typeof one === 'string' && NAME.test(one));
  let wrong = 'not read';
  try {
    wrong = wrongOnes(content);
  } catch {
    // Cut, or no JSON.
  }
  // A long call is kept as a text that is cut: its names are not read.
  const keys = typeof given === 'string' ? 'not read' : list(Object.keys(given ?? {}).map((key) => (NAME.test(key) ? key : null)));
  return `wrong arguments of ${(operation as string | undefined) ?? 'an operation'} (wrong: ${wrong}; given: ${keys})`;
}
