import { blockingNegatives } from '../../ads/google/match-negatives';
import type { MadisonConfig, RuleCheckKey } from '../config';
import { campaignFinding, plural, round2, sum } from '../detectors/campaign-finding';
import { searchTermWasteWindow, termCpcOutlierWindow } from './definitions';
import { readConditions } from './read-condition';
import type { DetectedFinding, FindingEvidence, NegativeKeyword, RuleCheckState, RuleMatch, Severity } from '../types';

interface MatchedItem {
  text: string;
  /** Of a keyword, from its `{adGroupId}~{criterionId}` id; null for a search term, which is one per campaign (`{campaignId}~{term}`). */
  adGroupId: string | null;
  spend: number;
  clicks: number;
  conversions: number;
  cpc: number | null;
  campaignCpc: number | null;
}

interface CampaignMatches {
  campaignId: string | null;
  name: string;
  items: MatchedItem[];
  config: MadisonConfig;
  negatives: NegativeKeyword[];
}

interface SearchFinding {
  severity: Severity;
  title: string;
  evidence: FindingEvidence;
}

export type SearchCheck = Extract<RuleCheckKey, 'keyword-waste' | 'search-term-waste' | 'term-cpc-outlier' | 'negative-conflict'>;

function itemOf({ match, window, level }: { match: RuleMatch; window: string; level: 'keyword' | 'search_term' }): MatchedItem {
  const read = readConditions(match.conditions);
  const cpc = read('cpc', window);
  const ratio = read('cpc', window, 'campaign');
  const spend = read('spend', window) ?? 0;
  const clicks = read('clicks', window) ?? 0;
  return {
    text: match.name,
    adGroupId: level === 'keyword' ? match.id.split('~')[0] : null,
    spend,
    clicks,
    conversions: read('conversions', window) ?? 0,
    cpc: clicks > 0 ? spend / clicks : null,
    campaignCpc: cpc !== null && ratio ? cpc / ratio : null,
  };
}

const bySpend = (items: MatchedItem[]) => [...items].sort((a, b) => b.spend - a.spend);
const listed = ({ items, top }: { items: MatchedItem[]; top: number }) =>
  items
    .slice(0, top)
    .map(({ text, spend }) => `${text} (${spend.toFixed(2)})`)
    .join(', ');

function keywordWaste({ name, items, config }: CampaignMatches): SearchFinding {
  const { criticalSpend, topKeywords } = config.checks['keyword-waste'];
  const { days } = config.checks['search-term-waste'];
  const ranked = bySpend(items);
  const total = sum(ranked, (item) => item.spend);
  return {
    severity: total >= criticalSpend ? 'critical' : 'warn',
    title: `${name} spent ${total.toFixed(2)} on ${plural(ranked.length, 'keyword')} with no conversions in ${days} days`,
    evidence: {
      spend: round2(total),
      keywords: ranked.length,
      topKeywords: listed({ items: ranked, top: topKeywords }),
      clicks: sum(ranked, (item) => item.clicks),
      conversions: 0,
      days,
    },
  };
}

function searchTermWaste({ name, items, config }: CampaignMatches): SearchFinding {
  const { days, topTerms } = config.checks['search-term-waste'];
  const ranked = bySpend(items);
  const total = sum(ranked, (item) => item.spend);
  return {
    severity: 'warn',
    title: `${name} spent ${total.toFixed(2)} on ${plural(ranked.length, 'search term')} with no conversions in ${days} days`,
    evidence: {
      spend: round2(total),
      terms: ranked.length,
      topTerms: listed({ items: ranked, top: topTerms }),
      clicks: sum(ranked, (item) => item.clicks),
      conversions: 0,
      days,
    },
  };
}

function termCpcOutlier({ name, items, config }: CampaignMatches): SearchFinding {
  const { criticalSpend, topTerms, days } = config.checks['term-cpc-outlier'];
  const ranked = [...items].sort((a, b) => (b.cpc ?? 0) - (a.cpc ?? 0));
  const total = sum(ranked, (item) => item.spend);
  const { campaignCpc } = ranked[0];
  return {
    severity: total >= criticalSpend ? 'critical' : 'warn',
    title: `${name} paid up to ${round2(ranked[0].cpc ?? 0).toFixed(2)} a click on ${plural(ranked.length, 'search term')}${campaignCpc === null ? '' : `, against ${campaignCpc.toFixed(2)} for the campaign`}`,
    evidence: {
      terms: ranked.length,
      spend: round2(total),
      clicks: sum(ranked, (item) => item.clicks),
      conversions: round2(sum(ranked, (item) => item.conversions)),
      topTerms: ranked
        .slice(0, topTerms)
        .map(({ text, cpc }) => `${text} (${round2(cpc ?? 0).toFixed(2)}/click)`)
        .join(', '),
      campaignCpc: campaignCpc === null ? null : round2(campaignCpc),
      days,
    },
  };
}

const levelOf = (negative: NegativeKeyword) => (negative.adGroupId ? 'ad group' : negative.campaignId ? 'campaign' : 'shared list');
const describeNegative = (negative: NegativeKeyword) =>
  `"${negative.text}" (${(negative.matchType ?? 'BROAD').toLowerCase()}, ${levelOf(negative)})`;

// The rule says a negative blocks the keyword, not which: the sweep's own negatives name it, and a keyword they do not block reads alone.
function blockedLine({
  item,
  campaignId,
  negatives,
}: {
  item: MatchedItem;
  campaignId: string | null;
  negatives: NegativeKeyword[];
}): string {
  const [blocker] = blockingNegatives({ text: item.text, campaignId, adGroupId: item.adGroupId, negatives });
  return blocker ? `${item.text} <- ${describeNegative(blocker)}` : item.text;
}

function negativeConflict({ campaignId, name, items, config, negatives }: CampaignMatches): SearchFinding {
  const { topKeywords } = config.checks['negative-conflict'];
  const { days } = config.checks['search-term-waste'];
  const ranked = [...items].sort((a, b) => b.conversions - a.conversions || b.spend - a.spend);
  const conversions = sum(ranked, (item) => item.conversions);
  return {
    severity: conversions > 0 ? 'critical' : 'warn',
    title: `${plural(ranked.length, 'keyword')} in ${name} ${ranked.length === 1 ? 'is' : 'are'} blocked by our own negatives`,
    evidence: {
      keywords: ranked.length,
      topKeywords: ranked
        .slice(0, topKeywords)
        .map((item) => blockedLine({ item, campaignId, negatives }))
        .join('; '),
      spend: round2(sum(ranked, (item) => item.spend)),
      clicks: sum(ranked, (item) => item.clicks),
      conversions: round2(conversions),
      days,
    },
  };
}

const SEARCH_CHECKS: Record<
  SearchCheck,
  { describe: (matches: CampaignMatches) => SearchFinding; window: (config: MadisonConfig) => string; level: 'keyword' | 'search_term' }
> = {
  'keyword-waste': { describe: keywordWaste, window: searchTermWasteWindow, level: 'keyword' },
  'search-term-waste': { describe: searchTermWaste, window: searchTermWasteWindow, level: 'search_term' },
  'term-cpc-outlier': { describe: termCpcOutlier, window: termCpcOutlierWindow, level: 'search_term' },
  'negative-conflict': { describe: negativeConflict, window: searchTermWasteWindow, level: 'keyword' },
};

/** Whether the check's rule judges keywords or search terms: its findings are its last run's matches, not its alerts. */
export const judgesSearchObjects = (checkKey: RuleCheckKey): checkKey is SearchCheck => checkKey in SEARCH_CHECKS;

function byCampaign(matches: RuleMatch[]): Map<string | null, RuleMatch[]> {
  const groups = new Map<string | null, RuleMatch[]>();
  for (const match of matches) groups.set(match.campaignId, [...(groups.get(match.campaignId) ?? []), match]);
  return groups;
}

/**
 * One finding per campaign from what a keyword or search-term rule's last run matched: each match is one keyword, or one search term
 * the rule already summed over the campaign's ad groups. `truncated`: the run matched more than it
 * recorded, so the figures count only the recorded matches.
 */
export function groupSearchMatches({
  state,
  config,
  negatives,
}: {
  state: RuleCheckState;
  config: MadisonConfig;
  negatives: NegativeKeyword[];
}): DetectedFinding[] {
  const { checkKey } = state;
  if (!judgesSearchObjects(checkKey)) return [];
  const { describe, window, level } = SEARCH_CHECKS[checkKey];
  const matches = state.matches ?? [];
  const truncated = (state.lastRun?.matchedTotal ?? 0) > matches.length;
  return [...byCampaign(matches)].map(([campaignId, campaignMatches]) => {
    const campaignName = campaignMatches[0].campaignName;
    const items = campaignMatches.map((match) => itemOf({ match, window: window(config), level }));
    const { severity, title, evidence } = describe({
      campaignId,
      name: campaignName ?? campaignId ?? 'A campaign',
      items,
      config,
      negatives,
    });
    return campaignFinding({
      checkKey,
      campaignId,
      campaignName,
      severity,
      title,
      evidence: { ruleId: state.ruleId, ...evidence, truncated },
    });
  });
}
