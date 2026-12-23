import type { RuleDraft } from '@madison/core/madison/user-rules/contract';
import { useAccountFacts } from '../platform';
import { DraftConditions } from './DraftConditions';
import { changeSentence, confirmSentence, limitsSentence, ruleSubject, scheduleLabel } from './rule-words';

/** The facts of a rule, the same ones as in the form: what it watches and when, and what it does. Only a person's own rule can act without asking. */
export function RuleFacts({ draft }: { draft: RuleDraft }) {
  const { change } = draft;
  const { name, currency } = useAccountFacts(draft.customerId);
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p>{`${name}. ${ruleSubject(draft)}. ${scheduleLabel(draft)}.${confirmSentence(draft)}`}</p>
      <DraftConditions draft={draft} />
      <p>
        {change
          ? `${changeSentence(change.step, currency)}. ${limitsSentence(change)}. ${change.approval === 'ask' ? 'It asks before each change.' : 'Nobody approves its changes.'}`
          : 'It only sends an alert.'}
      </p>
    </div>
  );
}
