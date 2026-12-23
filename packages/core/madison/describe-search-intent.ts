import { MADISON_COMPETITOR_INTENT, MADISON_OFF_INTENT } from '../db/schema/madison-search-intents';
import { activeCompanyConfig } from './active-workspace';
import type { KeywordAuditItemRow, SearchIntent } from './types';

const OTHER_LABELS: Record<string, string> = { [MADISON_OFF_INTENT]: 'Off intent', [MADISON_COMPETITOR_INTENT]: 'Competitor' };

/** A product's label from the company's `searchIntents`; the key itself for one they do not name. */
function productLabel(key: string): string {
  return activeCompanyConfig().searchIntents?.products.find((product) => product.key === key)?.label ?? key;
}

export function describeSearchIntent({
  intent,
  intentConfidence,
}: Pick<KeywordAuditItemRow, 'intent' | 'intentConfidence'>): SearchIntent | null {
  if (!intent || intentConfidence === null) return null;
  return {
    intent,
    label: OTHER_LABELS[intent] ?? productLabel(intent),
    offIntent: intent === MADISON_OFF_INTENT,
    confidence: intentConfidence,
  };
}
