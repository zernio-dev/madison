const TRIMMED_CHANGES_PER_ORIGIN = 5;

type Fittable = {
  changes?: Record<string, unknown>;
  findings?: unknown[];
  items?: unknown[];
};

/** Halved from the end in this order, each list only once the ones before it are gone. */
const HALVED_LISTS = ['findings', 'items'] as const;

const fits = (input: unknown, maxChars: number) => JSON.stringify(input).length <= maxChars;

function trimChanges<T extends Fittable>(input: T, trimmed: string[]): T {
  if (!input.changes) return input;
  const changes = Object.fromEntries(
    Object.entries(input.changes).map(([origin, list]) => {
      if (!Array.isArray(list) || list.length <= TRIMMED_CHANGES_PER_ORIGIN) return [origin, list];
      trimmed.push(`changes.${origin} ${list.length} -> ${TRIMMED_CHANGES_PER_ORIGIN}`);
      return [origin, list.slice(0, TRIMMED_CHANGES_PER_ORIGIN)];
    }),
  );
  return { ...input, changes };
}

/**
 * The last guard before an input leaves for the agent, which refuses one over `maxChars`: the changes go first, to 5 per origin,
 * then the findings and a keyword audit's items are halved from the end until it fits (the readers already keep inputs well under
 * the cap, so a trim is worth a log line). `trimmed` names what went; an input that fits comes back as it was.
 */
export function fitJobInput<T extends Fittable>({ input, maxChars }: { input: T; maxChars: number }): { input: T; trimmed: string[] } {
  if (fits(input, maxChars)) return { input, trimmed: [] };
  const trimmed: string[] = [];
  let current = trimChanges(input, trimmed);
  for (const list of HALVED_LISTS) {
    while (!fits(current, maxChars) && current[list] && current[list].length > 0) {
      const kept = Math.floor(current[list].length / 2);
      trimmed.push(`${list} ${current[list].length} -> ${kept}`);
      current = { ...current, [list]: current[list].slice(0, kept) };
    }
  }
  return { input: current, trimmed };
}
