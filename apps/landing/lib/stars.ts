const REPO = 'https://api.github.com/repos/zernio-dev/madison';
/** GitHub answers 60 questions an hour for one address, so a visit asks one time. '0' is a visit that got no number. */
const KEPT = 'madison-github-stars';
const WAIT_MS = 4000;

type Kept = Pick<Storage, 'getItem' | 'setItem'>;

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

/** The storage of this visit, or null where the browser does not give one. */
export function visitStorage(): Kept | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

async function ask(get: typeof fetch): Promise<number | null> {
  try {
    const res = await get(REPO, { credentials: 'omit', signal: AbortSignal.timeout(WAIT_MS) });
    if (!res.ok) return null;
    const body: unknown = await res.json();
    const count = body && typeof body === 'object' && 'stargazers_count' in body ? body.stargazers_count : null;
    return isCount(count) ? count : null;
  } catch {
    return null;
  }
}

/** How many stars the code has on GitHub, or null: the page then shows no number. */
export async function githubStars(storage: Kept | null, get: typeof fetch = fetch): Promise<number | null> {
  try {
    const kept = storage?.getItem(KEPT);
    if (kept) return isCount(Number(kept)) ? Number(kept) : null;
  } catch {
    // A storage that cannot be read: ask.
  }
  const count = await ask(get);
  try {
    storage?.setItem(KEPT, String(count ?? 0));
  } catch {
    // A full or closed storage: the next page asks again.
  }
  return count;
}

/** 999, 1k, 1.2k, 12k. It never says more than there are. */
export function shortCount(count: number): string {
  if (count < 1000) return String(count);
  const thousands = count / 1000;
  return `${thousands < 10 ? Math.floor(thousands * 10) / 10 : Math.floor(thousands)}k`;
}
