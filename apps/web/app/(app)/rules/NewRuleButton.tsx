'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Plus } from '@/components/ui/icons';
import { sameProblem, WaitProblem } from '@/components/ui/wait-status';
import { RuleDialog } from './RuleDialog';
import type { ModelNeed } from './RuleWords';
import { OPTIONS_QUERY, RULES_KEY, SUGGESTIONS_KEY, SUGGESTIONS_QUERY } from './rules-api';

/** "New rule" on a page that is not the Rules page (the set-up): the same panel. Nothing with no ad account to make a rule on. */
export function NewRuleButton({ needs }: { needs: ModelNeed | null }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const options = useQuery({ ...OPTIONS_QUERY });
  // The suggestions above the button come from the same place in Zernio: when both fail, they say it, and read both again.
  const suggestions = useQuery({ ...SUGGESTIONS_QUERY, enabled: false });
  const accounts = options.data?.accounts;
  if (accounts?.length === 0) return null;
  const show = () => {
    setOpen(true);
    if (options.isError) void options.refetch();
  };
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="self-start"
        loading={open && options.isFetching && !accounts}
        onClick={show}
      >
        <Plus aria-hidden /> New rule
      </Button>
      {open && options.error && !accounts && !sameProblem(options.error.message, suggestions.error?.message) ? (
        <WaitProblem onRetry={() => void options.refetch()}>{options.error.message}</WaitProblem>
      ) : null}
      {open && accounts ? (
        <RuleDialog
          rule={null}
          describe={{ needs }}
          builder
          accounts={accounts}
          refresh={() => Promise.all([RULES_KEY, SUGGESTIONS_KEY].map((queryKey) => queryClient.invalidateQueries({ queryKey })))}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
