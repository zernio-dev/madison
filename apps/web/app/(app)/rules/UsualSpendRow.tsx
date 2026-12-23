'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { UsualSpend } from '@madison/core/madison/setup/check-settings-contract';
import type { ViewGroup } from '@madison/core/madison/setup/rule-view';
import type { UserRule } from '@madison/core/madison/user-rules/contract';
import { formatAmount } from '@madison/core/madison/format';

import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';

import { clearUsualSpend, keepCheckSettings, useCheckSettings } from '../settings/check-settings-api';

/** Whether a condition of the rule holds an amount of spend: not a multiple of another spend, and not "any spend". */
const hasSpendLimit = (group: ViewGroup | null): boolean =>
  group !== null &&
  group.items.some((item) =>
    'items' in item ? hasSpendLimit(item) : 'metric' in item && item.metric === 'spend' && item.compareTo === undefined && item.value > 0,
  );

/** About all of Madison's checks, and not this one alone: a person can have changed the limit in this rule. */
const TEXT: Record<UsualSpend['from'], (amount: string) => string> = {
  default: (amount) => `Madison sets the money limits of its checks for a spend of ${amount}, until it knows your usual spend.`,
  account: (amount) => `Madison sets the money limits of its checks for your usual spend: ${amount}.`,
  person: (amount) => `Madison sets the money limits of its checks for a spend of ${amount}, set by hand.`,
};

/**
 * On a check of Madison with a money limit, in a hosted workspace: the usual daily spend that its limits come from. Madison works it out;
 * an owner can only clear one that a person set. Nothing while it is read, or when it cannot be read: the limits are in the rule itself.
 */
export function UsualSpendRow({ rule }: { rule: Pick<UserRule, 'customerId' | 'diagram'> }) {
  const queryClient = useQueryClient();
  const { data: settings } = useCheckSettings();
  const clear = useMutation({
    mutationFn: clearUsualSpend,
    onSuccess: (answer) => {
      keepCheckSettings(queryClient, answer);
      toast.success('Madison works it out from now on');
    },
    onError: (error: Error) => toast.error(error.message, { duration: 6000 }),
  });
  const spend = settings?.spend.find(({ customerId }) => customerId === rule.customerId);
  const { view } = rule.diagram;
  if (!spend || !settings || ![view.conditions, view.hold, view.critical].some(hasSpendLimit)) return null;
  const amount = `${formatAmount({ value: spend.amount, currency: spend.currency })} a day`;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-2 text-sm">
      <span>
        {TEXT[spend.from](amount)}
        {spend.waits ? ' Some checks still have older limits, such as one with an open alert.' : ''}
      </span>
      {spend.from === 'person' && settings.canChange ? (
        <Button variant="outline" size="sm" loading={clear.isPending} onClick={() => clear.mutate(spend.customerId)}>
          Clear
        </Button>
      ) : null}
    </div>
  );
}
