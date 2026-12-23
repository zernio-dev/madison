export interface NegativeKeyword {
  text: string;
  matchType: string | null;
  /** Null when the keyword comes from a shared list applied account-wide. */
  campaignId: string | null;
  /** Set only for an ad-group-level negative. */
  adGroupId: string | null;
}

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[[\]"+]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

function containsInOrder(haystack: string[], needle: string[]): boolean {
  return haystack.some((_, start) => needle.every((word, index) => haystack[start + index] === word));
}

/** Google negatives match words as written (no close variants): exact wants the same words in order, phrase the words in order anywhere, broad every word anywhere. */
function wordsMatch({ target, blocked, matchType }: { target: string[]; blocked: string[]; matchType: string | null }): boolean {
  if (blocked.length === 0) return false;
  if (matchType === 'EXACT') return target.length === blocked.length && containsInOrder(target, blocked);
  if (matchType === 'PHRASE') return containsInOrder(target, blocked);
  return blocked.every((word) => target.includes(word));
}

function negativeApplies({
  negative,
  campaignId,
  adGroupId,
}: {
  negative: NegativeKeyword;
  campaignId: string | null;
  adGroupId: string | null;
}): boolean {
  return (
    (negative.campaignId === null || negative.campaignId === campaignId) &&
    (negative.adGroupId === null || negative.adGroupId === adGroupId)
  );
}

interface IndexedNegative {
  negative: NegativeKeyword;
  words: string[];
  position: number;
}

/**
 * Every match type needs all of a negative's words in the text, so a text is only checked against the negatives whose first word it contains.
 * The weekly sweep matches tens of thousands of search terms against thousands of negatives several times; a full scan each time ran it past the worker's CPU limit.
 */
const indexes = new WeakMap<NegativeKeyword[], Map<string, IndexedNegative[]>>();

function indexOf(negatives: NegativeKeyword[]): Map<string, IndexedNegative[]> {
  const cached = indexes.get(negatives);
  if (cached) return cached;
  const byFirstWord = new Map<string, IndexedNegative[]>();
  negatives.forEach((negative, position) => {
    const negativeWords = words(negative.text);
    if (negativeWords.length === 0) return;
    const bucket = byFirstWord.get(negativeWords[0]!) ?? [];
    bucket.push({ negative, words: negativeWords, position });
    byFirstWord.set(negativeWords[0]!, bucket);
  });
  indexes.set(negatives, byFirstWord);
  return byFirstWord;
}

/** The negatives in scope that would stop this text from showing an ad, in the order `negatives` lists them. */
export function blockingNegatives({
  text,
  campaignId,
  adGroupId,
  negatives,
}: {
  text: string;
  campaignId: string | null;
  adGroupId: string | null;
  negatives: NegativeKeyword[];
}): NegativeKeyword[] {
  const target = words(text);
  const index = indexOf(negatives);
  const found: IndexedNegative[] = [];
  for (const word of new Set(target)) {
    for (const candidate of index.get(word) ?? []) {
      const { negative } = candidate;
      if (
        negativeApplies({ negative, campaignId, adGroupId }) &&
        wordsMatch({ target, blocked: candidate.words, matchType: negative.matchType })
      )
        found.push(candidate);
    }
  }
  return found.sort((a, b) => a.position - b.position).map(({ negative }) => negative);
}
