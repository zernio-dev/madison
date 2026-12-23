import type { RuleDraft } from '@madison/core/madison/user-rules/contract';
import { groupOfDraft } from '@/components/rule-diagram/rule-condition-words';
import { RuleConditions } from '@/components/rule-diagram/RuleConditions';
import { useAccountFacts } from '../platform';

/** The conditions of a rule that is not drawn as a diagram: a suggestion, a proposal in the chat, the review before a rule turns on. */
export function DraftConditions({ draft }: { draft: RuleDraft }) {
  const { currency } = useAccountFacts(draft.customerId);
  return <RuleConditions group={groupOfDraft(draft)} currency={currency} className="max-w-md py-1" />;
}
