'use client';

import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Trash2 } from '@/components/ui/icons';
import { toast } from '@/components/ui/sonner';
import { ErrorMark } from '@/components/ui/marks';
import type { UserRule } from '@madison/core/madison/user-rules/contract';
import { deleteRule } from './rules-api';

/**
 * Deletes a rule after a clear question that names it. Zernio keeps the changes that the rule already made. For a rule of Madison's
 * own, the question says that its check goes quiet. A refusal of Zernio stays in the dialog, in plain words.
 */
export function DeleteRule({
  rule,
  refresh,
  onDeleted,
  onOpenChange,
}: {
  rule: Pick<UserRule, 'id' | 'customerId' | 'name' | 'madison'>;
  refresh: () => Promise<unknown>;
  onDeleted: () => void;
  /** Told when the question opens or closes, so that the view keeps Escape for it. */
  onOpenChange?: (open: boolean) => void;
}) {
  const [asking, setAsking] = useState(false);
  const ask = (open: boolean) => {
    setAsking(open);
    onOpenChange?.(open);
  };
  const remove = useMutation({
    mutationFn: deleteRule,
    onSuccess: async () => {
      toast.success('Rule deleted');
      ask(false);
      await refresh();
      onDeleted();
    },
  });
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          remove.reset();
          ask(true);
        }}
        aria-label={`Delete ${rule.name}`}
      >
        <Trash2 aria-hidden /> Delete
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={(open) => {
          if (!remove.isPending) ask(open);
        }}
        title={`Delete "${rule.name}"?`}
        description={
          <>
            It stops running and is removed from Zernio. The changes it already made to your ads stay.
            {rule.madison ? " This is a rule of Madison's: its check goes quiet." : ''}
            {remove.error ? (
              <span role="alert" className="mt-2 block text-foreground">
                <ErrorMark />
                {remove.error.message}
              </span>
            ) : null}
          </>
        }
        confirmLabel="Delete rule"
        cancelLabel="Keep it"
        loading={remove.isPending}
        onConfirm={() => remove.mutate(rule)}
      />
    </>
  );
}
