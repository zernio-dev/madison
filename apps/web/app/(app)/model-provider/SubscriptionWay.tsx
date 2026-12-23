'use client';

import { type ReactNode, useId, useState } from 'react';

import { Button } from '@/components/ui/button';

/**
 * The second way to sign in to a provider, under its open key field: one small choice that opens the sign-in with the subscription
 * of the one person who runs Madison. It only opens: it saves nothing, and a key or a sign-in made before stays as it is.
 */
export function SubscriptionWay({
  label,
  startsOpen = false,
  children,
}: {
  /** Such as "Use your Claude subscription". */
  label: string;
  startsOpen?: boolean;
  children: ReactNode;
}) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? startsOpen;
  const id = useId();
  return (
    <div className="space-y-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="w-fit"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setChosen(!open)}
      >
        {label}
      </Button>
      {open ? (
        <div id={id} className="space-y-2" role="group" aria-label={label}>
          {children}
        </div>
      ) : null}
    </div>
  );
}
