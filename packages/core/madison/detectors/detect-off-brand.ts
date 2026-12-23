import type { Detector } from '../types';
import { campaignFinding, plural, round2, sum } from './campaign-finding';
import {
  byCampaign,
  classifyKeywords,
  classifySearchTerms,
  type ClassifiedKeyword,
  type ClassifiedSearchTerm,
} from './classify-audit-items';

type OffBrandItem =
  | {
      kind: 'keyword';
      campaignId: string;
      campaignName: string | null;
      text: string;
      words: string[];
      spend: number;
      clicks: number;
      conversions: number;
    }
  | {
      kind: 'search term';
      campaignId: string | null;
      campaignName: string | null;
      text: string;
      words: string[];
      spend: number;
      clicks: number;
      conversions: number;
    };

const fromKeyword = ({ keyword, spend, offBrandWords }: ClassifiedKeyword): OffBrandItem => ({
  kind: 'keyword',
  campaignId: keyword.campaignId,
  campaignName: keyword.campaignName,
  text: keyword.text,
  words: offBrandWords,
  spend,
  clicks: keyword.clicks,
  conversions: keyword.conversions,
});
const fromTerm = ({ term, spend, offBrandWords }: ClassifiedSearchTerm): OffBrandItem => ({
  kind: 'search term',
  campaignId: term.campaignId,
  campaignName: term.campaignName,
  text: term.searchTerm,
  words: offBrandWords,
  spend,
  clicks: term.clicks,
  conversions: term.conversions,
});

function titleOf({ name, keywords, terms }: { name: string; keywords: number; terms: number }): string {
  const parts = [
    keywords > 0 && `bids on ${plural(keywords, 'off-brand keyword')}`,
    terms > 0 && `matched ${plural(terms, 'off-brand search', 'off-brand searches')}`,
  ].filter(Boolean);
  return `${name} ${parts.join(' and ')}`;
}

/** One finding per campaign that bids on, or got clicks from, searches the classifier reads as wanting none of the company's products (the off-brand words where the classifier is unsure). */
export const detectOffBrand: Detector = {
  key: 'off-brand',
  kind: 'weekly',
  needs: ['keywords', 'search-terms', 'negatives'],
  detect(inputs, context) {
    const { topItems } = context.config.checks['off-brand'];
    const { spendFloor, days } = context.config.checks['search-term-waste'];
    const negatives = inputs.negatives ?? [];
    const items: OffBrandItem[] = [
      ...classifyKeywords({ keywords: inputs.keywords ?? [], negatives, intents: context.searchIntents, config: context.config })
        .filter((item) => item.signals.includes('off-brand'))
        .map(fromKeyword),
      ...classifySearchTerms({ rows: inputs['search-terms'] ?? [], negatives, intents: context.searchIntents, config: context.config })
        .filter((item) => item.signals.includes('off-brand'))
        .map(fromTerm),
    ];
    return [...byCampaign(items, (item) => item.campaignId)].map(([campaignId, found]) => {
      const ranked = [...found].sort((a, b) => b.spend - a.spend);
      const keywords = ranked.filter((item) => item.kind === 'keyword').length;
      const terms = ranked.length - keywords;
      const { campaignName } = ranked[0];
      return campaignFinding({
        checkKey: 'off-brand',
        campaignId,
        campaignName,
        severity: keywords > 0 || ranked.some((item) => item.spend >= spendFloor) ? 'warn' : 'info',
        title: titleOf({ name: campaignName ?? campaignId ?? 'The account', keywords, terms }),
        evidence: {
          keywords,
          terms,
          spend: round2(sum(ranked, (item) => item.spend)),
          clicks: sum(ranked, (item) => item.clicks),
          conversions: round2(sum(ranked, (item) => item.conversions)),
          topItems: ranked
            .slice(0, topItems)
            .map((item) => `${item.text} (${item.kind}: ${item.words.length > 0 ? item.words.join(', ') : 'off intent'})`)
            .join('; '),
          days,
        },
      });
    });
  },
};
