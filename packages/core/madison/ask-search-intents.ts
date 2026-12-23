import { MADISON_COMPETITOR_INTENT, MADISON_OFF_INTENT } from '../db/schema/madison-search-intents';
import { inBatches, CLASSIFIER_MODEL, requestClassifierChoice, type ClassifierTransport } from '../classifier/worker-safe';
import type { CompanyConfig } from './company-schema';
import { normalizeTerm } from './detectors/aggregate-search-terms';
import { listSearchIntents, saveSearchIntents } from './repositories/search-intents.repository';
import type { MadisonDb, SearchIntentAnswer, SearchIntentInsert, SearchIntentRow, SearchIntents } from './types';

/** What a company's settings say about its searches (`searchIntents`): the question, its products and the two other answers. */
export type SearchIntentSettings = NonNullable<CompanyConfig['searchIntents']>;

const CLASSIFIER_TIMEOUT_MS = 10_000;
/** Keeps the weekly sweep inside the Cron Trigger's 15 minutes when the classifier is slow; what is left is asked next week. */
const ASKING_BUDGET_MS = 4 * 60_000;
/** A down classifier or a bad key fails every call: stop after this many in a row instead of spending the whole budget. */
const MAX_FAILURES_IN_ROW = 12;

function optionsFor({ products, competitor, offIntent }: SearchIntentSettings, competitors: string[]): Record<string, string> {
  return {
    // A product with no pitch is not advertised: the classifier never picks it.
    ...Object.fromEntries(products.flatMap(({ key, pitch }) => (pitch ? [[key, pitch]] : []))),
    [MADISON_COMPETITOR_INTENT]: `${competitor} For example: ${competitors.join(', ')}.`,
    [MADISON_OFF_INTENT]: offIntent,
  };
}

/** An off-intent answer is asked again every sweep: the competitor examples grow, and a competitor read as off-intent costs a wrong mistake. */
const needsAsking = (known: SearchIntentRow | undefined) =>
  !known || known.model !== CLASSIFIER_MODEL || known.intent === MADISON_OFF_INTENT;

/** Texts never asked go before re-asks, so a sweep's budget reaches new spend before it re-confirms old answers. */
function pendingTexts({ texts, known, maxAsks }: { texts: string[]; known: Map<string, SearchIntentRow>; maxAsks: number }): string[] {
  const due = texts.filter((text) => needsAsking(known.get(text)));
  return [...due.filter((text) => !known.has(text)), ...due.filter((text) => known.has(text))].slice(0, maxAsks);
}

/**
 * The classifier's answer on each of `texts` (in priority order), offering the company's products, `competitor` (with `competitors` as
 * examples) and `off-intent`, as `settings` describe them. At most `maxAsks` texts are asked, within a time budget, and their answers saved; a text the classifier could
 * not answer, or did not get to, keeps its older answer, or is left out, and is asked again the next sweep.
 */
export async function askSearchIntents({
  db,
  workspaceId,
  settings,
  texts,
  competitors,
  maxAsks,
  classifier,
  stop,
}: {
  db: MadisonDb;
  /** The workspace whose answers are read and saved: each workspace keeps its own. */
  workspaceId: string;
  settings: SearchIntentSettings;
  texts: string[];
  competitors: string[];
  maxAsks: number;
  classifier: ClassifierTransport;
  /** Set once the sweep has no time left: no more texts are asked. */
  stop?: AbortSignal;
}): Promise<SearchIntents> {
  const normalized = [...new Set(texts.map(normalizeTerm))];
  const known = await listSearchIntents(db, { workspaceId, texts: normalized });
  const pending = pendingTexts({ texts: normalized, known, maxAsks });
  const options = optionsFor(settings, competitors);
  const answers: SearchIntentInsert[] = [];
  const deadline = Date.now() + ASKING_BUDGET_MS;
  let failuresInRow = 0;
  await inBatches(pending, async (text) => {
    if (failuresInRow >= MAX_FAILURES_IN_ROW || Date.now() > deadline || stop?.aborted) return;
    const pick = await requestClassifierChoice({
      ...classifier,
      state: `Search: ${text}`,
      purpose: 'madison-search-intent',
      instructions: settings.instructions,
      options,
      timeoutMs: CLASSIFIER_TIMEOUT_MS,
    });
    failuresInRow = pick ? 0 : failuresInRow + 1;
    if (pick)
      answers.push({
        workspaceId,
        text,
        intent: pick.choice,
        confidence: pick.confidence,
        probabilities: pick.probabilities,
        model: CLASSIFIER_MODEL,
      });
  });
  if (answers.length < pending.length)
    classifier.log.warn('The classifier did not answer every search intent', {
      asked: pending.length,
      answered: answers.length,
      failuresInRow,
    });
  await saveSearchIntents(db, answers);
  return new Map<string, SearchIntentAnswer>([...known, ...answers.map((answer) => [answer.text, answer] as const)]);
}
