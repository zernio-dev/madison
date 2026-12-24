'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ChevronDown } from '@/components/ui/icons';
import { toast } from '@/components/ui/sonner';
import { sameProblem, WaitProblem, WaitStatus } from '@/components/ui/wait-status';
import type { RuleSuggestion, RuleSuggestions as Page, SuggestionAccount } from '@madison/core/madison/user-rules/contract';
import { PlatformTile } from '@/libs/platform-icons';
import { cn } from '@/libs/utils/cn';
import { MADISON_PLATFORM_ICONS, MADISON_PLATFORM_LABELS } from '../platform';
import { DraftConditions } from './DraftConditions';
import { ruleSubject } from './rule-words';
import { decideSuggestion, OPTIONS_QUERY, RULES_KEY, SUGGESTIONS_KEY, SUGGESTIONS_QUERY } from './rules-api';

const rules = (count: number) => (count === 1 ? '1 rule' : `${count} rules`);
const alerts = (count: number) => (count === 1 ? '1 alert' : `${count} alerts`);
const suggestionsLine = (count: number) => (count === 1 ? '1 suggestion' : `${count} suggestions`);

/** The suggestions by ad account, in the order of the answer's accounts: each titled with the account's name, or its platform and id. */
function groupsOf({ items, accounts = [] }: Pick<Page, 'items'> & { accounts?: SuggestionAccount[] }) {
  const known = new Map(accounts.map((account) => [account.customerId, account]));
  const ids = [...new Set([...accounts.map(({ customerId }) => customerId), ...items.map(({ customerId }) => customerId)])];
  return ids.flatMap((customerId) => {
    const suggestions = items.filter((item) => item.customerId === customerId);
    if (suggestions.length === 0) return [];
    const account = known.get(customerId) ?? { customerId, platform: suggestions[0]!.platform, name: null };
    const title = account.name ?? `${MADISON_PLATFORM_LABELS[account.platform]} ${customerId}`;
    return [{ account, title, suggestions }];
  });
}

/**
 * The starter rules Madison suggests for the ad accounts, grouped by account, each with the numbers behind its limits. Accept saves one in Zernio and turns
 * it on; Deny keeps it from coming back; Accept all accepts them one by one. Nothing is saved without a click. It reads and refreshes its
 * own list, so any page can show it (the Rules page, a set-up step). With `hideWhenEmpty` false it says when there is nothing to suggest.
 * With `folded` (the Rules page once the person has rules) the list starts closed under one line, "N suggestions", so the person's own
 * rules stay the first thing on the page.
 */
export function RuleSuggestions({
  hideWhenEmpty = true,
  folded = false,
  quiet = false,
  onAccepted,
  shownError,
  saysReadOnly = false,
}: {
  hideWhenEmpty?: boolean;
  folded?: boolean;
  /** On a page with a main button of its own: these buttons are plain, and one ad account alone has no line with its name; the step has the title, so the list says only how many. */
  quiet?: boolean;
  /** At least one rule was saved. */
  onAccepted?: () => void;
  /** An error that the page already shows, with its own Try again. */
  shownError?: string;
  /** The page already says why Madison saves no rule now. */
  saysReadOnly?: boolean;
}) {
  const queryClient = useQueryClient();
  // A list that showed open stays open when the next accept gives the person a rule and the page asks for it folded: at the first
  // accept, and after they deleted their last rule, where it was folded before.
  const [open, setOpen] = useState(!folded);
  if (!folded && !open) setOpen(true);
  const suggestions = useQuery(SUGGESTIONS_QUERY);
  /** The suggestions that a click is working on, by id, and which button it was: their buttons wait. */
  const [busy, setBusy] = useState<ReadonlyMap<string, 'accept' | 'deny'>>(new Map());
  const refresh = () => Promise.all([SUGGESTIONS_KEY, RULES_KEY].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  const mark = (items: RuleSuggestion[], decision: 'accept' | 'deny' | null) =>
    setBusy((current) => {
      const next = new Map(current);
      for (const { id } of items)
        if (decision) next.set(id, decision);
        else next.delete(id);
      return next;
    });

  const decide = useMutation({
    mutationFn: async ({ items, decision }: { items: RuleSuggestion[]; decision: 'accept' | 'deny' }) => {
      const failed: string[] = [];
      // One by one: each accept reads the account again, and a second accept of the same rule is refused.
      for (const suggestion of items) {
        try {
          await decideSuggestion({ suggestion, decision });
        } catch (error) {
          failed.push(`${suggestion.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return { done: items.length - failed.length, failed };
    },
    onMutate: ({ items, decision }) => mark(items, decision),
    onSuccess: ({ done, failed }, { decision }) => {
      const what = decision === 'accept' ? `${rules(done)} saved and turned on` : `${rules(done)} hidden`;
      if (decision === 'accept' && done > 0) onAccepted?.();
      if (failed.length === 0) toast.success(what);
      else toast.error(`${what}. ${failed.join('. ')}`, { duration: 10_000 });
    },
    onSettled: async (_answer, _error, { items }) => {
      await refresh();
      mark(items, null);
    },
  });

  const data = suggestions.data;
  if (suggestions.isFetching && !data) return folded ? null : <WaitStatus text="Loading the suggested rules…" />;
  if (suggestions.error && sameProblem(suggestions.error.message, shownError)) return null;
  if (suggestions.error) {
    const readAgain = () => {
      void suggestions.refetch();
      // "New rule" under the list says nothing of its own when the form's options failed in the same way.
      void queryClient.refetchQueries({
        queryKey: OPTIONS_QUERY.queryKey,
        type: 'active',
        predicate: ({ state }) => state.status === 'error',
      });
    };
    return <WaitProblem onRetry={readAgain}>{suggestions.error.message}</WaitProblem>;
  }
  if (!data) return null;
  const { items, canWrite, readOnlyBecause } = data;
  if (items.length === 0)
    return hideWhenEmpty ? null : <Callout>No suggestions right now. Madison suggests rules that fit your ad accounts.</Callout>;
  const send = (chosen: RuleSuggestion[], decision: 'accept' | 'deny') => decide.mutate({ items: chosen, decision });
  // No button that cannot be pressed: the page or the line over the list says why Madison saves no rule now.
  const acceptAll = canWrite ? (
    <Button
      size="sm"
      variant={quiet ? 'outline' : 'default'}
      className="ml-auto"
      disabled={busy.size > 0}
      onClick={() => send(items, 'accept')}
    >
      Accept all
    </Button>
  ) : null;
  const groups = groupsOf(data);
  const list = (
    <>
      {readOnlyBecause && !saysReadOnly ? (
        <p className="border-b border-border px-4 py-2 text-sm text-muted-foreground">{readOnlyBecause}</p>
      ) : null}
      <div className="divide-y divide-border">
        {groups.map(({ account, title, suggestions }) => (
          <div key={account.customerId} role="group" aria-label={title}>
            <h3
              className={cn('flex items-center gap-2 bg-muted/40 px-4 py-2 text-sm font-medium', quiet && groups.length === 1 && 'sr-only')}
            >
              <PlatformTile platform={MADISON_PLATFORM_ICONS[account.platform]} size="sm" />
              <span className="min-w-0 truncate">{title}</span>
            </h3>
            <ul className="divide-y divide-border">
              {suggestions.map((suggestion) => (
                <li
                  key={suggestion.id}
                  aria-label={suggestion.name}
                  className="flex flex-col gap-3 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="font-medium">{suggestion.name}</p>
                    <p className="text-muted-foreground" title={ruleSubject(suggestion.draft)}>
                      {suggestion.why}
                    </p>
                    <DraftConditions draft={suggestion.draft} />
                  </div>
                  <div className="flex shrink-0 gap-1.5">
                    <Button
                      size="sm"
                      variant={quiet ? 'ghost' : 'outline'}
                      disabled={busy.has(suggestion.id)}
                      loading={busy.get(suggestion.id) === 'deny'}
                      onClick={() => send([suggestion], 'deny')}
                    >
                      Deny
                    </Button>
                    {canWrite ? (
                      <Button
                        size="sm"
                        variant={quiet ? 'outline' : 'default'}
                        disabled={busy.has(suggestion.id)}
                        loading={busy.get(suggestion.id) === 'accept'}
                        onClick={() => send([suggestion], 'accept')}
                      >
                        Accept
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </>
  );
  if (folded)
    return (
      // The section keeps its name, folded or not: the line says how many there are.
      <Collapsible asChild open={open} onOpenChange={setOpen}>
        <section aria-label="Suggested for your account" className="overflow-hidden rounded-lg border border-border bg-card">
          <header className={cn('flex h-12 items-center gap-2 px-4', open && 'border-b border-border')}>
            <h2 className="text-sm font-medium">
              <CollapsibleTrigger className="group/fold flex items-center gap-1.5 rounded-sm hover:text-foreground">
                <ChevronDown
                  aria-hidden
                  className="size-4 shrink-0 -rotate-90 transition-transform group-data-[state=open]/fold:rotate-0"
                />
                {suggestionsLine(items.length)}
              </CollapsibleTrigger>
            </h2>
            {open ? acceptAll : null}
          </header>
          <CollapsibleContent>{list}</CollapsibleContent>
        </section>
      </Collapsible>
    );
  return (
    <section aria-labelledby="rule-suggestions" className="overflow-hidden rounded-lg border border-border bg-card">
      <header className="flex h-12 items-center gap-2 border-b border-border px-4">
        <h2 id="rule-suggestions" className={cn('text-sm font-medium', quiet && 'sr-only')}>
          Suggested for your account
        </h2>
        <span className="text-sm text-muted-foreground tabular-nums">{quiet ? alerts(items.length) : items.length}</span>
        {acceptAll}
      </header>
      {list}
    </section>
  );
}
