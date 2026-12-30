'use client';

import { useAccess } from '../access';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ListChecks } from '@/components/ui/icons';
import { ErrorMark, WarningMark } from '@/components/ui/marks';
import { withUnseenShown } from '@/libs/unseen-signs';
import { earlierCopy, proposedRule, type RuleAccount, type RuleDraft, type UserRule } from '@madison/core/madison/user-rules/contract';
import { notWatched, SETTING_UP } from '../unwatched';
import { RuleDialog } from './RuleDialog';
import { RuleFacts } from './RuleFacts';
import { OWNER_CHANGES_ADS } from './rule-words';
import { listRules, OPTIONS_QUERY, RULES_KEY, SUGGESTIONS_KEY } from './rules-api';

const RulesLink = () => (
  <Link href="/rules" className="underline underline-offset-2 hover:text-foreground">
    Rules page
  </Link>
);

/** The last click on any card: a slow read of an earlier click, or of another card, opens no form after it. Each click that opens a form counts. */
let lastClick = 0;

/** Offline, a read fails at once. The default waits for the network, and the form would open then, with no click. */
const NOW = { networkMode: 'always' } as const;

type Attempt =
  | { state: 'reading' }
  | { state: 'problem'; message: string }
  | { state: 'copy'; name: string; accounts: RuleAccount[]; canChangeAds: boolean }
  | { state: 'unread'; notShown: string; accounts: RuleAccount[]; canChangeAds: boolean }
  | { state: 'form'; accounts: RuleAccount[]; canChangeAds: boolean };

/**
 * A rule that Madison proposes in the chat (`propose_rule`): the call's input is the rule. The one button opens the rule form with
 * these values. The card itself saves nothing. After the save it shows the rule as the person saved it. A chat that is opened again
 * does not know of that save, so the button first looks for an earlier copy (`earlierCopy`).
 * Each click reads once: only a click opens the form, never a later read.
 */
export function RuleProposalCard({ input }: { input: Record<string, unknown> }) {
  const queryClient = useQueryClient();
  const { canChat } = useAccess();
  const proposal = useMemo(() => proposedRule(input), [input]);
  const draft = proposal?.draft;
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [saved, setSaved] = useState<UserRule | null>(null);

  const read = async (proposed: RuleDraft): Promise<Attempt> => {
    try {
      // A read that waits for the network since before this click would be joined, and would wait too.
      await Promise.all([OPTIONS_QUERY.queryKey, RULES_KEY].map((queryKey) => queryClient.cancelQueries({ queryKey })));
      const [{ accounts }, rules] = await Promise.all([
        queryClient.fetchQuery({ ...OPTIONS_QUERY, ...NOW }),
        queryClient.fetchQuery({ queryKey: RULES_KEY, queryFn: listRules, staleTime: 0, ...NOW }),
      ]);
      // A pause that is still possible means that Zernio did not say what the key may do.
      if (!rules.canWrite)
        return {
          state: 'problem',
          message:
            (!rules.canPause && rules.readOnlyBecause) ||
            'Madison could not check what it may do in Zernio, so it cannot save a rule now. Try again.',
        };
      const canChangeAds = rules.canChangeAds !== false;
      if (proposed.change && !canChangeAds)
        return { state: 'problem', message: `${OWNER_CHANGES_ADS} The owner can open this chat and save it, or ask Madison for an alert.` };
      if (!accounts.some(({ customerId }) => customerId === proposed.customerId))
        return { state: 'problem', message: 'Madison does not watch this ad account, so no rule can be made on it.' };
      const copy = earlierCopy({ draft: proposed, rules: rules.items });
      if (copy) return { state: 'copy', name: copy.name, accounts, canChangeAds };
      // One of the rules that the list leaves out can be the earlier copy.
      const waiting = rules.unchecked.filter((account) => account.rules > 0);
      const failed = [...new Set(waiting.flatMap((account) => (account.failed ? [account.platform] : [])))];
      const why = failed.length ? `${notWatched({ accounts, platforms: failed })}, and` : `${SETTING_UP}, so`;
      const hidden = waiting.length ? `${why} some rules are in no list yet.` : null;
      const notShown = [rules.notShown, hidden].filter(Boolean).join(' ');
      return notShown ? { state: 'unread', notShown, accounts, canChangeAds } : { state: 'form', accounts, canChangeAds };
    } catch (error) {
      return { state: 'problem', message: error instanceof Error ? error.message : 'The rules could not be read. Try again.' };
    }
  };
  const show = async (proposed: RuleDraft) => {
    lastClick += 1;
    const click = lastClick;
    setAttempt({ state: 'reading' });
    const result = await read(proposed);
    setAttempt(click === lastClick ? result : null);
  };
  const another = ({ accounts, canChangeAds }: { accounts: RuleAccount[]; canChangeAds: boolean }) => {
    lastClick += 1;
    setAttempt({ state: 'form', accounts, canChangeAds });
  };
  const title = saved
    ? `Saved rule: ${withUnseenShown(saved.name)}`
    : draft
      ? `Proposed rule: ${withUnseenShown(draft.name)}`
      : 'Proposed rule';
  return (
    <div className="not-prose w-full overflow-hidden rounded-md border border-border">
      <p className="flex items-center gap-2 bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground">
        <ListChecks className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{title}</span>
      </p>
      <div className="space-y-2 bg-card p-3 text-sm text-foreground">
        {!draft ? (
          <p className="text-xs text-muted-foreground">This rule cannot be shown. Ask Madison to propose it again.</p>
        ) : saved ? (
          <>
            {saved.draft ? <RuleFacts draft={saved.draft} /> : null}
            <p className="text-xs text-muted-foreground">
              {saved.active
                ? 'You saved this rule, turned on. See how it is now on the'
                : 'You saved this rule, paused. You can turn it on from the'}{' '}
              <RulesLink />.
            </p>
          </>
        ) : (
          <>
            <p>{withUnseenShown(proposal?.why ?? '')}</p>
            <RuleFacts draft={draft} />
            {canChat ? (
              <Button size="sm" loading={attempt?.state === 'reading'} onClick={() => void show(draft)}>
                Open in the form
              </Button>
            ) : null}
            {attempt?.state === 'problem' ? (
              <p role="alert" className="text-xs text-foreground">
                <ErrorMark />
                {attempt.message}
              </p>
            ) : null}
            {attempt?.state === 'copy' ? (
              <p role="alert" className="text-xs text-foreground">
                <WarningMark />
                {`This ad account already has a rule like this one: ${withUnseenShown(attempt.name)}. Look at it`} on the <RulesLink />, or{' '}
                <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => another(attempt)}>
                  make another one
                </button>
                .
              </p>
            ) : null}
            {attempt?.state === 'unread' ? (
              <p role="alert" className="text-xs text-foreground">
                <WarningMark />
                {attempt.notShown} One of them can be this rule.{' '}
                <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => another(attempt)}>
                  Open the form
                </button>
              </p>
            ) : null}
          </>
        )}
      </div>
      {attempt?.state === 'form' && draft ? (
        <RuleDialog
          rule={null}
          proposal={draft}
          canChangeAds={attempt.canChangeAds}
          accounts={attempt.accounts}
          refresh={() => Promise.all([RULES_KEY, SUGGESTIONS_KEY].map((queryKey) => queryClient.invalidateQueries({ queryKey })))}
          onSaved={setSaved}
          onClose={() => setAttempt(null)}
        />
      ) : null}
    </div>
  );
}
