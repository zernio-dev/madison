import { MADISON_OFF_INTENT } from '../db/schema/madison-search-intents';
import { round2 } from './detectors/campaign-finding';
import type { AuditVerdict, AuditVerdictSource, CheckKey, SearchIntentAnswer } from './types';

/**
 * The verdict an audited keyword or search term gets from the classifier's sure answer on its intent: a mistake when the searcher wants none
 * of the company's products (all its spend lost), fine when the intent fits (a product or a competitor) and no check flagged it.
 * Without a sure answer, or with a fitting intent a check flagged, the item has no verdict: whether the spend is worth it is
 * Madison's call.
 */
export function judgeAuditItem({ intent, signals, spend }: { intent: SearchIntentAnswer | null; signals: CheckKey[]; spend: number }): {
  verdict: AuditVerdict | null;
  verdictSource: AuditVerdictSource | null;
  lostAmount: number | null;
} {
  if (!intent) return { verdict: null, verdictSource: null, lostAmount: null };
  if (intent.intent === MADISON_OFF_INTENT) return { verdict: 'mistake', verdictSource: 'classifier', lostAmount: round2(spend) };
  if (signals.length > 0) return { verdict: null, verdictSource: null, lostAmount: null };
  return { verdict: 'fine', verdictSource: 'classifier', lostAmount: null };
}
