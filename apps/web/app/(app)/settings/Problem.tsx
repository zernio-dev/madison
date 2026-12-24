import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ErrorCircle } from '@/components/ui/icons';

/** What went wrong in a row of Settings, in black and white. A screen reader says it at once. */
export function Problem({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) {
  return (
    <Callout
      role="alert"
      icon={ErrorCircle}
      className="font-medium look-v2:text-foreground"
      action={
        onRetry ? (
          <Button type="button" size="sm" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        ) : undefined
      }
    >
      {children}
    </Callout>
  );
}
