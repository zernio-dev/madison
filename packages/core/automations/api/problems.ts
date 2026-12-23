import type { z } from 'zod';

/** One thing wrong with an automation, at a JSON path such as `steps[0].by`, so the builder and an AI can fix that field. */
export interface AutomationProblem {
  path: string;
  code: 'invalid_value' | 'not_supported';
  message: string;
}

function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((joined, key) => {
    if (typeof key === 'number') return `${joined}[${key}]`;
    return joined ? `${joined}.${String(key)}` : String(key);
  }, '');
}

export function zodProblems({ error, prefix = [] }: { error: z.ZodError; prefix?: readonly PropertyKey[] }): AutomationProblem[] {
  return error.issues.map((issue) => ({ path: formatPath([...prefix, ...issue.path]), code: 'invalid_value', message: issue.message }));
}
