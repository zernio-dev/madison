import { MADISON_OFF_INTENT } from '../../db/schema/madison-search-intents';
import { CLASSIFIER_MIN_CONFIDENCE } from '../../classifier/worker-safe';
import type { MadisonConfig } from '../config';
import type { CheckKey, KeywordRow, NegativeKeyword, SearchIntentAnswer, SearchIntents, SearchTermRow } from '../types';
import { aggregateSearchTerms, isExcludedStatus, normalizeTerm, spendOf } from './aggregate-search-terms';
import { campaignEconomicsBySource } from './campaign-economics-by-source';
import { blockingNegatives } from '../../ads/google/match-negatives';

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One spelling of an accent and of an apostrophe, for the search and for the word. */
const plain = (text: string) => normalizeTerm(text).normalize('NFC').replace(/[‘’]/g, "'");

/** The words that appear in the text as whole words, in the order of the list. A letter with an accent is a letter too. */
export function offBrandWords({ text, words }: { text: string; words: readonly string[] }): string[] {
  const lower = plain(text);
  return words.filter((word) => new RegExp(`(^|[^\\p{L}\\p{M}\\p{N}])${escape(plain(word))}($|[^\\p{L}\\p{M}\\p{N}])`, 'u').test(lower));
}

/** The classifier's answer when it is sure; an unsure or missing answer leaves the call to the off-brand words and to Madison. */
function confidentIntent({ intents, text }: { intents: SearchIntents | undefined; text: string }): SearchIntentAnswer | null {
  const intent = intents?.get(normalizeTerm(text));
  return intent && intent.confidence >= CLASSIFIER_MIN_CONFIDENCE ? intent : null;
}

/** A search that converted is one of a buyer, whatever words it has. */
const isOffBrand = ({ intent, words, conversions }: { intent: SearchIntentAnswer | null; words: string[]; conversions: number }) =>
  intent ? intent.intent === MADISON_OFF_INTENT : words.length > 0 && conversions === 0;

export interface ClassifiedKeyword {
  keyword: KeywordRow;
  spend: number;
  signals: CheckKey[];
  /** The classifier's answer on the text, when it is sure. */
  intent: SearchIntentAnswer | null;
  offBrandWords: string[];
  blockers: NegativeKeyword[];
}

export interface ClassifiedSearchTerm {
  /** One row per campaign and term, summed over its ad groups and match sources. */
  term: SearchTermRow;
  spend: number;
  cpc: number | null;
  /** What the campaign pays a click over all its search terms, AI Max included, the yardstick for an overpriced term as its rule reads it; null without clicks. */
  campaignCpc: number | null;
  signals: CheckKey[];
  intent: SearchIntentAnswer | null;
  offBrandWords: string[];
  negated: boolean;
}

/** The checks one keyword we bid on trips: the same rules the weekly signals sum per campaign and the audit stores per item. */
function classifyKeyword({
  keyword,
  negatives,
  intents,
  config,
}: {
  keyword: KeywordRow;
  negatives: NegativeKeyword[];
  intents: SearchIntents | undefined;
  config: MadisonConfig;
}): ClassifiedKeyword {
  const spend = spendOf(keyword);
  const words = offBrandWords({ text: keyword.text, words: config.checks['off-brand'].words });
  const intent = confidentIntent({ intents, text: keyword.text });
  const blockers = blockingNegatives({ text: keyword.text, campaignId: keyword.campaignId, adGroupId: keyword.adGroupId, negatives });
  const signals: CheckKey[] = [];
  if (spend >= config.checks['keyword-waste'].minSpend && keyword.conversions === 0) signals.push('keyword-waste');
  if (blockers.length > 0) signals.push('negative-conflict');
  if (isOffBrand({ intent, words, conversions: keyword.conversions })) signals.push('off-brand');
  return { keyword, spend, signals, intent, offBrandWords: words, blockers };
}

function classifySearchTerm({
  term,
  negatives,
  campaignCpc,
  intents,
  config,
}: {
  term: SearchTermRow;
  negatives: NegativeKeyword[];
  campaignCpc: number | null;
  intents: SearchIntents | undefined;
  config: MadisonConfig;
}): ClassifiedSearchTerm {
  const spend = spendOf(term);
  const cpc = term.clicks > 0 ? spend / term.clicks : null;
  const negated =
    blockingNegatives({ text: term.searchTerm, campaignId: term.campaignId, adGroupId: term.adGroupId, negatives }).length > 0;
  const stillMatching = !isExcludedStatus(term.status) && !negated;
  const words = offBrandWords({ text: term.searchTerm, words: config.checks['off-brand'].words });
  const intent = confidentIntent({ intents, text: term.searchTerm });
  const outlier = config.checks['term-cpc-outlier'];
  const signals: CheckKey[] = [];
  if (stillMatching && spend >= config.checks['search-term-waste'].spendFloor && term.conversions === 0) signals.push('search-term-waste');
  if (stillMatching && term.clicks >= config.checks['off-brand'].minClicks && isOffBrand({ intent, words, conversions: term.conversions }))
    signals.push('off-brand');
  if (cpc !== null && spend >= outlier.minSpend && cpc >= Math.max(outlier.minCpc, (campaignCpc ?? 0) * outlier.ratioToCampaignCpc))
    signals.push('term-cpc-outlier');
  return { term, spend, cpc, campaignCpc, signals, intent, offBrandWords: words, negated };
}

export function classifyKeywords({
  keywords,
  negatives,
  intents,
  config,
}: {
  keywords: KeywordRow[];
  negatives: NegativeKeyword[];
  intents?: SearchIntents;
  config: MadisonConfig;
}): ClassifiedKeyword[] {
  return keywords.map((keyword) => classifyKeyword({ keyword, negatives, intents, config }));
}

const cpcOf = ({ spend, clicks }: { spend: number; clicks: number }) => (clicks > 0 ? spend / clicks : null);

/** Every term of the raw report classified once aggregated, each against its campaign's cost per click. */
export function classifySearchTerms({
  rows,
  negatives,
  intents,
  config,
}: {
  rows: SearchTermRow[];
  negatives: NegativeKeyword[];
  intents?: SearchIntents;
  config: MadisonConfig;
}): ClassifiedSearchTerm[] {
  const campaignCpcById = new Map(
    campaignEconomicsBySource(rows).map(({ campaignId, keyword, aiMax }) => [
      campaignId,
      cpcOf({ spend: keyword.spend + aiMax.spend, clicks: keyword.clicks + aiMax.clicks }),
    ]),
  );
  return aggregateSearchTerms(rows).map((term) =>
    classifySearchTerm({
      term,
      negatives,
      campaignCpc: term.campaignId ? (campaignCpcById.get(term.campaignId) ?? null) : null,
      intents,
      config,
    }),
  );
}

export function byCampaign<T>(items: T[], campaignIdOf: (item: T) => string | null): Map<string | null, T[]> {
  const groups = new Map<string | null, T[]>();
  for (const item of items) {
    const campaignId = campaignIdOf(item);
    const group = groups.get(campaignId);
    if (group) group.push(item);
    else groups.set(campaignId, [item]);
  }
  return groups;
}
